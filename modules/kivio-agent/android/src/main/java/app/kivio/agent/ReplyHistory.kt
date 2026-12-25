package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** Revision boundaries come from the phone's local records, never from model text.
 * Rebuild model context from eligible visible text only. A Rust snapshot can
 * mention removed turns, tool arguments and documents, so it is never spliced. */
internal object ReplyHistory {
  fun record(row:JSONObject)=row.optString("recordId").ifBlank{row.optString("task")}
  fun index(turns:JSONArray,body:JSONObject):Int {
    val key=body.getString("record")
    require(key.isNotBlank() && turns.length()>0)
    require(record(turns.getJSONObject(turns.length()-1))==body.getString("anchor"))
    return (0 until turns.length()).single{record(turns.getJSONObject(it))==key}
  }
  private fun canSeed(row:JSONObject)=
    !row.optBoolean("priorProvider") && !row.optBoolean("privateResult") && !row.optBoolean("device") && !row.optBoolean("receipt") &&
      !row.has("task") && !row.has("action") && !row.has("error") && row.optString("text").isNotBlank()

  fun needsResult(row:JSONObject)=!canSeed(row) || row.optString("file").isNotBlank() ||
    row.has("draft") || (row.optJSONArray("activity")?.length()?:0)>0

  private val presentation=listOf("marked","metrics","servings","chartIndex","chartTable","chartBase","performance","duration","originalPrompt","guidance")
  private fun retain(row:JSONObject,fork:Boolean):JSONObject {
    val seed=canSeed(row)
    if(!fork)return JSONObject(row.toString()).put("contextText",seed)
    // A branch owns new identities, no pending actions, queue, attachment, tool
    // handles or authority to operate the original device.
    val fresh=JSONObject().put("recordId",UUID.randomUUID().toString())
      .put("prompt",row.optString("prompt"))
      .put("text",row.optString("text").ifBlank{row.optString("error")})
      .put("contextText",seed)
    if(!seed)fresh.put("privateResult",true)
    for(key in presentation)if(row.has(key))fresh.put(key,row.get(key))
    return fresh
  }

  fun switchModel(turns:JSONArray,sameGroup:Boolean,english:Boolean=false):JSONArray {
    val copy=JSONArray(turns.toString())
    for(i in 0 until copy.length()){
      val row=copy.getJSONObject(i)
      ArtPlan.expire(row,english)
      // Keep the visible text, but never forward old tool results, files,
      // or a previous provider's transcript into a fresh model session.
      if(!sameGroup || needsResult(row))row.put("priorProvider",true)
      row.put("contextText",!row.optBoolean("priorProvider"))
    }
    return copy
  }

  fun prefix(turns:JSONArray,count:Int,fork:Boolean):JSONArray {
    require(count in 0..turns.length())
    val rows=JSONArray()
    for(i in 0 until count)rows.put(retain(turns.getJSONObject(i),fork))
    return rows
  }
  fun without(turns:JSONArray,index:Int):JSONArray {
    require(index in 0 until turns.length())
    val rows=JSONArray()
    for(i in 0 until turns.length())if(i!=index)rows.put(retain(turns.getJSONObject(i),false))
    return rows
  }

  /** The original prompt remains visible. For an observed result we can rephrase
   * that evidence after confirmation, never replay its external operation. */
  fun request(row:JSONObject,includeResult:Boolean):String {
    val prompt=row.optString("prompt").trim()
    if(!needsResult(row))return prompt.also{require(it.length in 1..8000)}
    require(includeResult)
    val text=row.optString("text").trim()
    require(text.isNotEmpty())
    val excerpt=text.take(12000).dropLastWhile{it.isHighSurrogate()}
    return "重新组织已有结果，回答原问题。只使用以下内容，不重复执行任何操作，不声称刚刚执行过任务。\n"+
      JSONObject().put("question",prompt.take(8000).dropLastWhile{it.isHighSurrogate()})
        .put("previousResult",excerpt).toString()
  }
}
