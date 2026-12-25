package app.kivio.agent

import java.io.File
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONArray
import org.json.JSONObject

/** Account IDs are local handles. Nothing returned to the UI contains an
 * OAuth client, subject, host ID, grant, authorization code or token. */
internal class ChatGptAccounts(
  private val store:ChatGptStore,
  private val oauth:ChatGptOAuth,
  private val now:()->Long={System.currentTimeMillis()/1000},
){
  constructor(root:File):this(ChatGptStore(root),ChatGptOAuth())

  class Failure(val code:String,val transientClock:Boolean=false):Exception(code)
  private val current=AtomicReference<ChatGptLogin?>()

  private fun JSONObject.account(id:String):JSONObject{
    val accounts=getJSONArray("accounts")
    for(i in 0 until accounts.length()){
      val row=accounts.getJSONObject(i)
      if(row.opt("id")==id)return row
    }
    throw Failure("login")
  }
  private fun revision()=UUID.randomUUID().toString()
  private fun JSONObject.changed(){put("revision",revision())}

  fun accounts():JSONArray{
    val saved=store.read().getJSONArray("accounts")
    return JSONArray().apply{
      for(i in 0 until saved.length()){
        val row=saved.getJSONObject(i)
        val session=row.optJSONObject("session")
        val name=row.optString("email").ifEmpty{"ChatGPT"}
        val connected=ChatGptOAuth.permitted(session) && session!=null &&
          (session.optLong("expires")>now() || session.has("refresh"))
        put(JSONObject().put("id",row.getString("id")).put("label",name+" · "+(i+1)).put("connected",connected))
      }
    }
  }

  fun cancel(){current.get()?.cancel()}

  /** Only a state-bound callback can introduce a registration. Persist its
   * issued client before exchanging the short-lived code. No grant is usable
   * until the subject, nonce and permission have been verified. */
  fun login(id:String,open:(String)->Unit):String{
    var local=id.ifEmpty{"chatgpt-"+revision()}
    val login=ChatGptLogin(local)
    if(!current.compareAndSet(null,login))throw Failure("busy")
    try{
      val initial=store.read()
      val host=initial.optString("host").ifEmpty{
        store.edit{state->
          state.optString("host").ifEmpty{("urn:uuid:"+revision()).also{state.put("host",it)}}
        }
      }
      var selected=if(id.isEmpty())null else initial.account(id)
      repeat(2){attempt->
        login.check()
        val callback=ChatGptCallback(login,selected,now(),attempt==0)
        val code=try{callback.waitForCode(host,open)}catch(e:Failure){
          // A rejected hint must not trap this registration on subsequent
          // explicit sign-ins. Do not delete or revoke its working grant.
          if(e.code=="declined" && callback.usedHint)store.edit{state->
            val row=state.account(local)
            if(row.opt("revision")==selected?.opt("revision")){
              row.optJSONObject("session")?.remove("hintExpires")
              row.changed()
            }
          }
          throw e
        }
        if(selected==null)selected=login.commit{
          store.edit{state->
            val all=state.getJSONArray("accounts")
            val existing=(0 until all.length()).map{all.getJSONObject(it)}.firstOrNull{it.opt("client")==code.client}
            if(existing!=null){
              if(existing.has("sub") || existing.has("session"))throw Failure("identity")
              local=existing.getString("id")
              existing.changed()
              existing
            }else{
              val row=JSONObject().put("id",local).put("client",code.client)
              row.changed()
              all.put(row)
              row
            }
          }
        }
        val grant=oauth.exchange(login,callback,code)
        if(grant==null){
          if(attempt==0)return@repeat
          throw Failure("login")
        }
        val received=now()
        val session=ChatGptOAuth.grant(grant,null,received)
        val identity=oauth.identity(session.getString("idToken"),code.client,callback.nonce,session.getLong("received"),login)
        session.put("hintExpires",identity.expires)
        val before=checkNotNull(selected)
        if(before.has("sub") && identity.subject!=before.getString("sub"))throw Failure("identity")
        store.session(local){
          login.commit{
            store.edit{state->
              val row=state.account(local)
              if(row.opt("revision")!=before.opt("revision") || row.opt("client")!=code.client)
                throw Failure("cancelled")
              row.put("sub",identity.subject).put("email",identity.email).put("session",session)
              row.remove("pending")
              row.changed()
            }
          }
        }
        if(!ChatGptOAuth.permitted(session))throw Failure("permission")
        return local
      }
      throw Failure("login")
    }catch(e:Failure){throw e}
    catch(_:Exception){throw Failure("network")}
    finally{current.compareAndSet(login,null)}
  }

  private fun clear(id:String)=store.edit{state->
    val row=state.account(id)
    row.remove("session")
    row.remove("pending")
    row.changed()
  }

  /** The renewable session is revoked when possible. Registration and its
   * verified identity remain available for a future explicit sign-in. */
  fun logout(id:String):Boolean{
    current.get()?.takeIf{it.id==id}?.cancel()
    return store.session(id){
      val row=store.read().account(id)
      val session=row.optJSONObject("pending")?:row.optJSONObject("session")
      val token=session?.optString("refresh").orEmpty()
      try{oauth.revoke(row.getString("client"),token)}finally{clear(id)}
    }
  }

  /** Only native requests to the fixed ChatGPT resource may consume this.
   * Re-read under the session lock so concurrent requests share a rotation. */
  fun access(id:String):String=store.session(id){accessLocked(id,true)}
  private fun accessLocked(id:String,recoverPending:Boolean):String{
    val row=store.read().account(id)
    val previous=row.optJSONObject("session")?:throw Failure("login")
    val client=row.getString("client")
    val pending=row.optJSONObject("pending")
    var needsVerification=pending!=null
    val replacement=if(pending!=null)pending else {
      if(!ChatGptOAuth.permitted(previous))throw Failure("permission")
      val time=now()
      val expires=previous.getLong("expires")
      if(expires>time && (expires>time+60 || previous.optLong("earliest")>time || !previous.has("refresh")))
        return previous.getString("access")
      if(!previous.has("refresh")){
        clear(id)
        throw Failure("login")
      }
      if(previous.optLong("earliest")>time)throw Failure("network")
      val reply=oauth.refresh(client,previous.getString("refresh"))
      if(reply==null){
        clear(id)
        throw Failure("login")
      }
      val next=try{ChatGptOAuth.grant(reply,previous,now())}catch(e:Failure){
        // A successful token exchange may already have spent this refresh
        // token. Do not attempt the old grant again on a malformed response.
        clear(id)
        throw e
      }
      // A JWKS outage after rotation must not cause a second exchange of
      // the spent refresh token. Persist the candidate but never use it yet.
      needsVerification=!reply.value.isNull("id_token")
      if(needsVerification)store.edit{state->state.account(id).put("pending",next).changed()}
      next
    }
    if(needsVerification){
      try{
        val recorded=replacement.getLong("received")
        val checkAt=if(pending!=null && now()>recorded)
          minOf(now(),replacement.optLong("expires")-1).coerceAtLeast(recorded)
        else recorded
        val identity=oauth.identity(replacement.getString("idToken"),client,null,checkAt)
        if(identity.subject!=row.getString("sub"))throw Failure("identity")
        replacement.put("hintExpires",identity.expires)
      }catch(e:Failure){
        // Preserve pending rotated refresh tokens on transient device clock drift.
        if(e.code=="identity" && !e.transientClock)clear(id)
        throw e
      }
    }
    store.edit{state->
      val saved=state.account(id)
      saved.put("session",replacement)
      saved.remove("pending")
      saved.changed()
    }
    if(!ChatGptOAuth.permitted(replacement))throw Failure("permission")
    if(replacement.optLong("expires")<=now()){
      // A previously rotated grant may expire while its verification
      // keys are unavailable. Refresh once from the now committed grant,
      // under this same session lock. Never replay the old exchange.
      if(pending!=null && recoverPending && replacement.has("refresh"))return accessLocked(id,false)
      throw Failure("network")
    }
    return replacement.getString("access")
  }
}
