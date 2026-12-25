package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** Bridge operations expose model choices and local account handles only.
 * Never block the host or the UI thread while waiting for the browser. */
internal class ChatGptConnections(
  private val accounts:ChatGptAccounts,
  private val inference:ChatGptInference,
  private val welcome:()->Boolean,
  private val catalog:ChatGptCatalog=ChatGptCatalog(),
  private val clock:()->Long=System::nanoTime
){
  private class Attempt(val op:String){@Volatile var stopped=false}
  private data class Choices(val id:String,val at:Long,val models:List<ChatGptCatalog.Model>)
  private var choices:Choices?=null
  private val current=AtomicReference<Attempt?>()
  private val directory=Directory()
  internal class Directory {
    private var generation=0L
    private var cached:JSONArray?=null
    fun rows(load:()->JSONArray):JSONArray{
      while(true){
        val stamp=synchronized(this){cached?.let{return it};generation}
        val fresh=load()
        synchronized(this){
          if(stamp==generation)return cached?:fresh.also{cached=it}
        }
      }
    }
    @Synchronized fun invalidate(){generation++;cached=null}
  }
  private fun rows()=directory.rows(accounts::accounts)
  fun invalidate()=directory.invalidate()
  private fun account(id:String):JSONObject?{
    val items=rows()
    return (0 until items.length()).map{items.getJSONObject(it)}.find{it.opt("id")==id}
  }
  fun view(id:String):JSONObject{
    val result=JSONObject().put("accounts",runCatching{rows()}.getOrElse{JSONArray()})
    if(id.isNotBlank())result.put("active",id).put("limited",inference.limited(id))
    return result
  }
  fun cancel(){
    val attempt=current.get()?:return
    if(attempt.op=="login"){
      attempt.stopped=true
      accounts.cancel()
    }
  }

  fun perform(op:String,raw:String,open:(String)->Unit,idle:()->Boolean,
              select:(String,String,ChatGptCatalog.Model)->Boolean,prune:(String,Set<String>)->Boolean):String{
    var authorized:String?=null
    fun status(value:String)=JSONObject().put("status",value).put("id",authorized).toString()
    if(op=="usage"){
      return try{open(ChatGptCatalog.USAGE);status("ok")}catch(_:Exception){status("browser")}
    }
    if(op !in setOf("login","models","select","logout") || raw.length>1024)return status("error")
    val body=runCatching{JSONObject(raw)}.getOrNull()?:return status("error")
    var id=body.opt("id") as? String?:return status("error")
    if(id.isEmpty() && op!="login" || body.keys().asSequence().any{it!="id" && !(op=="select" && it=="model")})
      return status("stale")
    val attempt=Attempt(op)
    if(!current.compareAndSet(null,attempt))return status("busy")
    try{
      if(!idle())return status("busy")
      invalidate()
      val previous=if(id.isEmpty())null else account(id)?:return status("stale")
      if(op=="logout"){
        if(!prune(id,emptySet()))return status("busy")
        choices=null
        inference.clear(id)
        return status(if(accounts.logout(id))"ok" else "unconfirmed")
      }
      if(op=="select"){
        val menu=choices?.takeIf{it.id==id && clock()-it.at in 0..TimeUnit.MINUTES.toNanos(10)}
          ?:return status("stale")
        val model=menu.models.singleOrNull{it.slug==body.opt("model")}?:return status("stale")
        if(previous?.optBoolean("connected")!=true)return status("auth")
        return status(if(select(id,previous.getString("label"),model))"ok" else "busy")
      }
      choices=null
      if(op=="login"){
        if(attempt.stopped)return status("cancelled")
        id=accounts.login(id){url->
          if(attempt.stopped)throw ChatGptAccounts.Failure("cancelled")
          open(url)
        }
        authorized=id
        inference.clear(id)
      }
      if(attempt.stopped)return status("cancelled")
      val models=catalog.fetch(accounts.access(id))
      if(attempt.stopped)return status("cancelled")
      if(!prune(id,models.map{it.slug}.toSet()))return status("busy")
      choices=Choices(id,clock(),models)
      return JSONObject().put("status","ok").put("id",id).put("models",ChatGptCatalog.publicList(models))
        .put("welcome",welcome()).toString()
    }catch(e:ChatGptAccounts.Failure){
      return status(when(e.code){
        "declined","cancelled"->"cancelled"
        "timeout","network","busy","permission","browser","region"->e.code
        "identity","login","callback"->"auth"
        else->"error"
      })
    }catch(e:ChatGptCatalog.Failure){return status(e.kind)}
    catch(_:InterruptedIOException){return status("timeout")}
    catch(_:IOException){return status("network")}
    catch(_:Exception){return status("error")}
    finally{
      invalidate()
      current.compareAndSet(attempt,null)
    }
  }
}
