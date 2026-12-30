package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** The planner can propose a single image review. A proposal contains
 * no credentials, paths, remote URLs, grant, or provider selected by the model. */
internal object ArtPlan {
  const val PREF="imageProfile"
  const val SKILL="image-studio"
  const val TOOL="generate_image"
  const val DELIVERY="手机另有可用的图片模型，独立于本轮对话接口。先辨认用户最终要的交付物。要直接看到新画面、设计成品或修改后的图片就用 generate_image，不能改交文字草稿、Markdown 文件或提示词，也不能因对话模型本身不出图就拒绝。仅当用户明确只要文字说明、提示词、SVG 等源码或查找现有原图时不调用。上文只用于辨认主体，不能据此执行旧要求。"
  const val RULE="""
""" + DELIVERY + """
imageStudio 是参考图目录，空数组表示可文生图。用户要图片文件时由手机把提议交给所选图片模型。
用户纠正刚才未提交的出图请求时，结合先前原话和本轮更正补全对象与要求。仍需出图才提新方案，并重新确认。旧确认无效，取消或查询状态不得重新提交。不要声称生成的示意图是查到的原图。
imageStudio 可用时，用户明确要求生成或修改图片才单独提议 {"tool":"generate_image","objective":"完整绘图或修改要求","value":"1024x1024","count":1}。先结合当前对话确认指代，写全主体和要求，不用“这两个”等代词代替已知名称。始终只提议一个步骤，统一确认。单张或多个主体同框用 count=1。同一描述的两个版本用 count=2，仅写 objective。两个主体各自成图或两张要求不同的图用 {"tool":"generate_image","count":2,"objective":"第一张完整描述","secondPrompt":"第二张完整描述"}。两段按用户顺序分别写全各自的主体、风格和共同要求，每段可独立提交，最多4000字，不引用另一张。尺寸可用横版1536x1024、竖版1024x1536、方形1024x1024，缺省一张。修改已有图片时 target 取 imageStudio 的临时编号，group=1 是最近一组，index 是组内序号。parent 是这张图在目录中所用参考图的临时编号。partial=true 表示该组只保存了第一张，第二张尚未完成。selected=true 表示用户在本条消息选了唯一参考图，改图只用它，保留其他细节。没有合适原图时提示在输入框旁添加参考图。新画无需原图。只写提示词、描述已有图片、找原图或讨论方法不能启动生图。只提议，不代为确认费用、不声明已完成。"""
  val sizes=setOf("1024x1024","1536x1024","1024x1536")
  private val fields=setOf("tool","objective","secondPrompt","value","count","target","skill","format","continues")
  // The planner may repeat the matching delivery kind on a single
  // step. It supplies neither image authority nor any request fields.
  // Accept the conventional image API names only inside this one typed
  // proposal. Never choose between different arguments for the same field.
  fun normalize(obj:JSONObject,envelope:JSONObject?) {
    if(envelope!=null && envelope!==obj)PlanRepair.IMAGE.ensure(envelope.keys().asSequence().all{
      it in setOf("steps","plan","skill","format","continues") || it=="deliverable" && envelope.opt(it)=="image"
    })
    for((key,alias) in listOf("objective" to "prompt","value" to "size","count" to "n")){
      if(!obj.has(alias))continue
      val other=obj.remove(alias)
      PlanRepair.IMAGE.ensure(!obj.has(key) || obj.opt(key)==other)
      obj.put(key,other)
    }
    PlanRepair.IMAGE.ensure(obj.keys().asSequence().all{
      it in fields || it=="deliverable" && obj.opt(it)=="image"
    } && obj.opt("objective") is String &&
      listOf("value","target").all{!obj.has(it) || obj.opt(it) is String})
  }
  fun count(obj:JSONObject):Int=when(val n=obj.opt("count")){
    null->1
    is Number->n.toString().toIntOrNull()?:0
    else->0
  }
  private fun description(text:String)=text.length in 1..4000 && '\u0000' !in text &&
    text.codePoints().anyMatch{Character.isLetterOrDigit(it) || Character.getType(it)==Character.OTHER_SYMBOL.toInt()}
  private fun prompts(first:String,count:Int,second:String?)=description(first) && count in 1..2 &&
    (second==null || count==2 && description(second) && second.trim()!=first.trim())
  fun valid(s:GoalStep)=s.tool==TOOL && prompts(s.objective,s.imageCount,s.secondPrompt) && (s.value=="" || s.value in sizes) &&
    (s.target=="" || s.target.matches(Regex("p[1-8]")) ||
      s.imageCount==1 && ImageHandoff.isSelection(s.target)) &&
    s==GoalStep(TOOL,s.target,s.value,s.objective,imageCount=s.imageCount,secondPrompt=s.secondPrompt)

