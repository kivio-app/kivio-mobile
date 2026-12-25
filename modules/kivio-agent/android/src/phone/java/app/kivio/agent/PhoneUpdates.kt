package app.kivio.agent

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class PhoneUpdateProvider : FileProvider()

/** Only the About screen can request these operations. Neither URLs nor paths
 * enter through JS. A download and a hand-off each need a separate user tap. */
@Suppress("DEPRECATION")
internal class PhoneUpdates {
  private data class Staged(val file:File, val digest:String, val info:PhoneUpdatePolicy.Identity)
  private data class Session(val asset:PhoneUpdatePolicy.Asset?, val staged:Staged?=null,
    val id:String=UUID.randomUUID().toString())
  private class Failure(val status:String):Exception()
  private var session:Session?=null
  private var picked:((Uri?)->Unit)?=null
  private var busy=false
  private val network by lazy {
    OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
      .connectTimeout(12,TimeUnit.SECONDS).readTimeout(25,TimeUnit.SECONDS)
      // A full offline build can take over an hour on a steady mobile
      // connection. Keep the short idle-read limit and the metadata limit.
      .callTimeout(2,TimeUnit.HOURS).build()
  }

  private fun result(status:String, s:Session?=null):String=JSONObject().apply{
    put("status",status)
    if(s!=null){
      put("ticket",s.id)
      put("version",s.staged?.info?.version?:s.asset?.version)
      put("build",(s.staged?.info?.code?:s.asset?.code)?.toString())
      put("size",s.staged?.file?.length()?:s.asset?.bytes)
      put("sha256",s.staged?.digest?:s.asset?.digest)
    }
  }.toString()

  fun cancel()=selected(null)

  fun selected(uri:Uri?){
    val pending=picked
    picked=null
    pending?.invoke(uri)
  }

  // Entry, picker results and completions are serialized on the main queue.
  fun start(activity:Activity, op:String, ticket:String, requestCode:Int, resolve:(String)->Unit){
    fun focused()=!activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus()
    val previous=session
    val active=previous?.takeIf{it.id==ticket}
    // The bridge intentionally discards tickets on "busy". "cancelled"
    // keeps the user's previous offer/installer button without firing it.
    fun interrupted()=result(if(active!=null)"cancelled" else "busy")
    if(busy || !focused() || activity.packageName!=PhoneUpdatePolicy.APP_ID){
      resolve(interrupted())
      return
    }
    busy=true
    fun finish(value:String){busy=false;resolve(value)}
    fun work(uri:Uri?=null){
      thread(name="kivio-phone-update"){
        val ctx=activity.applicationContext
        val next=try{
          when(op){
            "check"->{
              val asset=checkRelease()?:throw Failure("none")
              if(asset.code!=null && asset.code<=installed(ctx).code)throw Failure("current")
              Session(asset)
            }
            "download"->{
              val asset=active?.takeIf{it.staged==null}?.asset?:throw Failure("expired")
              val staged=download(asset){input->stage(ctx,input,asset)}
              Session(asset,staged)
            }
            "pick"->{
              if(uri==null || uri.scheme!="content")throw Failure("invalid")
              val staged=ctx.contentResolver.openInputStream(uri)?.use{stage(ctx,it,null)}?:throw Failure("invalid")
              Session(null,staged)
            }
            "install","settings"->{
              val ready=active?.staged?:throw Failure("expired")
              if(!ready.file.isFile)throw Failure("expired")
              val digest=ready.file.inputStream().use{PhoneUpdatePolicy.copyApk(it,null,active.asset)}
              if(digest!=ready.digest || verify(ctx,ready.file,active.asset)!=ready.info)throw Failure("invalid")
              active
            }
            else->throw Failure("expired")
          }
        }catch(e:Exception){
          val reason=when{
            e is Failure->e.status
            e is IOException && op in listOf("check","download")->"network"
            op=="check"->"unavailable"
            else->"invalid"
          }
          activity.runOnUiThread { finish(result(reason)) }
          return@thread
        }
        activity.runOnUiThread {
          try{
            if(op=="install" || op=="settings"){
              if(!focused()){finish(interrupted());return@runOnUiThread}
              finish(result(handoff(activity,checkNotNull(next.staged).file,op=="settings"),next))
            }else{
              if(previous?.staged?.file!=next.staged?.file)previous?.staged?.file?.delete()
              session=next
              finish(result(if(next.staged==null)"offer" else "ready",next))
            }
          }catch(e:Exception){finish(result((e as? Failure)?.status?:"installer"))}
        }
      }
    }
    if(op!="pick"){work();return}
    picked={uri->if(uri==null)finish(result("cancelled")) else work(uri)}
    try{
      val intent=Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
        .setType("application/vnd.android.package-archive").putExtra(Intent.EXTRA_LOCAL_ONLY,true)
      activity.startActivityForResult(intent,requestCode)
    }catch(_:Exception){
      picked=null
      finish(result("picker"))
    }
  }

