package app.kivio.agent

/** Local presentation only. Never keep or report the matching line. */
internal enum class FrameProtection(private val zh:String,private val en:String){
  CAPTION("本机识别到可能受保护的文字，本次画面未发送。请稍后重试。",
    "The device detected potentially sensitive text. This screen was not sent. Retry later."),
  IMAGE("本机检测到可能敏感的号码，未发送截图。请稍后重试。",
    "The device detected a potentially sensitive number. No screenshot was sent. Retry later."),
  UNAVAILABLE("本机还无法核对新画面，请稍后重试。",
    "The device could not check a fresh screen. Retry later.");

  fun message(english:Boolean)=if(english)en else zh

  companion object {
    fun block(reading:ScreenReading?,sharingImage:Boolean,recheck:Boolean=false):FrameProtection?=when{
      reading?.sensitive==true->CAPTION
      (sharingImage || recheck) && reading?.privateImage==true->IMAGE
      recheck && (reading?.complete!=true || reading.lines.none{it.text.isNotBlank()})->UNAVAILABLE
      else->null
    }
  }
}
