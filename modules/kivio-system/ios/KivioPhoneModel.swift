import Foundation
import Security
#if canImport(KivioPhoneAgent)
import KivioPhoneAgent
#elseif KIVIO_REQUIRE_APPLE_AGENT
#error("Required KivioPhoneAgent module is unavailable. Rebuild the XCFramework and reinstall pods.")
#endif

/// Device-only Keychain storage. The model library resolves each assignment
/// against its own group immediately before starting the request.
actor KivioPhoneModel {
  private typealias Library = KivioModelLibrary
  private enum Issue: Error { case invalid, unavailable, missing, storage, failure }
  private var active: UInt64?
  private var starter: UInt64?
  private var local: (id: UUID, task: Task<String, Error>)?
  private let service = (Bundle.main.bundleIdentifier ?? "app.kivio") + ".phone-provider.v1"
  private var query: [String: Any] {
    [kSecClass as String: kSecClassGenericPassword,
     kSecAttrAccount as String: "default",
     kSecAttrService as String: service]
  }
  private func load() throws -> Library? {
    guard UserDefaults.standard.bool(forKey: service) else { return nil }
    var request = query
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    var object: CFTypeRef?
    let status = SecItemCopyMatching(request as CFDictionary, &object)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = object as? Data else { throw Issue.storage }
    return try Library.decode(data)
  }
  private func store(_ p: Library) throws {
    let attributes: [String: Any] = [
      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
      kSecValueData as String: try JSONEncoder().encode(p)
    ]
    var code = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
    if code == errSecItemNotFound {
      code = SecItemAdd(query.merging(attributes) { _, new in new } as CFDictionary, nil)
    }
    guard code == errSecSuccess else { throw Issue.storage }
    UserDefaults.standard.set(true, forKey: service)
  }
  func remove() throws {
    cancel()
    let code = SecItemDelete(query as CFDictionary)
    guard code == errSecSuccess || code == errSecItemNotFound else { throw Issue.storage }
    UserDefaults.standard.removeObject(forKey: service)
  }

  func settings() throws -> [String: String] {
    #if canImport(KivioPhoneAgent)
    let library = try load() ?? Library()
    return try library.settings()
    #else
    return ["support": "unavailable"]
    #endif
  }

  func save(_ input: [String: String]) throws -> [String: String] {
    var library = try load() ?? Library()
    let edited = try library.apply(input)
    let result = try library.settings(edited: edited)
    cancel()
    try store(library)
    return result
  }

  func useOnline(_ enabled: Bool) throws -> [String: String] {
    guard var library = try load() else { throw Issue.missing }
    try library.useOnline(enabled)
    cancel()
    try store(library)
    return try library.settings()
  }

  func cancel() {
    #if canImport(KivioPhoneAgent)
    if let id = active { kivio_apple_cancel(id) }
    #endif
    active = nil
    starter = nil
    local?.task.cancel()
    local = nil
  }
  func onDevice(_ text: String, mode: String, instructions: String? = nil) async throws -> String {
    cancel()
    let id = UUID()
    let task = Task { try await KivioDeviceTools.complete(text, mode: mode, instructions: instructions) }
    local = (id, task)
    defer { if local?.id == id { local = nil } }
    let result = try await task.value
    guard local?.id == id else { throw CancellationError() }
    return result
  }
  func list(_ input: [String: String]) async throws -> String {
    let library = try load() ?? Library()
    let p = try library.connection(input)
    return try await request(p, operation: "models", model: "", system: "", text: "")
  }
  func process(_ text: String, system: String, decision: Bool, expected: [String: String]) async throws -> String {
    guard let library = try load(), !text.isEmpty, text.utf16.count <= 12000,
          !text.utf8.contains(0), system.utf8.count <= 8192 else { throw Issue.invalid }
    let target = try library.selected(decision ? .decision : .chat, expected: expected)
    let effort = target.main && target.operation == "text" ? expected["effort"] ?? "" : ""
    guard effort.isEmpty || (effort.range(of: #"^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$"#, options: .regularExpression) != nil &&
          !["persistent", "default"].contains(effort.lowercased())) else { throw Issue.invalid }
    return try await request(target.connection, operation: target.operation, model: target.model, system: system, text: text,
                             effort: effort, nested: expected["nested"] == "yes")
  }

  func projectBrief(_ text: String, expected: [String: String]) async throws -> String {
    try await lightRequest(text, expected: expected, starters: false)
  }

  func starterPrompts(_ text: String, expected: [String: String]) async throws -> String {
    guard active == nil, local == nil else { throw Issue.unavailable }
    let result = try await lightRequest(text, expected: expected, starters: true)
    // A role or account may have changed while the provider was answering.
    guard let current = try load() else { throw Issue.missing }
    _ = try current.selected(.light, expected: expected)
    return result
  }

  private func lightRequest(_ text: String, expected: [String: String], starters: Bool) async throws -> String {
    guard let library = try load(), !text.isEmpty, text.utf8.count <= (starters ? 160 : 2048),
          !text.utf8.contains(0) else { throw Issue.invalid }
    let target = try library.selected(.light, expected: expected)
    let effort = expected["effort"] ?? ""
    guard ["", "low", "minimal", "min", "none", "off"].contains(effort.lowercased())
      else { throw Issue.invalid }
    return try await request(target.connection, operation: starters ? "starters" : "brief",
                             model: target.model, system: "", text: text,
                             effort: effort, nested: expected["nested"] == "yes")
  }

  func reviewSkill(_ text: String, expected: [String: String]) async throws -> String {
    guard text.utf8.count <= 256 * 1024, !text.utf8.contains(0),
          active == nil || active == starter else { throw Issue.invalid }
    if expected["enabled"] == "yes" {
      guard let library = try load() else { throw Issue.missing }
      // User-authored skill instructions belong to the chat account. Never
      // forward them to an inferred lightweight planner or the classifier.
      let target = try library.selected(.chat, expected: expected)
      return try await request(target.connection, operation: "skills", model: target.model, system: "", text: text)
    }
    return try await request(nil, operation: "skills", model: "", system: "", text: text)
  }

  private func request(_ p: Library.Connection?, operation: String, model: String, system: String, text: String,
                       effort: String = "", nested: Bool = false) async throws -> String {
    #if canImport(KivioPhoneAgent)
    var payload: [String: Any] = ["operation": operation, "system": system, "input": text]
    if let profile = p {
      var provider: [String: Any] = ["endpoint": profile.base + "/chat/completions", "model": model, "key": profile.key]
      if !effort.isEmpty {
        provider["effort"] = effort
        provider["nested_effort"] = nested
      }
      payload["provider"] = provider
    }
    let data = try JSONSerialization.data(withJSONObject: payload)
    // Empty-chat suggestions have the lowest priority. A project brief can
    // pre-empt one, and neither can interrupt a chat or on-device work.
    let background = operation == "starters"
    if background || operation == "brief" {
      if !background, let starter, active == starter { cancel() }
      guard active == nil, local == nil else { throw Issue.unavailable }
    } else {
      cancel()
    }
    let id = kivio_apple_reserve()
    active = id
    if background { starter = id }
    defer { if active == id { active = nil; starter = nil } }
    let result = try await withTaskCancellationHandler(operation: {
      try await Task.detached(priority: background ? .background : .userInitiated) {
        try data.withUnsafeBytes { (buffer: UnsafeRawBufferPointer) throws -> String in
          guard let ptr = kivio_apple_request(id, buffer.bindMemory(to: UInt8.self).baseAddress, buffer.count)
          else { throw Issue.failure }
          defer { kivio_apple_free(ptr) }
          return String(cString: ptr)
        }
      }.value
    }, onCancel: { kivio_apple_cancel(id) })
    guard active == id, !Task.isCancelled else { throw CancellationError() }
    return result
    #else
    throw Issue.unavailable
    #endif
  }
}