  private fun request(url:String,metadata:Boolean=false):Response{
    val req=Request.Builder().url(url).header("User-Agent","Kivio-Android-Update")
      .header("Accept",if(metadata)"application/vnd.github+json" else "application/octet-stream").build()
    val call=network.newCall(req)
    if(metadata)call.timeout().timeout(25,TimeUnit.SECONDS)
    return call.execute()
  }

  private fun checkRelease():PhoneUpdatePolicy.Asset?=request(PhoneUpdatePolicy.RELEASES,true).use{response->
    if(response.code==403 || response.code==429)throw Failure("limited")
    if(response.code!=200)throw Failure("network")
    val source=response.body?.source()?:throw Failure("unavailable")
    if(source.request(2L*1024*1024+1))throw Failure("unavailable")
    PhoneUpdatePolicy.select(JSONArray(source.readUtf8()),"arm64-v8a" in Build.SUPPORTED_ABIS)
  }

  private fun download(asset:PhoneUpdatePolicy.Asset, save:(InputStream)->Staged):Staged{
    fun read(response:Response):Staged{
      if(response.code!=200)throw Failure("network")
      val body=response.body?:throw Failure("network")
      if(body.contentLength()>=0 && body.contentLength()!=asset.bytes)throw Failure("invalid")
      return save(body.byteStream())
    }
    val redirect=request(asset.url).use{response->
      if(response.code==200)return read(response)
      if(!response.isRedirect)throw Failure("network")
      PhoneUpdatePolicy.redirect(response.header("Location").orEmpty())?:throw Failure("invalid")
    }
    return request(redirect).use(::read)
  }

  private fun stage(ctx:Context,input:InputStream,asset:PhoneUpdatePolicy.Asset?):Staged {
    val dir=File(ctx.cacheDir,"phone-updates")
    dir.mkdirs()
    dir.listFiles()?.filter{it.lastModified()<System.currentTimeMillis()-86_400_000L}?.forEach{it.delete()}
    val file=File.createTempFile("kivio-",".apk",dir)
    try{
      val digest=file.outputStream().use{PhoneUpdatePolicy.copyApk(input,it,asset)}
      check(file.setReadOnly())
      return Staged(file,digest,verify(ctx,file,asset))
    }catch(e:Exception){file.delete();throw e}
  }

  private val flags get()=if(Build.VERSION.SDK_INT>=28)PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
  private fun identity(info:PackageInfo):PhoneUpdatePolicy.Identity {
    val signing=if(Build.VERSION.SDK_INT>=28)info.signingInfo else null
    val signatures=if(Build.VERSION.SDK_INT>=28)signing?.apkContentsSigners else info.signatures
    val hashes=signatures.orEmpty().map{PhoneUpdatePolicy.digest(it.toByteArray())}.sorted()
    val history=if(Build.VERSION.SDK_INT>=28 && signing!=null && !signing.hasMultipleSigners() && signing.hasPastSigningCertificates())
      signing.signingCertificateHistory.orEmpty().map{PhoneUpdatePolicy.digest(it.toByteArray())}.distinct()
    else emptyList()
    return PhoneUpdatePolicy.Identity(info.packageName,info.versionName.orEmpty(),PackageInfoCompat.getLongVersionCode(info),hashes,history)
  }
  private fun installed(ctx:Context)=identity(ctx.packageManager.getPackageInfo(ctx.packageName,flags))
  private fun verify(ctx:Context,file:File,asset:PhoneUpdatePolicy.Asset?):PhoneUpdatePolicy.Identity {
    // Also request certificate collection through the legacy flag on
    // older archive parsers. From API 28 signatures may report a *past*
    // certificate, so only signingInfo can prove the current signer set.
    val info=ctx.packageManager.getPackageArchiveInfo(file.absolutePath,flags or PackageManager.GET_SIGNATURES)
      ?:throw Failure("invalid")
    val actual=identity(info)
    PhoneUpdatePolicy.reject(installed(ctx),actual,asset)?.let{throw Failure(it)}
    if((info.applicationInfo?.minSdkVersion?:Int.MAX_VALUE)>Build.VERSION.SDK_INT)throw Failure("incompatible")
    return actual
  }

  private fun handoff(activity:Activity, file:File, settings:Boolean):String {
    val pm=activity.packageManager
    if(settings && pm.canRequestPackageInstalls())return "ready"
    if(!settings && !pm.canRequestPackageInstalls())return "permission"
    val intent=if(settings){
      Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+activity.packageName))
    }else{
      val uri=FileProvider.getUriForFile(activity,activity.packageName+".updates",file)
      Intent(Intent.ACTION_INSTALL_PACKAGE).setDataAndType(uri,"application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    val target=pm.queryIntentActivities(intent,PackageManager.MATCH_SYSTEM_ONLY or PackageManager.MATCH_DEFAULT_ONLY)
      .mapNotNull{it.activityInfo}.firstOrNull{it.exported && it.enabled}?:throw Failure("installer")
    activity.startActivity(intent.setClassName(target.packageName,target.name))
    return if(settings)"settings" else "launched"
  }
}
