import Foundation

typealias Directory = [String: Row]

// Invoke inside Hub.update to serialize first pins across concurrent routes.
func bindIdentity(_ hosts: Directory, _ env: String, _ pin: String?) throws {
  for host in hosts.values where host["environmentId"] as? String == env {
    if let known = host["hostKeyId"] as? String, known != pin { throw Fault("MISMATCH") }
  }
}

actor Hub {
  static let shared = Hub()
  let hooks: PushHooks
  let files: Vault
  let wire: Wire
  var loaded = false
  var account: Row?
  var devices: Directory = [:]
  var pending: Row?
  var authEpoch = identifier()
  var refreshing: (String, Task<Row, Error>)?
  var rotations: [String: (String, Task<Row, Error>)] = [:]
  var sessions: [String: Stream] = [:]
  var discovery = identifier()
  var emit: ((String, Row) -> Void)?

  init(files: Vault = Vault(), wire: Wire = Wire(), hooks: PushHooks = .system) {
    self.hooks = hooks
    self.files = files
    self.wire = wire
  }

  func start(_ emitter: @escaping (String, Row) -> Void) { emit = emitter }
  func stop() {
    emit = nil
    for session in sessions.values { session.cancel() }
    sessions.removeAll()
  }

  func load() throws {
    if loaded { return }
    if let saved = try files.read() {
      let value = try object(saved)
      guard try value.int("schema") == 1, let hosts = value["hosts"] as? Directory else {
        throw Fault("STORAGE")
      }
      devices = hosts
      account = value["link"] as? Row
    }
    if let proxyRaw = try? files.readAuthFile("network-proxy"),
      let proxyObj = try? object(proxyRaw),
      let proxyCfg = try? NetworkProxyConfig.from(proxyObj)
    {
      try? wire.configureProxy(proxyCfg)
    }
    loaded = true
  }

  func update(_ edit: (inout Directory, inout Row?) throws -> Void) throws {
    var next = devices
    var link = account
    try edit(&next, &link)
    var record: Row = ["schema": 1, "hosts": next]
    record["link"] = link
    try files.write(raw(record))
    devices = next
    account = link
  }

  func device(_ id: String) throws -> Row {
    guard let host = devices[id] else { throw Fault("STALE") }
    return host
  }

  func create(kind: String, base: String, env: String, label: String) throws -> Row {
    try [
      "id": identifier(), "kind": kind, "base": base, "environmentId": env, "label": label,
      "proof": Proof().stored,
    ]
  }

  func exposed(_ host: Row) throws -> Row {
    var result: Row = [:]
    for key in ["id", "environmentId", "label", "kind", "base", "platform", "hostKeyId"] {
      result[key] = host[key]
    }
    result["subjectId"] = try Proof(stored: host.text("proof")).thumbprint
    return result
  }

  func catalog() throws -> Row {
    var data: Row = ["account": NSNull(), "hosts": try devices.values.map(exposed)]
    if let account {
      data["account"] = try ["email": account.text("email"), "relay": account.text("relay")]
    }
    return data
  }

  func pair(_ params: Row) async throws -> Row {
    let origin = try secureBase(params.text("base"))
    let env = try params.text("expectedEnvironmentId")
    let code = try params.text("code").trimmingCharacters(in: .whitespacesAndNewlines)
    guard code.range(of: "^[A-Za-z0-9_-]{16}([A-Za-z0-9_-]{8})?$", options: .regularExpression) != nil
    else { throw Fault("PAIRING") }
    let descriptor = try await wire.probe(origin, expected: env)
    var entry = try create(kind: "direct", base: origin, env: env, label: descriptor.text("label"))
    entry["platform"] = descriptor["platform"]
    entry["grant"] = try await wire.issue(entry, code)
    let pin = try await wire.hostKey(entry)
    entry["hostKeyId"] = pin
    let previous = devices.filter {
      $0.value["kind"] as? String == "direct" && $0.value["environmentId"] as? String == env
        && $0.value["base"] as? String == origin
    }
    try update { hosts, _ in
      try bindIdentity(hosts, env, pin)
      for id in previous.keys { hosts.removeValue(forKey: id) }
      hosts[try entry.text("id")] = entry
    }
    for id in previous.keys { close(id) }
    return try exposed(entry)
  }

  @discardableResult
  func forget(_ id: String) throws -> Row {
    let host = try device(id)
    let owner = account
    close(id)
    try update { hosts, link in
      if host["kind"] as? String == "link" {
        var ignored = link?["ignored"] as? [String] ?? []
        ignored.append(try host.text("environmentId"))
        link?["ignored"] = ignored
      }
      hosts.removeValue(forKey: id)
    }
    retirePush(host, owner)
    return host
  }

  func remove(_ id: String, revoke: Bool) async throws -> Bool {
    let old = try forget(id)
    if !revoke { return false }
    let result = try? await wire.json(
      old.text("base"), "/api/v1/auth/logout", [:],
      key: Proof(stored: old.text("proof")), token: old.row("grant").text("access"))
    return result?.flag("ok") ?? false
  }

  func response(_ action: String, input: String) async -> String {
    do {
      let result = try await execute(action, object(input))
      if let content = result as? Raw { return try raw(["raw": content.value]) }
      return try raw(["value": result])
    } catch {
      let reason: Fault
      if let failure = error as? Fault {
        reason = failure
      } else if let network = error as? URLError {
        if network.code == .userAuthenticationRequired {
          reason = Fault("PROXY_AUTH", 407)
        } else {
          reason = Fault((-1206 ... -1200).contains(network.errorCode) ? "HTTPS" : "NETWORK")
        }
      } else {
        reason = Fault("INVALID")
      }
      var payload: Row = ["error": reason.code, "status": reason.status]
      if let retryAfter = reason.retryAfter, retryAfter > 0 {
        payload["retryAfter"] = retryAfter
      }
      return (try? raw(payload))
        ?? "{\"error\":\"INVALID\"}"
    }
  }

  func execute(_ action: String, _ p: Row) async throws -> Any {
    func base() throws -> String { try secureBase(p.text("base")) }
    let id = p["id"] as? String ?? ""
    let generation = p["generation"] as? String ?? ""
    switch action {
    case "read": return try files.read(p.text("key")) as Any? ?? NSNull()
    case "write":
      guard let value = p["value"] as? String else { throw Fault("INVALID") }
      try files.write(value, key: p.text("key"))
      return NSNull()
    case "removeFile":
      try files.write(nil, key: p.text("key"))
      return NSNull()
    default: try load()
    }
    switch action {
    case "catalog": return try catalog()
    case "networkProxyGet": return wire.currentProxy().row
    case "networkProxySet":
      let next = try NetworkProxyConfig.from(p)
      try files.writeAuthFile("network-proxy", value: try raw(next.row))
      try wire.configureProxy(next)
      for active in Array(sessions.values) { ended(active, revoked: false) }
      return next.row
    case "networkProxyTest":
      let candidate = try NetworkProxyConfig.from(p)
      let probeSuffix = (p["targetKind"] as? String) == "direct" ? "/api/v1/descriptor" : "/api/v1/status"
      let target: String
      if let explicit = p["target"] as? String, !explicit.isEmpty {
        target = try secureBase(explicit) + probeSuffix
      } else if let relay = account?["relay"] as? String, let clean = try? secureBase(relay) {
        target = clean + "/api/v1/status"
      } else {
        target = "https://link.kivio-desktop.xyz/api/v1/status"
      }
      let latencyMs = try await wire.testProxy(candidate, target: target)
      return ["latencyMs": latencyMs]
    case "fetchPreview": return try await wire.fetchPreview(base(), p.text("path"))
    case "discoverLanHosts":
      let timeoutMs = (p["timeoutMs"] as? NSNumber)?.intValue ?? 1600
      return await LanDiscovery.discover(timeoutMs: timeoutMs)
    case "verificationCode": return try Proof(stored: device(id).text("proof")).verification
    case "probe": return try await wire.probe(base())
    case "pair": return try await pair(p)
    case "remove": return try await remove(id, revoke: p.flag("revoke"))
    case "linkStatus": return try await status(base())
    case "startDeviceAuth": return try await begin(base())
    case "pollDeviceAuth": return try await poll(id)
    case "cancelDeviceAuth":
      if pending?["id"] as? String == id { resetAuth() }
    case "login": try await login(base(), p)
    case "logout": try logout()
    case "refreshLink": return try await discover()
    case "connect": return try await connect(id, generation)
    case "disconnect":
      if sessions[id]?.generation == generation { close(id) }
    case "ack", "subscribe", "workspaceWatch", "checkConnection", "shell", "rpc":
      guard let stream = sessions[id], stream.generation == generation, stream.ready else {
        throw Fault("STALE")
      }
      return try await perform(action, p, stream)
    default: return try await pushAction(action, p)
    }
    return NSNull()
  }
}
