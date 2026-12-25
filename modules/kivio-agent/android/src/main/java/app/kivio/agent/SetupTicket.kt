package app.kivio.agent

/** A setup tap can only continue the current request. This ticket is private
 * process memory, never a deep link, a stored plan or an OS permission. */
internal data class SetupTicket(
  val token: String,
  val step: String,
  val issuedAt: Long,
  val provider: String,
  val selector: String,
  val profile: String,
  val bot: String,
  val approval: String,
  val visibleApps: List<String> = emptyList(),
  val sharing: String = "",
  val reviewedMessage: Boolean = false,
  val contactCheck: Boolean = false,
  val messagePackage: String = "",
  val scope: String = "",
) {
  companion object { const val TTL = 300000L }

  fun valid(
    id: String,
    now: Long,
    owner: String,
    decision: String,
    actor: String,
    level: String,
    expectedScope: String = "",
  ): Boolean =
    id.isNotBlank() && id == token && now - issuedAt in 0L until TTL &&
      provider == owner && selector == decision && bot == actor && approval == level &&
      profile.isNotBlank() && (profile == owner || profile == decision) &&
      (scope.isEmpty() || expectedScope.isEmpty() || scope == expectedScope)

  // Opening a search is not permission to send. A strict-mode ticket must
  // retain its post-lookup check across a foreground setup continuation.
  fun permitsLookup(draft:MessageRequest)=draft.surface=="visible" && sharing.isEmpty() &&
    visibleApps==listOf(draft.packageId) && contactCheck==(draft.check!=null) &&
    (approval!="always" || contactCheck)

  // Never initiate a root request or a download by returning to the app.
  fun openOnTap(current: String): Boolean =
    (approval != "always" || (reviewedMessage || contactCheck) && messagePackage.isNotEmpty() && visibleApps.singleOrNull()==messagePackage &&
      current in setOf("READY","CONTROLS","RECONNECT")) && (current == "READY" ||
      (step == current && current in setOf("LINK", "START_SERVICE", "NOTIFICATIONS", "CONTROLS", "RECONNECT")))
}
