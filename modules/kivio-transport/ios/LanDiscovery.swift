import Foundation
import Network

/// Discovers Kivio hosts advertised on the local network via `_kivio._tcp.local.` mDNS/Bonjour.
/// Strictly reads public identity TXT records (`env_id`, `label`, `os`, `machine`, `version`, `ts_https`).
enum LanDiscovery {
  static let serviceType = "_kivio._tcp"

  private final class SessionState: @unchecked Sendable {
    var collected: [String: Row] = [:]
    var finished = false
    let browser: NWBrowser
    let continuation: CheckedContinuation<[Row], Never>

    init(browser: NWBrowser, continuation: CheckedContinuation<[Row], Never>) {
      self.browser = browser
      self.continuation = continuation
    }

    func finish() {
      guard !finished else { return }
      finished = true
      browser.stateUpdateHandler = nil
      browser.browseResultsChangedHandler = nil
      browser.cancel()
      let sorted = collected.values.sorted { lhs, rhs in
        let lHttps = (lhs["tailscaleHttpsUrl"] as? String)?.isEmpty == false
        let rHttps = (rhs["tailscaleHttpsUrl"] as? String)?.isEmpty == false
        if lHttps != rHttps { return lHttps }
        let lName = (lhs["label"] as? String ?? "").lowercased()
        let rName = (rhs["label"] as? String ?? "").lowercased()
        return lName < rName
      }
      continuation.resume(returning: sorted)
    }
  }

  static func discover(timeoutMs: Int = 1600) async -> [Row] {
    let clampedMs = max(500, min(5000, timeoutMs))
    return await withCheckedContinuation { continuation in
      let queue = DispatchQueue(label: "app.kivio.transport.lan-discovery")
      let params = NWParameters.tcp
      params.includePeerToPeer = true
      let browser = NWBrowser(
        for: .bonjourWithTXTRecord(type: serviceType, domain: "local."),
        using: params
      )
      let state = SessionState(browser: browser, continuation: continuation)

      browser.browseResultsChangedHandler = { results, _ in
        for result in results {
          var serviceName = ""
          if case .service(let name, _, _, _) = result.endpoint {
            serviceName = name
          }
          var txt: [String: String] = [:]
          if case .bonjour(let record) = result.metadata {
            txt = record.dictionary
          }
          let envId = (txt["env_id"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
          let key = envId.isEmpty ? serviceName : envId
          guard !key.isEmpty else { continue }
          let label = (txt["label"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
          let tsRaw = (txt["ts_https"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
          let tsHttps = tsRaw.hasPrefix("https://") ? tsRaw.trimmingCharacters(in: CharacterSet(charactersIn: "/")) : ""
          var row: Row = [
            "environmentId": envId.isEmpty ? key : envId,
            "label": label.isEmpty ? (serviceName.isEmpty ? key : serviceName) : label,
            "source": tsHttps.isEmpty ? "lan" : "lan+tailscale",
          ]
          if !tsHttps.isEmpty { row["tailscaleHttpsUrl"] = tsHttps }
          if let os = txt["os"]?.trimmingCharacters(in: .whitespacesAndNewlines), !os.isEmpty {
            row["os"] = os
          }
          if let machine = txt["machine"]?.trimmingCharacters(in: .whitespacesAndNewlines), !machine.isEmpty {
            row["machine"] = machine
          }
          if let version = txt["version"]?.trimmingCharacters(in: .whitespacesAndNewlines), !version.isEmpty {
            row["version"] = version
          }
          state.collected[key] = row
        }
      }

      browser.stateUpdateHandler = { browserState in
        if case .failed = browserState {
          state.finish()
        }
      }

      browser.start(queue: queue)
      queue.asyncAfter(deadline: .now() + .milliseconds(clampedMs)) {
        state.finish()
      }
    }
  }
}
