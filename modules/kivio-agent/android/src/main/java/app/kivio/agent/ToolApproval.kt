package app.kivio.agent

/** Only system actions from the current, still-visible request can be automatic.
 * Setup, privilege grants, terminal input and external sharing are never automatic. */
internal object ToolApproval {
  const val HANDOFF_MS=45_000L
  fun canHandOff(kind:String,level:String?,age:Long,focused:Boolean,unlocked:Boolean,manual:Boolean):Boolean =
    focused && unlocked && !manual && age in 0 until HANDOFF_MS && automatic(kind,level)

  fun automatic(kind:String,level:String?):Boolean=when(kind){
    "onScreen","panel","visibleApp","wifi","bluetooth","battery","linux" -> level=="full" || level=="sensitive"
    "map","timer","calendar","alarm" -> level=="full"
    else -> false
  }
}
