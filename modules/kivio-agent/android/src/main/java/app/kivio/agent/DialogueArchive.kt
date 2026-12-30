package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

/** Immutable, already filtered exchanges from one chat. Newest first in
 * storage, chronological on the wire. No tool calls, attachments or grants. */
internal class DialogueArchive(private val entries:List<Entry>){
  data class Entry(val prompt:String,val text:String,val searchable:Boolean=true,val unverified:String?=null){
    fun json()=JSONObject().put("prompt",prompt).put("text",text).put("unverified",unverified)
    fun excerpt(room:Int):JSONObject{
      val q=RecentDialogue.excerpt(prompt,maxOf(room/3,room-text.length))
      return JSONObject().put("prompt",q).put("text",RecentDialogue.excerpt(text,room-q.length))
    }
  }

  companion object {
    const val MAX_BYTES=4*1024*1024
    const val DEFAULT_WINDOW=200_000 // Same fallback as the SDK's BudgetContextPolicy.
    fun readPages(fetch:(Int,Int)->ByteArray):String {
      val out=java.io.ByteArrayOutputStream()
      val count=256*1024
      do {
        val page=fetch(out.size(),count)
        out.write(page)
      }while(page.size==count)
      return out.toString("UTF-8")
    }
    // Model metadata only. A completion/output limit is not a context window.
    fun declared(item:JSONObject)=sequenceOf("contextWindowTokens","context_window_tokens",
      "context_window","context_length","contextWindow","max_context_length")
      .mapNotNull{item.opt(it)?.toString()?.toIntOrNull()}.firstOrNull{it>0}
    fun tokens(provider:JSONObject?)=provider?.let(::declared)?:DEFAULT_WINDOW
    // Allow for the system prompt, tool definitions and response. This
    // projection travels in one JSON field; the SDK budgets role history
    // separately using its own estimator and model overflow handling.
    fun budget(window:Int):Int{
      val size=window.takeIf{it>0}?:DEFAULT_WINDOW
      val proportion=maxOf(1L,size*15L/100)
      val reserve=maxOf(proportion,16384L).takeIf{it<size-proportion}?:proportion
      val output=(size/2L).coerceIn(1L,4096L)
      val available=size-maxOf(reserve,output)
      return (available*3L).coerceIn(1024L,MAX_BYTES.toLong()).toInt()
    }
    const val SEARCH_RULE="""
明确要求定位本次对话中的原话时，可单独调用 {"tool":"search_context","value":"用户给出的原文关键词"}，可选 target 为 user 或 assistant。工具只查本次对话，直接返回原文片段。"""
  }

  // Match the SDK text estimate (4 ASCII characters or 1 non-ASCII
  // character per token). Never confuse a byte ceiling with model usage.
  fun forModel(tokens:Int,query:String)=window(budget(tokens),query,model=true)

  private fun estimate(data:String):Long {
    var ascii=0L
    var other=0L
    for(c in data)if(c.code<128)ascii++ else if(!c.isLowSurrogate())other++
    return (ascii+3)/4+other+8
  }

