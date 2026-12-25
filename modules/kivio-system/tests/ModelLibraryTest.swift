import Foundation

// Run from modules/kivio-system with
// swiftc -swift-version 5 -parse-as-library ios/KivioModelLibrary.swift tests/ModelLibraryTest.swift -o /tmp/kivio-model-test
// /tmp/kivio-model-test
@main
enum ModelLibraryTest {
  typealias Library = KivioModelLibrary

  static func rejected(_ body: () throws -> Void) {
    do {
      try body()
      fatalError("Unexpected model dispatch")
    } catch is Library.Issue {
      return
    } catch {
      fatalError("Unexpected error type")
    }
  }

  static func main() throws {
    let model = "vendor/GPT-6-Luna:latest"
    let old = Data(#"{"base":"https://chat.invalid/v1","key":"fixture-one","model":"vendor/GPT-6-Luna:latest","enabled":true,"light":"vendor/GPT-6-Luna:latest","decision":""}"#.utf8)
    var library = try Library.decode(old)
    var profile = try library.settings()
    precondition(profile["planningMode"] == "v2" && profile["enabled"] == "yes")
    precondition(profile["chatId"] == "legacy-0" && profile["lightId"] == "legacy-0")
    precondition(!profile.values.contains { $0.contains("fixture-one") })
    let chat = try library.selected(.chat, expected: profile)
    let light = try library.selected(.light, expected: profile)
    precondition(chat.model == model && chat.operation == "text" && chat.main)
    precondition(light.model == model && light.operation == "text")

    func choose(_ role: String, _ id: String) throws {
      _ = try library.apply(["action": role, "id": id, "revision": profile["revision"]!])
      profile = try library.settings()
    }
    func request(_ operation: String) -> [String: String] {
      var expected = profile
      expected["operation"] = operation
      return expected
    }
    rejected { _ = try library.selected(.decision, expected: request("choice")) }
    try choose("decision", "legacy-0")
    let explicit = try library.selected(.decision, expected: request("choice"))
    let plan = try library.selected(.decision, expected: request("text"))
    precondition(explicit.operation == "choice" && explicit.main)
    precondition(plan.operation == "text" && plan.model == explicit.model)
    rejected { _ = try library.selected(.chat, expected: request("choice")) }
    rejected { _ = try library.selected(.light, expected: request("choice")) }
    rejected { _ = try library.selected(.decision, expected: request("unknown")) }
    rejected { _ = try library.selected(.decision, expected: profile) }

    // The same model name in another account has a different identity.
    let before = profile
    let group = try library.apply([
      "revision": profile["revision"]!, "action": "group", "name": "Secondary",
      "base": "https://other.invalid/v1", "key": "fixture-two",
      "entries": #"[{"model":"vendor/GPT-6-Luna:latest"},{"model":"text"}]"#
    ])!
    profile = try library.settings()
    rejected { _ = try library.selected(.chat, expected: before) }
    let groups = try JSONSerialization.jsonObject(with: Data(profile["catalog"]!.utf8)) as! [[String: Any]]
    let entries = groups.first { $0["id"] as? String == group }!["entries"] as! [[String: String]]
    try choose("light", entries[0]["id"]!)
    let pinned = try library.selected(.decision, expected: request("text"))
    precondition(pinned.main && pinned.connection.base == chat.connection.base)
    try choose("decision", "")
    let fallback = try library.selected(.decision, expected: request("text"))
    precondition(!fallback.main && fallback.connection.base == "https://other.invalid/v1")
    precondition(fallback.model == model && fallback.operation == "text")
    rejected { _ = try library.selected(.decision, expected: request("choice")) }
    for field in ["revision", "planningMode", "decisionId", "chatId", "lightId", "lightOff", "lightBase", "enabled"] {
      var stale = request("text")
      stale[field] = "stale"
      rejected { _ = try library.selected(.decision, expected: stale) }
    }
    try choose("decision", entries[1]["id"]!)
    rejected { _ = try library.selected(.decision, expected: request("choice")) }
    let standard = try library.selected(.decision, expected: request("text"))
    precondition(standard.model == "text" && !standard.main)
    try choose("decision", "")
    try choose("light", "off")
    let shared = try library.selected(.decision, expected: request("text"))
    precondition(shared.main && shared.operation == "text")
    rejected { _ = try library.selected(.light, expected: profile) }

    try choose("light", entries[0]["id"]!)
    try choose("decision", entries[0]["id"]!)
    let active = request("choice")
    try library.useOnline(false)
    profile = try library.settings()
    rejected { _ = try library.selected(.decision, expected: active) }
    for role in [Library.Role.chat, .light, .decision] {
      rejected { _ = try library.selected(role, expected: request("text")) }
    }
    try library.useOnline(true)
    profile = try library.settings()
    _ = try library.apply(["revision": profile["revision"]!, "action": "remove", "group": group])
    let restored = try Library.decode(JSONEncoder().encode(library))
    let repaired = try restored.settings()
    precondition(repaired["lightOff"] == "yes" && repaired["decisionId"] == "")
    let retained = try restored.selected(.chat, expected: repaired)
    precondition(retained.model == model && retained.connection.base == chat.connection.base)
  }
}