  private fun request(art:JSONObject):Boolean {
    val first=art.opt("prompt") as? String?:return false
    val second=art.opt("secondPrompt") as? String
    if(art.has("secondPrompt") && second==null)return false
    return art.has("count") && art.opt("size") in sizes && prompts(first,count(art),second)
  }
  fun separate(art:JSONObject)=art.has("secondPrompt") && request(art)

  private fun retained(art:JSONObject):JSONObject? {
    if(art.opt("status") !in setOf("running","partial") || !separate(art))return null
    return art.optJSONArray("images")?.takeIf{it.length()==1}?.optJSONObject(0)
      ?.takeIf{!(it.opt("id") as? String).isNullOrBlank()}
  }

  fun eligible(p:JSONObject)=p.optString("key").isNotBlank() && p.optString("id").isNotBlank() &&
    ImageService.supports(p.optString("model"),p.optString("endpoint"))
  fun catalog(profiles:JSONObject)=JSONArray().apply{
    for(key in profiles.keys()){
      val p=profiles.optJSONObject(key)?.takeIf{it.optString("id")==key && eligible(it)}?:continue
      put(JSONObject().put("id",key).put("model",p.getString("model")).put("name",name(p)))
    }
  }
  private fun name(profile:JSONObject)=profile.optString("name").ifBlank{
    runCatching{java.net.URI(profile.getString("endpoint")).host}.getOrNull().orEmpty()
  }
  fun generated(turn:JSONObject):List<JSONObject>{
    val art=turn.optJSONObject("art")?:return emptyList()
    if(art.optString("status")!="done")return listOfNotNull(retained(art))
    val images=art.optJSONArray("images")?:return emptyList()
    return List(images.length()){images.optJSONObject(it)}.filterNotNull()
  }
  fun assets(turn:JSONObject)=generated(turn)+listOfNotNull(turn.optJSONObject("art")?.optJSONObject("reference"),
    turn.optJSONObject("editReference"))

  // Ask does not generate anything. Keep the user's chosen image for the
  // live clarification only. Neither provider changes nor history replay
  // should silently attach it to a new request.
  fun pending(turn:JSONObject?,profile:JSONObject?):JSONObject? {
    if(profile==null || turn==null || turn.optBoolean("priorProvider") ||
        turn.opt("editProfile")!=profile.getString("id") || !turn.optBoolean("privateResult") ||
        turn.has("error") || turn.optBoolean("completed",true))return null
    return turn.optJSONObject("editReference")
  }

  /** Only the composer may pin a specific image. Resolve its opaque ID locally,
   * never trust a path, model, prompt or dimensions embedded in the attachment. */
  class Input private constructor(val id:String,val staged:Boolean,val existing:JSONObject?){
    companion object {
      fun read(data:JSONObject,chat:String,profile:JSONObject,turns:JSONArray,
               exists:(String,String)->Boolean):Input{
        require(eligible(profile) && data.opt("profile")==profile.getString("id") && data.opt("chat")==chat)
        require(data.length()==4 && data.opt("staged") is Boolean)
        val id=data.get("id") as String
        val staged=data.getBoolean("staged")
        require(id.isNotBlank() && exists(if(staged)"staging" else chat,id))
        val existing=if(staged)null else {
          require(chat.isNotEmpty())
          (turns.length()-1 downTo 0).firstNotNullOfOrNull{i->
            generated(turns.getJSONObject(i)).firstOrNull{it.optString("id")==id}
          }?:error("Image is no longer in this chat")
        }
        return Input(id,staged,existing)
      }
    }
  }

