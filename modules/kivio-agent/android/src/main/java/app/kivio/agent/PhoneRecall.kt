package app.kivio.agent

import android.content.Context
import android.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey
import org.json.JSONArray
import org.json.JSONObject

/** Owned by PhoneHost. Every mutation is synchronized with model, Bot and project changes. */
internal class PhoneRecall(context:Context){
  private val store=context.getSharedPreferences("kivio-local-recall",Context.MODE_PRIVATE)
  // A preview is never valid across process recreation or a newer revision.
  @Volatile private var generation=System.currentTimeMillis()
  val enabled get()=store.getBoolean("enabled",true)
  // Keep consent separate from the content revision. A new note does
  // not revoke an unrelated observation, but a pause followed by resume does.
  @Volatile var learningEpoch=0L
    private set
  fun canLearn(epoch:Long)=enabled && epoch==learningEpoch
  data class Window(val scope:String,val generation:Long,val book:Recall.Book)
  private val dataKey:SecretKey by lazy{
    val ks=KeyStore.getInstance("AndroidKeyStore").apply{load(null)}
    val name="kivio-local-memory-1"
    ks.getKey(name,null) as? SecretKey ?:
      KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").run{
        init(KeyGenParameterSpec.Builder(name,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        generateKey()
      }
  }
  private data class Last(val scope:String,val encoded:String,val readAt:Long,val state:JSONObject)
  private var last:Last?=null
  private fun read(scope:String):Recall.Book{
    val now=System.currentTimeMillis()
    val data=store.getString(scope,null)?:return Recall.Book(null,now)
    val cache=last
    if(cache!=null && cache.scope==scope)return Recall.Book(cache.encoded,now)
    // Only the earlier preview's three native, typed sections may
    // migrate. Its format never contained user text or archived notes.
    if(data.startsWith("{")){
      val original=JSONObject(data)
      val known=setOf("preferences","tentative","friends")
      require(original.keys().asSequence().toSet()==known && known.all{original.optJSONObject(it)!=null})
      return Recall.Book(data,now).also{save(scope,it)}
    }
    val blob=Base64.decode(data,Base64.NO_WRAP)
    val cipher=Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE,dataKey,GCMParameterSpec(128,blob,0,12))
    cipher.updateAAD(scope.toByteArray())
    val raw=String(cipher.doFinal(blob,12,blob.size-12),Charsets.UTF_8)
    val book=Recall.Book(raw,now)
    last=Last(scope,raw,now,book.publicState())
    return book
  }
  fun view(scope:String):JSONObject{
    val prev=last
    val now=System.currentTimeMillis()
    val state=if(prev!=null && prev.scope==scope && now-prev.readAt in 0L..60000L)prev.state
      else runCatching{
        val book=read(scope)
        book.publicState().also{last=Last(scope,book.encoded(),now,it)}
      }.getOrElse{Recall.Book(null,now).publicState().put("unavailable",true)}
    return state.put("enabled",enabled).put("project",JSONArray(scope).optString(2)).put("scope",scope).put("generation",generation)
  }
  fun window(scope:String)=if(enabled)runCatching{read(scope).let{Window(scope,generation,it)}}.getOrNull()else null
  private fun save(scope:String,book:Recall.Book){
    val raw=book.encoded()
    val cipher=Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE,dataKey)
    cipher.updateAAD(scope.toByteArray())
    check(cipher.iv.size==12)
    val encoded=Base64.encodeToString(cipher.iv+cipher.doFinal(raw.toByteArray()),Base64.NO_WRAP)
    // apply() updates the process cache before disk I/O. A reply promising
    // recall in another chat must wait for the actual storage result.
    val previous=store.getString(scope,null)
    if(!store.edit().putString(scope,encoded).commit()){
      // SharedPreferences may already expose the failed write in memory.
      last=null
      generation++
      store.edit().putString(scope,previous).commit()
      error("Could not persist local memory")
    }
    last=Last(scope,raw,System.currentTimeMillis(),book.publicState())
    generation++
  }
  fun drop(part:Int,removed:Set<String>){
    val doomed=store.all.keys.filter{it.startsWith("[") && MobileSkills.deletedScope(it,part,removed)}
    if(doomed.isEmpty())return
    generation++
    last=null
    val editor=store.edit()
    doomed.forEach{editor.remove(it)}
    check(editor.commit())
  }
  fun review(scope:String,request:JSONObject):Window{
    check(request.getString("scope")==scope && request.getLong("generation")==generation)
    // Pausing automatic recall does not erase the private, editable book.
    // Only a user-initiated review from its visible management page calls this.
    return Window(scope,generation,read(scope))
  }
  fun change(scope:String,edit:JSONObject){
    check(edit.getString("scope")==scope && generation==edit.getLong("generation"))
    when(val item=edit.getString("item")){
      "enabled"->{
        val on=edit.getBoolean("value")
        last=null
        check(store.edit().putBoolean("enabled",on).commit())
        learningEpoch++
        generation++
      }
      "edit"->{
        val book=read(scope)
        MemoryDesk.apply(book,edit.getJSONObject("change"),System.currentTimeMillis())
        save(scope,book)
      }
      "all"->{check(store.edit().remove(scope).commit());last=null;learningEpoch++;generation++}
      else->save(scope,read(scope).apply{forget(item)})
    }
  }
  fun learn(window:Window,turn:String,hints:List<Recall.Hint>,note:MemoryShelf.Edit?):Boolean{
    return learnAll(window,turn,hints,listOfNotNull(note))
  }
  fun learnAll(window:Window,turn:String,hints:List<Recall.Hint>,notes:List<MemoryShelf.Edit>):Boolean{
    return write(window,turn,hints,notes) in setOf(MemoryReceipt.SAVED,MemoryReceipt.PARTIAL)
  }
  fun write(window:Window,turn:String,hints:List<Recall.Hint>,notes:List<MemoryShelf.Edit>):MemoryReceipt{
    return MemoryReceipt.commit(enabled,window.generation==generation,window.book,turn,hints,notes){
      save(window.scope,it)
    }
  }

  // Only equality tags tied to this installation and scope survive a
  // transfer. Never persist names, search phrases, messages or addresses.
  private val key:SecretKey by lazy {
    val ks=KeyStore.getInstance("AndroidKeyStore").apply{load(null)}
    val alias="kivio-contact-hints-1"
    ks.getKey(alias,null) as? SecretKey ?:
      KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_HMAC_SHA256,"AndroidKeyStore").run{
        init(KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_SIGN)
          .setDigests(KeyProperties.DIGEST_SHA256).build())
        generateKey()
      }
  }
  private fun tag(scope:String,vararg fields:String)=Mac.getInstance("HmacSHA256").run{
    init(key)
    val data=JSONArray(listOf(scope)+fields.toList()).toString().toByteArray()
    val hex="0123456789abcdef"
    val bytes=doFinal(data)
    buildString(64){for(byte in bytes){val i=byte.toInt() and 255;append(hex[i shr 4]);append(hex[i and 15])}}
  }
  // Domain-separated from contact choice tags. A changed installation,
  // model, planner version, speech source or skill scope has no match.
  fun readingTag(scope:String,request:String,spoken:Boolean,model:String,endpoint:String)=
    if(endpoint=="device")tag(scope,"local-reading-v1",LocalAssets.MODEL,spoken.toString(),request)
    else tag(scope,"cloud-reading-v1",model,endpoint,spoken.toString(),request)
  fun appReadingTag(scope:String,value:String):String {
    check(enabled)
    return tag(scope,"app-reading-v1",value)
  }
  // Opaque choice history. The caller supplies the current candidates and
  // their namespaces. The store cannot enumerate prior labels or actions.
  fun <T> knownSources(window:Window,query:String,current:List<T>,sources:(T)->List<String>):List<T>{
    if(!enabled || window.generation!=generation || window.book.noChoices)return emptyList()
    return runCatching{
      current.filter{item->sources(item).any{source->window.book.known(tag(window.scope,source,query))}}
    }.getOrDefault(emptyList())
  }
  // Keep the previous HMAC domain for existing installations. Only an
  // equality check is possible, including for a non-contact lookup.
  private fun itemTag(scope:String,item:FriendChoice)=tag(scope,"friend",item.name,item.detail)
  // null means no memory, -1 means a different or ambiguous identity.
  fun previous(scope:String,query:String,choices:List<FriendChoice>,channel:String):Int?{
    if(!enabled || !store.contains(scope))return null
    val book=runCatching{read(scope)}.getOrNull()?:return -1
    if(book.noChoices)return null
    return runCatching{
      val id=tag(scope,channel,query)
      if(!book.known(id))null else book.suggested(id,choices.map{itemTag(scope,it)})
    }.getOrDefault(-1)
  }
  fun stage(choice:ChoiceReceipt,scope:String,query:String,picked:FriendChoice,channel:String){
    if(!enabled || !choice.current(scope,generation))return
    choice.stage(tag(scope,channel,query),itemTag(scope,picked))
  }
  fun commit(choice:ChoiceReceipt,scope:String,verified:Boolean){
    choice.finish(scope,generation,enabled && verified){queryTag,selectedTag->
      val book=read(scope)
      book.rememberChoice(queryTag,selectedTag)
      save(scope,book)
    }
  }
  val stamp get()=generation
}

/** A single verified step may propose one pair of opaque lookup tags.
 * No text, app, target, action or callback survives until the task receipt. */
internal class ChoiceReceipt(private val owner:String,private val revision:Long) {
  private var tags:Pair<String,String>?=null
  private var closed=false
  fun current(scope:String,stamp:Long)=!closed && scope==owner && stamp==revision
  fun stage(queryTag:String,selectedTag:String){
    if(closed || tags!=null)return
    require(tag.matches(queryTag) && tag.matches(selectedTag))
    tags=queryTag to selectedTag
  }
  fun finish(scope:String,stamp:Long,verified:Boolean,write:(String,String)->Unit){
    val pair=tags
    val commit=verified && current(scope,stamp)
    closed=true
    tags=null
    if(commit && pair!=null)write(pair.first,pair.second)
  }
  private companion object { val tag=Regex("[0-9a-f]{64}") }
}
