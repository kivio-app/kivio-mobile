package app.kivio.agent

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest

/** The ordinary Kivio-<version>-<build>.apk belongs to the companion app.
 * The "phone" number is a release sequence, NOT Android's versionCode. */
internal object PhoneUpdatePolicy {
  const val APP_ID = "app.kivio.mobile.local"
  const val RELEASES = "https://api.github.com/repos/kivio-app/kivio-mobile/releases?per_page=30"
  private const val DOWNLOAD = "https://github.com/kivio-app/kivio-mobile/releases/download/"
  private val assetHosts=setOf("release-assets.githubusercontent.com","objects.githubusercontent.com")
  private val assetPath=Regex("/github-production-release-asset(?:-[a-f0-9]{6})?/1495392696/[A-Za-z0-9_-]{1,160}")
  private const val MAX_APK = 768L * 1024 * 1024
  private val filename = Regex("""Kivio-(?:Local-)?(\d+(?:\.\d+){1,3})-phone([1-9]\d{0,8})(?:-vc([1-9]\d{0,18}))?-(arm64|universal)\.apk""")
  private val tag = Regex("""[A-Za-z0-9][A-Za-z0-9._-]{0,95}""")
  private val sha256 = Regex("[a-f0-9]{64}")

  data class Asset(val url:String, val version:String, val code:Long?, val bytes:Long, val digest:String)
  data class Identity(
    val app:String,
    val version:String,
    val code:Long,
    val signers:List<String>,
    val pastSigners:List<String> = emptyList(),
  )

  fun select(releases:JSONArray, arm64:Boolean):Asset? {
    for(i in 0 until releases.length()){
      val release=releases.getJSONObject(i)
      if(release.opt("draft")!=false || release.opt("prerelease")!=false)continue
      val ref=release.optString("tag_name")
      if(!tag.matches(ref))continue
      val assets=release.getJSONArray("assets")
      val eligible=(0 until assets.length()).mapNotNull{index->
        val item=assets.getJSONObject(index)
        val name=item.optString("name")
        val match=filename.matchEntire(name)?:return@mapNotNull null
        val (version,serial,build,abi)=match.destructured
        if(abi=="arm64" && !arm64)return@mapNotNull null
        val url=DOWNLOAD+ref+"/"+name
        val digest=item.optString("digest")
        val size=item.optLong("size",-1)
        if(item.optString("state")!="uploaded" || item.optString("browser_download_url")!=url ||
          !digest.startsWith("sha256:") || !sha256.matches(digest.drop(7)) || size !in 1..MAX_APK ||
          build.isNotEmpty() && build.toLongOrNull()==null)return@mapNotNull null
        Triple(serial.toInt(),abi=="arm64",Asset(url,version,build.toLongOrNull(),size,digest.drop(7)))
      }
      eligible.maxWithOrNull(compareBy({it.first},{it.second}))?.let{return it.third}
    }
    return null
  }

  // Only one GitHub redirect, bound to the release asset path of kivio-mobile.
  fun redirect(location:String):String? {
    val url=location.toHttpUrlOrNull()?:return null
    if(!url.isHttps || url.host !in assetHosts || url.port!=443 ||
      url.username.isNotEmpty() || url.password.isNotEmpty() || url.fragment!=null ||
      !assetPath.matches(url.encodedPath) || location.substringBefore('?')!=url.toString().substringBefore('?'))return null
    return url.toString()
  }

  fun reject(installed:Identity, archive:Identity, asset:Asset?):String? {
    val validCurrent = installed.signers.isNotEmpty() && installed.signers.all{sha256.matches(it)} &&
      archive.signers.isNotEmpty() && archive.signers.all{sha256.matches(it)}
    val trustedRotation = installed.signers.size==1 && archive.signers.size==1 &&
      installed.signers.single() in archive.pastSigners
    return when{
      installed.app!=APP_ID || archive.app!=APP_ID -> "wrongApp"
      !validCurrent || (archive.signers.sorted()!=installed.signers.sorted() && !trustedRotation) -> "signature"
      installed.code<=0 || archive.code<=installed.code -> "notNewer"
      asset!=null && (asset.version!=archive.version || asset.code!=null && asset.code!=archive.code) -> "invalid"
      else -> null
    }
  }

  fun digest(bytes:ByteArray):String=MessageDigest.getInstance("SHA-256").digest(bytes).hex()

  /** Never trust a document provider's size or an HTTP Content-Length alone. */
  fun copyApk(input:InputStream, output:OutputStream?, asset:Asset?):String {
    val hash=MessageDigest.getInstance("SHA-256")
    val buffer=ByteArray(65536)
    var size=0L
    while(true){
      val n=input.read(buffer)
      if(n<0)break
      size+=n
      require(n>0 && size<=(asset?.bytes?:MAX_APK))
      hash.update(buffer,0,n)
      output?.write(buffer,0,n)
    }
    val result=hash.digest().hex()
    require(size>0 && (asset==null || size==asset.bytes && result==asset.digest))
    return result
  }

  private fun ByteArray.hex()=joinToString(""){(it.toInt() and 255).toString(16).padStart(2,'0')}
}