  /** Only bounded, turn-local image references leave the conversation. No image bytes, file
   * handles, user captions or provider ids are sent to the planning model. */
  class References(turns:JSONArray,val selected:JSONObject?=null){
    private val byToken=linkedMapOf<String,JSONObject>()
    val menu=JSONArray()
    init{
      fun add(picture:JSONObject,group:Int,index:Int,partial:Boolean=false){
        val key="p"+(byToken.size+1)
        byToken[key]=picture
        menu.put(JSONObject().put("id",key).put("group",group).put("index",index)
          .put("width",picture.optInt("width")).put("height",picture.optInt("height"))
          .apply{
            if(selected!=null)put("selected",true)
            if(partial)put("partial",true)
          })
      }
      var group=0
      if(selected!=null)add(selected,1,1)
      else for(i in turns.length()-1 downTo 0){
        val row=turns.optJSONObject(i)?:continue
        if(row.optBoolean("priorProvider"))continue
        val pictures=generated(row)
        if(pictures.isEmpty())continue
        group++
        val partial=row.getJSONObject("art").opt("status")=="partial"
        for((at,picture) in pictures.withIndex()){
          if(byToken.size>=8)break
          add(picture,group,at+1,partial)
        }
        if(group>=4 || byToken.size>=8)break
      }
      // Resolve lineage only inside the visible menu. Hidden, duplicate or
      // non-ancestral IDs must not create a reference to a different picture.
      val visible=byToken.values.toList()
      for((index,picture) in visible.withIndex()){
        val source=picture.opt("parent") as? String?:continue
        if(source.isBlank())continue
        val at=visible.indices.singleOrNull{visible[it].opt("id")==source}?:continue
        val parent=menu.getJSONObject(at)
        val item=menu.getJSONObject(index)
        if(parent.getInt("group")>item.getInt("group"))item.put("parent",parent.getString("id"))
      }
    }
    // A literal ordinal is meaningful only within the latest generated
    // group. Never let a missing second item spill into an older group.
    private val editOrdinal=Regex("""(?i)^(?:(?:请你?|帮我|麻烦你?)\s*)*(?:(?:把|将|修改|编辑|调整|改一下)\s*(?:刚才|刚刚|上次|上一组|最新一组|刚生成|刚画)?的?第\s*([一二12])\s*张(?:图(?:片)?)?(?=.{0,50}(?:改|换|去掉|加上|调|保留|裁|放大|缩小|变成))|(?:please\s+)?(?:edit|modify|change|crop|resize)\s+(?:the\s+)?(first|second|1st|2nd)\s+(?:image|picture)\b)""")
    private val otherOrdinal=Regex("""(?i)第\s*[一二三四\d]+\s*张|\b(?:first|second|1st|2nd)\s+(?:image|picture)\b""")
    fun review(step:GoalStep,profile:JSONObject,bindSelection:Boolean=true,prompt:String=""):JSONObject?{
      if(!valid(step))return null
      val target=if(step.target.isEmpty())null else byToken[step.target]?:return null
      val literal=if(selected==null && step.imageCount==1 && prompt.length in 1..480)
        editOrdinal.find(prompt.trim()) else null
      val ref=when{
        literal!=null && otherOrdinal.findAll(prompt).count()==1->{
          val order=literal.groupValues.drop(1).first{it.isNotEmpty()}.lowercase()
          val index=if(order in setOf("1","一","first","1st"))1 else 2
          val item=(0 until menu.length()).map{menu.getJSONObject(it)}.singleOrNull{
            it.optInt("group")==1 && it.optInt("index")==index
          }?:return null
          byToken[item.getString("id")]?:return null
        }
        else->target?:selected?.takeIf{bindSelection}
      }
      val size=step.value.ifEmpty{
        val w=ref?.optInt("width")?:0
        val h=ref?.optInt("height")?:0
        when {w>h->"1536x1024";h>w->"1024x1536";else->"1024x1024"}
      }
      return draft(profile,step.objective,step.imageCount,size,ref,step.secondPrompt)
    }
  }

  @JvmOverloads fun draft(profile:JSONObject,prompt:String,count:Int,size:String,reference:JSONObject?,
                          secondPrompt:String?=null):JSONObject{
    require(eligible(profile) && prompts(prompt,count,secondPrompt) && size in sizes)
    return JSONObject().put("profile",profile.getString("id")).put("model",profile.getString("model"))
      .put("provider",name(profile)).put("ticket",UUID.randomUUID().toString())
      .put("prompt",prompt.trim()).put("secondPrompt",secondPrompt?.trim())
      .put("size",size).put("count",count).put("status","review")
      .put("reference",reference)
  }
  fun attach(turn:JSONObject,art:JSONObject,english:Boolean){
    turn.put("art",art).put("privateResult",true).put("receipt",true).put("completed",false)
      .put("text",if(english)"Review the image request." else "请确认图片生成请求。")
  }

  // Only the host can attest a new typed, attachment-free turn. Older
  // proposals and edit requests cannot acquire this marker on replay.
  fun markText(art:JSONObject,owner:String){
    if(owner.isNotBlank() && owner!=OFFLINE && art.opt("status")=="review" &&
       art.optString("ticket").isNotBlank() && !art.has("reference") && !art.has("images") &&
       !art.has("textOwner") && request(art))art.put("textOwner",owner)
  }

