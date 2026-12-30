package app.kivio.agent

import android.system.Os
import android.system.OsConstants
import org.json.JSONObject
import org.json.JSONArray
import java.util.UUID
import java.io.File
import java.io.FileOutputStream
import java.net.URI

/** Credentials have no JS getter and are never stored in the chat database. */
internal class ProviderSettings(private val dir: File) {
  private val file = File(dir, "provider.json")
  private val temp = File(dir, "provider.tmp")

  private fun vault(): JSONObject {
    val stored = if (file.exists()) JSONObject(file.readText()) else JSONObject()
    if (stored.has("profiles")) return stored
    val profiles = JSONObject()
    if (stored.has("id")) profiles.put(stored.getString("id"),stored)
    return JSONObject().put("active",stored.optString("id", OFFLINE)).put("profiles",profiles)
  }

  fun read(): JSONObject {
    val data = vault()
    return activeProvider(chatProfile(data,data.getString("active")) ?: offlineProfile())
  }

  fun decision(id:String):JSONObject? {
    if(id.isEmpty())return read()
    if(id==OFFLINE)return offlineProfile()
    return chatProfile(vault(),id)?.let(::activeProvider)
  }

  fun selector(id:String)=decision(id)

  /** An unset planner inherits the enabled light role, then chat. Never
   * apply a remote fallback to an on-device conversation. */
  fun planner(decisionId:String,lightId:String,localAvailable:()->Boolean):JSONObject {
    val chat=read()
    if(chat.getString("id")==OFFLINE)return chat
    if(decisionId.isNotEmpty() && (decisionId!=OFFLINE || localAvailable()))
      selector(decisionId)?.let{return it}
    if(lightId.isNotEmpty() && lightId!="off" && lightId!=chat.optString("id"))
      light(lightId)?.let{return briefProvider(it)}
    return chat
  }

  /** Empty follows chat. A missing explicit binding must never spend on a different service. */
  fun light(id:String):JSONObject? {
    if(id=="off" || id==OFFLINE)return null
    val profile=selector(id) ?: return null
    val model=profile.optString("model")
    if(profile.optString("id")==OFFLINE || profile.optString("key").isBlank() && !profile.has(ChatGptCatalog.ACCOUNT))return null
    return profile.takeIf { ModelUse.canChat(model) }
  }

  fun speechSources()=registry(vault())

  // Image billing is an independent opt-in. Never fall back to chat or
  // another service when a binding disappears or its key changes.
  fun image(id:String):JSONObject?=if(id.isBlank())null else
    vault().getJSONObject("profiles").optJSONObject(id)?.takeIf{it.optString("id")==id && ArtPlan.eligible(it)}

  fun imageModels()=ArtPlan.catalog(vault().getJSONObject("profiles"))

  /** Public catalog. Only the native request layer ever sees credentials. */
  fun services()=publicRegistry(speechSources())

  fun profiles(): JSONArray {
    val items = vault().getJSONObject("profiles")
    val list = JSONArray().put(offlineProfile())
    for (id in items.keys()) {
      val p = items.getJSONObject(id)
      if(!ModelUse.canChat(p.getString("model")))continue
      list.put(JSONObject().put("id",id).put("model",p.getString("model")).put("endpoint",p.getString("endpoint"))
        .put("name",p.optString("name")).put("service",p.optString("service",id))
        .put(ChatGptCatalog.ACCOUNT,p.opt(ChatGptCatalog.ACCOUNT)))
    }
    return list
  }

  fun effort(id:String,choice:String) {
    val data=vault()
    require(id!=OFFLINE && data.getString("active")==id)
    val provider=data.getJSONObject("profiles").getJSONObject(id)
    require(choice.isEmpty() || choice in Efforts.resolve(provider).values)
    provider.put("effort",choice.ifBlank {null})
    write(data)
  }

  fun select(id: String) {
    val data = vault()
    check(id == OFFLINE || chatProfile(data,id)!=null)
    write(data.put("active",id))
  }

  fun group(id:String) = registeredGroup(vault(),id).filterNot{it.has(ChatGptCatalog.ACCOUNT)}

  fun addChatGpt(account:String,label:String,model:ChatGptCatalog.Model):String {
    val data=vault()
    val next=ChatGptCatalog.profile(account,label,model)
    val id=next.getString("id")
    val profiles=data.getJSONObject("profiles")
    profiles.optJSONObject(id)?.let{old->
      require(ChatGptCatalog.valid(next,old))
      old.optString("effort").takeIf{it in Efforts.resolve(next).values}?.let{next.put("effort",it)}
    }
    profiles.put(id,next)
    write(data.put("active",id))
    return id
  }

