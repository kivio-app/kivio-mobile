package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

/** On-device chats run as Kivio only. A nonempty bot column belongs to
 * historical local data. Paired computers own their Bots separately. */
internal object PhoneIdentity {
  const val KIVIO=""

  fun enabled(bot:String)=bot==KIVIO
  fun canRun(bot:String,owner:String,provider:String)=enabled(bot) && owner==provider

  // Keep the old bridge callable by older clients, but accept navigation
  // to Kivio only. Do not parse, update or erase any saved local roles.
  fun requireNavigation(operation:String,data:JSONObject) {
    require((operation=="open" || operation=="new") &&
      (data.length()==0 || data.length()==1 && data.opt("id")==KIVIO)){
      "Local Bots are disabled. Use Bots on a paired computer."
    }
  }

  fun preferences(all:Map<String,*>)=JSONObject(all.filterKeys{
    it!="local-agents" && it!="wakeBot" && it!="depth"
  })

  // Render a legacy transcript without executable shortcuts. Never modify
  // the stored reply, its image data or any old approval ticket.
  fun history(turns:JSONArray)=JSONArray().apply{
    for(i in 0 until turns.length()){
      val row=turns.getJSONObject(i)
      if(row.has("action") || row.has("retryTask") || row.optJSONObject("art")?.has("ticket")==true){
        val copy=JSONObject(row.toString())
        copy.remove("action")
        copy.remove("retryTask")
        copy.optJSONObject("art")?.remove("ticket")
        put(copy)
      }else put(row)
    }
  }
}