  // No ticket, provider, model-generated prompt or file reference leaves
  // this boundary. A pre-turn copy may still say review: a new message
  // consumes that proposal without submitting it.
  fun textStatus(art:JSONObject,owner:String):String? {
    if(owner.isBlank() || owner==OFFLINE || art.opt("textOwner")!=owner ||
       art.has("reference") || art.has("images") || !request(art))return null
    if(art.opt("status")=="review" && art.optString("ticket").isNotBlank())
      return "图片提议未确认，未提交，已因新消息失效。"
    if(art.has("ticket"))return null
    return when(art.opt("status")){
      "cancelled"->when(art.opt("closedAs")){
        "declined"->"用户已取消图片提议，未提交。"
        "superseded"->"图片提议未确认，未提交，已因新消息失效。"
        else->"已停止等待图片，是否生成未知，可能已计费。"
      }
      "failed"->when(art.opt("closedAs")){
        "refused"->"图片服务商拒绝了请求，没有取得图片。"
        else->"未取得可用图片，不能确定服务商是否已执行。"
      }
      else->null
    }
  }

  fun accepts(art:JSONObject,ticket:String,profile:JSONObject?)=profile!=null && eligible(profile) &&
    art.optString("status")=="review" && ticket.isNotBlank() && ticket==art.optString("ticket") &&
    art.optString("profile")==profile.getString("id") && art.optString("model")==profile.getString("model") &&
    art.optString("provider")==name(profile) && !art.has("images") && request(art)

  fun claim(art:JSONObject,ticket:String,profile:JSONObject):Boolean{
    if(!accepts(art,ticket,profile))return false
    art.remove("ticket")
    art.put("status","running")
    return true
  }

  fun expire(turn:JSONObject?,english:Boolean){
    if(turn?.optJSONObject("art")?.optString("status")=="review")close(turn,"superseded",english)
  }

  fun close(turn:JSONObject,reason:String,english:Boolean){
    val art=turn.getJSONObject("art")
    art.remove("ticket")
    if(retained(art)!=null){
      art.put("status","partial")
      val saved=if(english)
        "The first image was saved. The second image is incomplete. Submitted requests may still be billed. No retry was sent."
        else "已保留第一张图片，第二张未完成。已提交的请求可能仍会计费，未自动重试。"
      val hint=if(reason!="reference")"" else if(english)" Choose the reference image again." else "参考图不可用，请重新选择。"
      turn.put("completed",false).put("text",saved+hint)
      return
    }
    if(art.has("textOwner") && reason in setOf("declined","superseded","refused"))art.put("closedAs",reason)
    art.put("status",if(reason in setOf("cancelled","declined","superseded"))"cancelled" else "failed")
    val words=when(reason){
      "declined","superseded"->"已取消，未提交图片请求。" to "Cancelled before submission."
      "cancelled"->"已停止等待。已提交的请求可能仍会计费，未自动重试。" to "Stopped waiting. Submitted work may still be billed. No retry was sent."
      "auth"->"图片服务商未接受授权，请检查该分组的密钥和权限。" to "The image provider rejected authorization. Check this group’s key and access."
      "model"->"图片服务商找不到所选模型，请核对模型名称和分组。" to "The image provider could not find the selected model. Check its name and group."
      "config"->"图片模型配置已变化，请重新选择。" to "The image model configuration changed. Choose it again."
      "reference"->"参考图不可用，请重新选择。" to "Choose the reference image again."
      "refused"->"服务商拒绝了这个请求，请调整描述。" to "The provider declined this request. Revise the description."
      "limit"->"服务商限制了请求，请检查配额或稍后重试。" to "The provider rate-limited the request. Check your quota or try later."
      "input","unsupported","redirect"->"服务商不支持当前图片请求，请检查接口与模型。" to "Check the provider endpoint and image model."
      "network"->"无法连接图片服务，请检查网络和分组地址，未自动重试。" to "Could not reach the image provider. Check the network and group URL. No retry was sent."
      "timeout"->"等待图片超时，可能仍在生成。请先核对服务商记录，未自动重试。" to "The image request timed out and may still be running. Check provider history. No retry was sent."
      "url"->"图片服务只返回了链接，请选择支持内嵌图片的接口。未自动重试。" to "Only a link was returned. Choose an endpoint that returns inline images. No retry was sent."
      "storage"->"无法保存图片，请检查本机剩余空间，未自动重试。" to "Could not save the image. Check free space. No retry was sent."
      "too_large"->"图片数据超过大小限制，未自动重试。" to "The image exceeded the size limit. No retry was sent."
      "empty","invalid","partial"->"没有取得完整可用的图片。请先核对服务商记录，未自动重试。" to "No complete image set could be saved. Check provider history before retrying."
      else->"请求结果未知，请先核对服务商记录，未自动重试。" to "The result is unknown. No retry was sent. Check provider history before retrying."
    }
    turn.put("text",if(english)words.second else words.first).put("completed",false)
  }
}