  fun pruneChatGpt(account:String,keep:Set<String>):Set<String>{
    val data=vault()
    val removed=removeUnavailableChatGpt(data,account,keep)
    if(removed.isNotEmpty())write(data)
    return removed
  }

  fun change(editing:String?, config: ServiceConfig?):ServiceChange {
    val data=vault()
    val profiles=data.getJSONObject("profiles")
    val previous=editing?.let { registeredGroup(data,it) }.orEmpty()
    require(previous.none{it.has(ChatGptCatalog.ACCOUNT)})
    val service=updateModels(data,editing,config)
    val change=changedProfiles(service,previous,profiles)
    write(data)
    return change
  }

  private fun write(value: JSONObject?) {
    if (value == null) {
      if (file.exists()) check(file.delete())
    } else {
      try {
        if (temp.exists()) check(temp.delete())
        check(temp.createNewFile())
        Os.chmod(temp.path, 384) // 0600
        FileOutputStream(temp).use {
          it.write(value.toString().toByteArray())
          it.fd.sync()
        }
        Os.rename(temp.path, file.path)
      } finally {
        if (temp.exists()) temp.delete()
      }
    }
    val fd = Os.open(dir.path, OsConstants.O_RDONLY, 0)
    try { Os.fsync(fd) } finally { Os.close(fd) }
  }
}

internal const val completionPath = "/chat/completions"

internal fun removeUnavailableChatGpt(data:JSONObject,account:String,keep:Set<String>):Set<String>{
  val profiles=data.getJSONObject("profiles")
  val stale=profiles.keys().asSequence().filter{id->
    val p=profiles.getJSONObject(id)
    p.opt(ChatGptCatalog.ACCOUNT)==account && p.optString("model") !in keep
  }.toSet()
  for(id in stale)profiles.remove(id)
  if(data.optString("active") in stale)data.put("active",OFFLINE)
  return stale
}

internal fun completionEndpoint(raw: String): String? {
  val url = runCatching { URI(raw.trim().trimEnd('/')) }.getOrNull() ?: return null
  if (url.scheme != "https" || url.host == null || url.userInfo != null ||
    url.rawQuery != null || url.rawFragment != null || url.port > 65535 || url.port == 0) return null
  // Store the service root in the same form regardless of which official
  // API URL the user pasted. The request layer chooses the actual method.
  if (url.host.equals("api.openai.com",true) && url.port in setOf(-1,443) &&
      url.rawPath in setOf("/v1","/v1/responses","/v1/decisions","/v1"+completionPath))
    return "https://api.openai.com/v1"+completionPath
  val base = url.toASCIIString()
  return if (base.endsWith(completionPath)) base else base + completionPath
}


internal data class ServiceConfig(val name:String, val url:String, val key:String, val models:List<String>, val catalog:ModelCatalog?=null, val activate:Boolean=true)
internal data class ServiceChange(val id:String,val removed:Set<String>,val replacement:Map<String,String>)

/** Keep explicit role choices across a key rotation within a group. Do not
 * transfer approvals, memory, a chat snapshot or choices to a new endpoint. */
internal fun changedProfiles(service:String,old:List<JSONObject>,profiles:JSONObject):ServiceChange {
  val removed=old.filter { it.optString("model").isNotBlank() && !profiles.has(it.getString("id")) }
  val byModel=serviceGroup(profiles,service).associateBy { it.getString("model") }
  val replacement=removed.mapNotNull { p ->
    byModel[p.getString("model")]?.takeIf { it.getString("endpoint")==p.getString("endpoint") }
      ?.let { p.getString("id") to it.getString("id") }
  }.toMap()
  return ServiceChange(service,removed.map{it.getString("id")}.toSet(),replacement)
}

private fun chatProfile(data:JSONObject,id:String):JSONObject? =
  data.getJSONObject("profiles").optJSONObject(id)?.takeIf{ModelUse.canChat(it.optString("model"))}

/** Keep existing profile IDs for chat history, approvals and downgrades. A
 * provider with no models lives in services until its first model is added.
 * It can be used directly by the speech recognizer before a chat is set up. */
