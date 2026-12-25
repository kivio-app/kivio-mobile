package app.kivio.agent

/** Classify known protocol families, not user instructions. Unknown IDs remain
 * available for compatible custom gateways via their manual model field. */
internal enum class ModelUse(val title:String,val shortLabel:String) {
  CHAT("对话 / 决策","Chat"), INPUT("语音识别","ASR"), OUTPUT("语音朗读","TTS"), LIVE("实时对话","Live"), IMAGE("图片生成","Images"), OTHER("其他接口","Other");
  companion object {
    fun name(id:String)=id.substringAfterLast('/').substringBefore(':').trim().lowercase()
    fun of(id:String):ModelUse {
      val name=name(id)
      if(name.startsWith("gpt-image") && ImageService.supports(id))return IMAGE
      return when {
        name.contains("transcrib") || name.contains("transcript") || name.contains("whisper") ||
          name.contains("seedasr") || name.contains("sauc") || name.startsWith("nova-") ||
          name.contains("dictation") || inputToken.containsMatchIn(name) -> INPUT
        name.startsWith("gpt-live") || name.startsWith("gpt-realtime") || name.contains("realtime-preview") -> LIVE
        name.contains("tts") || name.startsWith("aura-") || name.startsWith("speech-") ||
          name.contains("synthesi") || name.contains("text-to-speech") -> OUTPUT
        name.startsWith("text-embedding") || name.startsWith("omni-moderation") || name.startsWith("gpt-image") ||
          name.startsWith("gpt-audio") || name.startsWith("dall-e") || name.startsWith("sora-") -> OTHER
        else -> CHAT
      }
    }
    private val inputToken=Regex("(^|[-._])(asr|stt)([-._]|$)")
    fun matches(id:String,filter:String):Boolean{
      val q=filter.trim()
      if(id.contains(q,true)) return true
      val kind=of(id)
      if(kind!=CHAT && (kind.title.contains(q,true) || kind.shortLabel.contains(q,true)))return true
      if(kind==IMAGE && listOf("生图","绘图","图片生成","图像生成","image generation").any{it.contains(q,true)})return true
      return (name(id)==DecisionRoute.MODEL &&
        listOf("decision","decisions","决策","决策模型","openai decisions","轻量模型","lightweight").any{it.contains(q,true)})
    }
    fun canChat(id:String)=id.isNotBlank() && of(id)==CHAT
    fun speech(out:Boolean)=if(out)OUTPUT else INPUT
  }
}

internal object VoiceCatalog {
  // Prefer the canonical (undated) model alias. The order is a protocol
  // preference, not an assumption that a larger version number is better.
  private val live=listOf("gpt-live-transcribe","gpt-transcribe","gpt-realtime-whisper","gpt-4o-transcribe","gpt-4o-mini-transcribe","whisper-1")
  private val clip=listOf("gpt-transcribe","gpt-4o-transcribe","gpt-4o-mini-transcribe","whisper-1")
  private val tts=listOf("gpt-4o-mini-tts","tts-1-hd","tts-1")
  fun compatible(id:String, out:Boolean, file:Boolean):Boolean {
    val use=ModelUse.of(id)
    if(use!=ModelUse.speech(out))return false
    if(out)return true
    val model=ModelUse.name(id)
    if(model.contains("diarize"))return false
    return !file || !(model.startsWith("gpt-live-transcribe")||model.startsWith("gpt-realtime-whisper"))
  }
  fun options(ids:List<String>,out:Boolean,file:Boolean=false):List<String>{
    val order=if(out)tts else if(file)clip else live
    fun rank(id:String):Int{
      val key=ModelUse.name(id)
      val canonical=order.indexOf(key)
      if(canonical>=0)return 2*canonical
      val version=order.indexOfFirst{key.startsWith("$it-")}
      return if(version>=0)2*version+1 else 100
    }
    return ids.distinct().filter{compatible(it,out,file)}.sortedWith(compareBy<String>{rank(it)}.thenByDescending{it})
  }
  fun recommended(id:String,out:Boolean,file:Boolean)=ModelUse.name(id) == (if(out)tts else if(file)clip else live).first()
  fun blocked(id:String,out:Boolean,file:Boolean):Boolean{
    if(compatible(id,out,file))return false
    val name=ModelUse.name(id)
    return ModelUse.of(id)!=ModelUse.CHAT || name.startsWith("gpt-") || name.matches(Regex("o[134](-.*)?"))
  }
}