  fun window(bytes:Int,query:String="",model:Boolean=false):JSONArray{
    // Charge each row against both independent ceilings, including when
    // an older row overflows. A transport-only retry has no model estimate.
    val limit=bytes.coerceIn(1024,MAX_BYTES)
    val wireLimit=if(model)MAX_BYTES else limit
    var wireLeft=wireLimit-2
    var tokensLeft=if(model)limit/3L else Long.MAX_VALUE
    fun room()=if(model)minOf(wireLeft,(tokensLeft*3).toInt()) else wireLeft
    fun charge(row:JSONObject,share:Int=MAX_BYTES,refund:Boolean=false):Boolean{
      val data=row.toString()
      val wire=MemoryShelf.bytes(data)+1
      val tokens=if(model)estimate(data) else 0L
      if(!refund && (wire>minOf(wireLeft,share) || tokens>minOf(tokensLeft,share/3L)))return false
      wireLeft+=if(refund)wire else -wire
      tokensLeft+=if(refund)tokens else -tokens
      return true
    }
    val rows=ArrayList<JSONObject>()
    for(entry in entries){
      val row=entry.json()
      if(!charge(row))break
      rows.add(row)
    }
    if(rows.size==entries.size)return JSONArray(rows.asReversed())
    while(rows.size>1 && room()<limit/6)charge(rows.removeAt(rows.lastIndex),refund=true)
    val start=rows.size
    val old=entries.subList(start,entries.size)
    val selected=linkedSetOf<Int>()
    // Old excerpts are selected locally. Never summarize the current
    // request or manufacture an assistant answer, permission or tool fact.
    selected.add(0)
    if(query.isNotBlank() && old.size>1){
      val ranked=MemoryShelf.directory(query,old.mapIndexed{i,e->
        MemoryShelf.Entry(i.toString(),e.prompt,e.text,(old.size-i).toLong())
      })
      ranked.take(3).forEach{selected.add(it.id.toInt())}
    }
    selected.add(old.lastIndex)
    val excerpts=mutableMapOf<Int,JSONObject>()
    fun append(index:Int,budget:Int){
      var n=minOf(budget,old[index].prompt.length+old[index].text.length)
      while(n>=1 && budget>48){
        val row=old[index].excerpt(n)
        if(charge(row,budget)){
          excerpts[index]=row
          break
        }
        n=n*3/4
      }
    }
    for((pos,index) in selected.withIndex()){
      val left=room()
      append(index,if(pos==0 && rows.isEmpty())left*2/3 else left/(selected.size-pos))
    }
    for(i in old.indices){
      if(room()<96)break
      if(i !in selected)append(i,minOf(room(),1024))
    }
    excerpts.toSortedMap().values.forEach{rows.add(it)}
    return JSONArray(rows.asReversed())
  }

  /** A direct read-only receipt. Only the user's own literal can open
   * this view. Never use a summary, a generated keyword or a prior grant. */
  fun search(request:String,keyword:String,role:String,english:Boolean):String?{
    if(keyword.length !in 2..128 || keyword.none(Char::isLetterOrDigit) ||
       keyword!=keyword.trim() || !request.contains(keyword,true) ||
       role !in setOf("","user","assistant"))return null
    val limit=5
    val messages=ArrayList<List<String>>()
    // Scan newest first, including the answer after a long question.
    turns@for((i,entry) in entries.withIndex()){
      val answer=if(entry.searchable)entry.text else entry.unverified?:continue
      for((speaker,original) in listOf("assistant" to answer,"user" to entry.prompt)){
        if(role.isNotEmpty() && role!=speaker)continue
        val hits=ArrayList<String>()
        var end=original.length
        while(end>=keyword.length && messages.size+hits.size<limit){
          val at=original.lastIndexOf(keyword,end-keyword.length,ignoreCase=true)
          if(at<0)break
          var from=maxOf(0,at-180)
          var to=minOf(end,at+keyword.length+240)
          if(from>0 && original[from].isLowSurrogate())from--
          if(to<original.length && original[to].isLowSurrogate())to++
          val label=if(speaker=="user")if(english)"You" else "你" else "Kivio"
          val order=if(english)"Turn ${entries.size-i}" else "第 ${entries.size-i} 轮"
          val qualifier=if(entry.searchable || speaker=="user")"" else if(english)" (unverified quote)" else "（上轮原话，未核实）"
          hits.add(order+" · "+label+qualifier+"\n"+(if(from>0)"…" else "")+original.substring(from,to)+
            (if(to<original.length)"…" else ""))
          end=from
        }
        if(hits.isNotEmpty())messages.add(hits)
        if(messages.size==limit)break@turns
      }
    }
    if(messages.isEmpty())return null
    // Reserve one excerpt per matching message before spending spare
    // slots on additional hits. Restore the original order for reading.
    var spare=limit-messages.size
    return messages.flatMap{hits->
      val count=minOf(hits.size,spare+1)
      spare-=count-1
      hits.take(count)
    }.asReversed().joinToString("\n\n")
  }
}