internal fun registry(data:JSONObject):List<SpeechSource> {
  val profiles=data.getJSONObject("profiles")
  val combined=JSONObject()
  for(id in profiles.keys()){
    val profile=profiles.getJSONObject(id)
    if(!profile.has(ChatGptCatalog.ACCOUNT))combined.put(id,profile)
  }
  data.optJSONObject("services")?.let {services->
    for(id in services.keys())if(!combined.has(id))combined.put(id,services.getJSONObject(id))
  }
  return SpeechSource.list(combined)
}

internal fun publicRegistry(groups:List<SpeechSource>):JSONArray {
  val list=JSONArray()
  for(g in groups)list.put(JSONObject().put("id",g.id).put("name",g.name)
    .put("endpoint",g.base).put("models",JSONArray(g.models)))
  return list
}

internal fun serviceGroup(profiles:JSONObject,id:String):List<JSONObject> {
  val service=profiles.optJSONObject(id)?.optString("service",id) ?: id
  return profiles.keys().asSequence().map { profiles.getJSONObject(it) }
    .filter { it.optString("service",it.getString("id"))==service }
    .sortedByDescending {it.getString("id")==id}.toList()
}

internal fun registeredGroup(data:JSONObject,id:String):List<JSONObject> {
  val group=serviceGroup(data.getJSONObject("profiles"),id)
  if(group.isEmpty())return listOfNotNull(data.optJSONObject("services")?.optJSONObject(id))
  return group.sortedByDescending{it.optString("id")==data.optString("active")}
}

/** Reuse a chat's provider id only when its URL, model and credential all remain the same. */
internal fun updateModels(data:JSONObject, editing:String?, config:ServiceConfig?):String {
  val profiles=data.getJSONObject("profiles")
  val old=editing?.let { registeredGroup(data,it) }.orEmpty()
  require(editing==null || old.isNotEmpty())
  val group=old.firstOrNull()?.optString("service",editing) ?: UUID.randomUUID().toString()
  val before=data.optString("active",OFFLINE)
  val replacing=old.firstOrNull{it.getString("id")==before}
  val drafts=data.optJSONObject("services")
  drafts?.remove(group)
  if(config!=null)require(config.models.distinct().size==config.models.size && config.models.all(::modelIdValid))
  old.forEach {profiles.remove(it.getString("id"))}
  if(config==null) {
    if(!profiles.has(data.getString("active"))) data.put("active",OFFLINE)
    return group
  }
  if(config.models.isEmpty()){
    val services=drafts ?: JSONObject().also{data.put("services",it)}
    services.put(group,JSONObject().put("id",group).put("service",group).put("name",config.name)
      .put("endpoint",config.url).put("key",config.key).put("model",""))
  }
  var preferred:String?=null
  for(model in config.models) {
    val existing=old.find {it.getString("endpoint")==config.url && it.getString("key")==config.key && it.getString("model")==model}
    val id=existing?.getString("id") ?: UUID.randomUUID().toString()
    val profile=JSONObject().put("id",id).put("service",group).put("name",config.name)
      .put("endpoint",config.url).put("model",model).put("key",config.key)
    val metadata=if(config.catalog!=null && model in config.catalog.ids)
      config.catalog.efforts[model]?.encode() else existing?.optJSONObject("efforts")
    profile.put("efforts",metadata)
    val window=config.catalog?.windows?.get(model) ?: existing?.let(DialogueArchive::declared)
    if(window!=null)profile.put("contextWindowTokens",window)
    existing?.optString("effort")?.takeIf { it in Efforts.resolve(profile).values }?.let {profile.put("effort",it)}
    profiles.put(id,profile)
    if(preferred==null && ModelUse.canChat(model))preferred=id
  }
  val active=when {
    config.activate && preferred!=null -> preferred
    chatProfile(data,before)!=null -> before
    replacing!=null -> profiles.keys().asSequence().firstOrNull { id ->
      val p=profiles.getJSONObject(id)
      p.optString("service")==group && p.optString("model")==replacing.optString("model") &&
        p.optString("endpoint")==replacing.optString("endpoint") && ModelUse.canChat(p.optString("model"))
    } ?: OFFLINE
    before==OFFLINE && old.none{ModelUse.canChat(it.optString("model"))} &&
      profiles.keys().asSequence().none { profiles.getJSONObject(it).optString("service")!=group && chatProfile(data,it)!=null } -> preferred ?: OFFLINE
    else -> OFFLINE
  }
  data.put("active",active)
  return group
}
