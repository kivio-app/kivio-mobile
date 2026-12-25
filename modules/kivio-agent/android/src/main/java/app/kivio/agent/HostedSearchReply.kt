package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CancellationException

/** One public lookup, one hosted summary. As in Artemis' validator, a
 * dispatched step and a verified result are separate facts. Only the
 * current turn's native tool receipts can establish an observation read.
 * This boundary never sees a screen, a private attachment or chat history.
 */
internal class HostedSearchReply @JvmOverloads constructor(private val page:PublicPage,private val english:Boolean,
    private val goal:String=page.term) {
  private fun t(zh:String,en:String)=if(english)en else zh

  private fun stopped()=JSONObject().put("completed",false)
    .put("error",t("检索已停止，未保存本轮汇总。","Search stopped. The summary was not saved."))

  // Direct replies bypass the native snapshot. Never adopt the model's
  // ungrounded prose, draft or action as part of a local read receipt.
  private fun partial(text:String,calls:JSONArray=JSONArray())=JSONObject()
    .put("direct",true).put("completed",false).put("calls",calls).put("text",text)

  private fun material(page:PublicPage=this.page)=page.render(7000,english)

  // Public replies have a separate source list. Keep one traceable reference
  // in the answer without repeating every search result beneath it.
  private fun withSources(text:String,injected:Boolean):String {
    val cited=Regex("""https://[^\s<>"|。；，、！：）】」』]+""").findAll(text)
      .map{it.value.trimEnd('.',',',';',':','!',')',']')}.toSet()
    val sources=page.hits.filter{page.source!="网页" || it.body.isNotBlank() ||
        !page.hasReadableContent && it.snippet.isNotBlank()}
      .map{it.url}.distinct().filter{it.startsWith("https://") && it.length<=2000}
    // Markdown links can directly precede a Chinese word, without a space.
    if(injected && sources.any{it in cited || "]($it)" in text})return text
    val links=if(injected)sources.take(1) else sources.filterNot{it in cited}
    return if(links.isEmpty())text else text+"\n\n"+t("来源","Sources")+"\n"+links.joinToString("\n")
  }

  fun resolve(current:()->Boolean,summarize:()->JSONObject):JSONObject =
    resolve(current,false,summarize)

  // Rebuild the request-local material from this public page alone. A
  // model without function calling receives the same observations on
  // its first answer step. It never has to request a read of its own.
  fun resolvePublic(input:JSONObject,current:()->Boolean,send:(JSONObject)->JSONObject):JSONObject {
    return resolve(current,true){
      require(input.has("provider") && !input.has("dialogue") && !input.optBoolean("chat_only") &&
        (input.optJSONArray("recalled")?.length()?:0)==0)
      val publicPage=page.forAnswer()
      val evidence=if(publicPage.selectedByModel && publicPage.hasReadableContent)
        hostedEvidence{publicPage.render(it,english)} else material(publicPage)
      require(evidence.isNotBlank() && evidence.toByteArray().size<=32768)
      val context=JSONObject().put("status","").put("native_planned",true)
        .put("observations",true).put("document",evidence)
      val request=JSONObject(input.toString()).put("context",context).put("public_evidence",true)
        .put("text_only",true).put("chat_only",false)
      // This request deliberately replaces the incoming context. Retain
      // the evidence policy without copying any previous observation text.
      if(publicPage.source=="网页" && publicPage.hasReadableContent)
        request.put("instructions",input.optString("instructions")+"\n"+t(
          "已读正文按需选段。省略号和段落末尾不能说明原网页被截断或已通读全文。只回答用户所问，只有缺少必要事实时才简述缺口。",
          "Page text consists of selected passages. Gaps and passage endings do not show that the page was truncated or read in full. Answer only what was asked and mention gaps only when a requested fact is missing."))
      send(request).also{ChatMode.validate(it)}
    }
  }

  private fun resolve(current:()->Boolean,injected:Boolean,summarize:()->JSONObject):JSONObject {
    fun active()=!Thread.currentThread().isInterrupted && current()
    if(!active())return stopped()
    // No summary call or snapshot for an unmet source constraint. A title,
    // unrelated article or unselected paragraph cannot stand in for it.
    page.sourceGap(english)?.let{return partial(it)}
    val catalog=if(page.hits.any{it.currentVersion!=null || it.listedVersion!=null})CatalogEvidence.from(page) else null
    if(page.publicationSet || catalog!=null && (catalog.channel==CatalogEvidence.Channel.MACOS ||
        ReleaseEvidence.needsVersion(goal) && !ReleaseEvidence.wantsChanges(goal))){
      // Selection and source verification already ran in the child. The
      // local comparison is never inserted into a hosted chat snapshot.
      val result=TaskSources.collect(GoalEvidence().apply{add(page)},versionOnly=!ReleaseEvidence.wantsChanges(goal))
      return JSONObject().put("direct",true).put("calls",JSONArray()).put("completed",result.verified)
        .put("text",result.report("",english))
    }
    if(injected && !page.hasReadableContent && page.hits.none{it.snippet.isNotBlank()})
      return partial(t("这次没查到能确认答案的公开资料。","I couldn't find a public source that confirms the answer."))
    if(!page.hasReadableContent && page.hits.none{it.snippet.isNotBlank()})
      return partial(t("未读到可核实答案的内容。","I couldn't verify an answer from these results.")+"\n\n"+material())

    val reply=try{summarize()}
      catch(_:InterruptedException){Thread.currentThread().interrupt();return stopped()}
      catch(_:CancellationException){return stopped()}
      catch(_:SecurityException){return stopped()}
      catch(_:Exception){null}
    if(!active())return stopped()
    if(reply!=null && (reply.optString("errorKind") in setOf("cancelled","stopped","revoked","auth") ||
        reply.optInt("status") in setOf(401,403)))return stopped()
    val calls=JSONArray()
    val read=if(injected)reply?.opt("publicEvidenceRead")==true && reply.optJSONArray("calls")?.length()==0
      else reply?.optJSONArray("calls")?.let{rows->
      (0 until rows.length()).any{rows.opt(it)=="read_observations"}
    }==true
    if(read && !injected)calls.put("read_observations")
    val summary=(reply?.opt("text") as? String)?.trim()
    val snapshot=reply?.opt("snapshot") as? String
    if(reply==null || reply.has("error") || summary.isNullOrEmpty() || !read || snapshot.isNullOrBlank()){
      if(injected && page.source=="网页" && page.hits.any{it.snippet.isNotBlank() || it.body.isNotBlank()}){
        val summary=TaskSources.collect(GoalEvidence().apply{add(page)}).report("",english)
        if(summary.isNotBlank() && (page.hasReadableContent || page.hits.any{
            it.snippet.isNotBlank() && summary.contains(it.snippet.take(16))
          }))return partial(summary,calls)
      }
      val note=if(reply!=null && !reply.has("error") && !read)
        t("模型未读取检索结果。以下是本次取回的公开资料。","The model skipped the results. Here is the retrieved material.")
      else t("汇总未完成。以下是本次取回的公开资料。","The summary failed. Here is the retrieved material.")
      return partial(note+"\n\n"+material(if(injected)page.forAnswer() else page),calls)
    }
    val text=withSources(summary,injected)
    if(!page.verified){
      if(injected){
        val prose=if(!page.hasReadableContent && page.hits.any{it.snippet.isNotBlank()})
          GoalEvidence.snippetAnswer(summary,english) else summary
        return partial(if(prose==summary)text else withSources(prose,true),calls).put("completed",page.answerSupported)
      }
      val scope=if(page.source=="网页" && !page.hasReadableContent && page.hits.any{it.snippet.isNotBlank()})
        t("依据搜索摘要 · ","Search snippets only · ")+PublicLookup.Failure.message(page.reason,english)
        else t("核实范围 · ","Scope · ")+PublicLookup.Failure.message(page.reason,english)
      return partial(scope+"\n\n"+text,calls)
    }
    return JSONObject().put("text",text).put("calls",calls).put("snapshot",snapshot)
      .put("performance",reply.optJSONObject("performance"))
  }
}
