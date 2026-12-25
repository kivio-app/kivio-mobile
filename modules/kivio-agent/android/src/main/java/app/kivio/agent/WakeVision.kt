package app.kivio.agent

import android.content.Context
import android.graphics.Bitmap
import android.os.SystemClock
import android.util.Base64
import org.json.JSONObject
import java.io.ByteArrayOutputStream

/** One isolated SDK decision. No display history, screenshot or API credential enters the React bridge. */
internal class WakeVision(private val context:Context,private val profile:String,private val until:Long,
                          private val once:Boolean,private val ticket:String){
  class Failure(val kind:String,val status:Int,val account:Boolean=false):Exception(){
    val recoverable get()=!account && kind in setOf("network","connection","timeout","service","empty","expired","format") &&
      status in setOf(0,500,502,503,504,529)
  }
  @Volatile private var id=0L
  @Volatile private var cancelled=false
  private val imageUsed=java.util.concurrent.atomic.AtomicBoolean()
  fun cancel(){
    cancelled=true
    if(id!=0L)NativeAgent.stopDecision(id)
  }
  fun allowed():Boolean{
    if(cancelled || SystemClock.elapsedRealtime()>=until || WakeScreen.snapshot(ticket)==null || !NativeAgent.available ||
      PhoneActions.background!=null || WakeScreen.mode(context)!="auto" ||
      context.getSystemService(android.app.KeyguardManager::class.java).isKeyguardLocked)return false
    val prefs=context.getSharedPreferences("kivio-device",0)
    return profile.isNotBlank() && profile!=OFFLINE && (once || prefs.getString("wakeScreenProvider","")==profile) &&
      PhoneHost.get(context).configuration().optString("id")==profile
  }
  private fun request(rule:String,q:String,image:String?=null):String{
    check(allowed())
    val provider=PhoneHost.get(context).configuration()
    check(provider.optString("id")==profile)
    val args=JSONObject().put("provider",provider).put("system",rule).put("input",q)
    if(image!=null)args.put("image",image)
    synchronized(NativeAgent){
      check(allowed())
      id=NativeAgent.prepareDecision()
    }
    try{
      check(allowed())
      val result=JSONObject(PhoneInference.decide(id,args.toString()))
      check(allowed())
      if(result.has("error"))throw Failure(result.optString("errorKind"),result.optInt("status"),result.optBoolean("planAccount"))
      return result.getString("content").trim()
    }finally{id=0L}
  }
  fun read(q:String,text:String,canLook:Boolean)=request(WakeReading.ANSWER+if(canLook)WakeReading.LOOK else WakeReading.TEXT_ONLY,
    JSONObject().put("question",q).put("visibleText",text).toString())
  fun see(q:String):String {
    check(allowed() && imageUsed.compareAndSet(false,true))
    val encoded=WakeScreen.withImage(ticket){shot->
      val data=ByteArrayOutputStream()
      check(shot.compress(Bitmap.CompressFormat.JPEG,86,data) && data.size()<=2_000_000)
      "data:image/jpeg;base64,"+Base64.encodeToString(data.toByteArray(),Base64.NO_WRAP)
    }?:throw Failure("expired",0)
    return request(WakeReading.ANSWER,q,encoded)
  }
}
