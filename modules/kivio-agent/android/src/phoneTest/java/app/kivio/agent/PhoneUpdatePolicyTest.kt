package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream

class PhoneUpdatePolicyTest {
  private val input="abc".toByteArray()
  private val digest="ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  private val phone="Kivio-1.0.12-phone105-arm64.apk"
  private fun asset(name:String=phone)=JSONObject().put("name",name).put("size",input.size)
    .put("state","uploaded").put("digest","sha256:"+digest)
    .put("browser_download_url","https://github.com/kivio-app/kivio-mobile/releases/download/v1.0.12/"+name)
  private fun release(vararg assets:JSONObject)=JSONObject().put("tag_name","v1.0.12")
    .put("draft",false).put("prerelease",false).put("assets",JSONArray(assets.toList()))
  private fun select(item:JSONObject=asset(),arm64:Boolean=true)=
    PhoneUpdatePolicy.select(JSONArray().put(release(item)),arm64)

  @Test fun companionAndPreviewBuildsNeverBecomePhoneOffers(){
    val releases=JSONArray().put(release(asset("Kivio-1.0.12-19.apk"),asset("Kivio-1.0.12-19.apk.sha256")))
      .put(release(asset()).put("draft",true)).put(release(asset()).put("prerelease",true))
    assertNull(PhoneUpdatePolicy.select(releases,true))
    assertNull(select(arm64=false))
    assertNull(select(asset().put("state","open")))
    assertNull(select(asset().put("digest",JSONObject.NULL)))
    assertNull(select(asset().put("size",Long.MAX_VALUE)))
    assertNull(select(asset().put("browser_download_url","https://github.com/other/app/releases/download/v1.0.12/"+phone)))
    assertNull(select(asset().put("browser_download_url","http://github.com/kivio-app/kivio-mobile/releases/download/v1.0.12/"+phone)))
  }

  @Test fun releaseSequenceIsNotTheAndroidVersionCode(){
    assertNull(checkNotNull(select()).code)
    val newer=asset("Kivio-1.0.12-phone106-vc123-universal.apk")
    val release=release(asset(),newer)
    assertEquals(123L,PhoneUpdatePolicy.select(JSONArray().put(release),true)?.code)
    assertEquals(123L,select(newer,false)?.code)
    assertNotNull(select(asset("Kivio-Local-1.0.12-phone101-arm64.apk")))
  }

  @Test fun onlyAllowTheOfficialReleaseStoreForThisRepository(){
    val cdn="https://release-assets.githubusercontent.com/github-production-release-asset/1495392696/abc-123?sig=a"
    assertEquals(cdn,PhoneUpdatePolicy.redirect(cdn))
    val bucket=cdn.replace("release-assets.","objects.").replace("asset/","asset-2e65be/")
    assertEquals(bucket,PhoneUpdatePolicy.redirect(bucket))
    assertEquals(cdn.replace("release-assets.","objects."),
      PhoneUpdatePolicy.redirect(cdn.replace("release-assets.","objects.")))
    for(bad in listOf(bucket.replace("2e65be","other"),bucket.replace("objects.","raw."),
        bucket.replace("1495392696","1495392697"),bucket.replace("abc-123","a/../abc-123"),
        bucket.replace("abc-123","a%2Fb"),bucket.replace("abc-123","a/b")))
      assertNull(PhoneUpdatePolicy.redirect(bad))
    for(bad in listOf(cdn.replace("https:","http:"),cdn.replace(".com/",".com.evil/"),
      cdn.replace(".com/",".com:8443/"),cdn.replace("1495392696","1234"),cdn.replace("abc-123","../abc"),
      cdn.replace("https://","https://guest@"),cdn+"#invalid","/relative"))
      assertNull(PhoneUpdatePolicy.redirect(bad))
  }

  @Test fun streamMustMatchTheReleaseSizeAndDigest(){
    val asset=checkNotNull(select())
    val out=ByteArrayOutputStream()
    assertEquals(digest,PhoneUpdatePolicy.copyApk(input.inputStream(),out,asset))
    assertArrayEquals(input,out.toByteArray())
    for(bytes in listOf(byteArrayOf(),"ab".toByteArray(),"abd".toByteArray(),"abcd".toByteArray()))
      assertThrows(IllegalArgumentException::class.java){PhoneUpdatePolicy.copyApk(bytes.inputStream(),null,asset)}
    assertThrows(IllegalArgumentException::class.java){PhoneUpdatePolicy.copyApk(byteArrayOf().inputStream(),null,null)}
  }

  @Test fun currentSignersAndHigherInstalledCodeAreRequiredEvenForLocalFiles(){
    val base=PhoneUpdatePolicy.Identity(PhoneUpdatePolicy.APP_ID,"1.0.12",121,listOf(digest))
    val next=base.copy(code=122)
    assertNull(PhoneUpdatePolicy.reject(base,next,select()))
    assertNull(PhoneUpdatePolicy.reject(base,next,null))
    assertEquals("notNewer",PhoneUpdatePolicy.reject(base,base,null))
    assertEquals("notNewer",PhoneUpdatePolicy.reject(base,base.copy(code=119),null))
    assertEquals("wrongApp",PhoneUpdatePolicy.reject(base,next.copy(app="app.kivio.mobile"),null))
    assertEquals("signature",PhoneUpdatePolicy.reject(base,next.copy(signers=emptyList()),null))
    assertEquals("signature",PhoneUpdatePolicy.reject(base,next.copy(signers=listOf("0".repeat(64))),null))
    assertEquals("signature",PhoneUpdatePolicy.reject(base,next.copy(signers=listOf(digest,"0".repeat(64))),null))
    assertEquals("invalid",PhoneUpdatePolicy.reject(base,next,checkNotNull(select()).copy(code=999)))
    assertEquals("invalid",PhoneUpdatePolicy.reject(base,next.copy(version="2.0"),select()))
    val rotatedKey="1".repeat(64)
    assertNull(PhoneUpdatePolicy.reject(base,next.copy(signers=listOf(rotatedKey),pastSigners=listOf(digest)),null))
    assertEquals("signature",PhoneUpdatePolicy.reject(base,next.copy(signers=listOf(rotatedKey),pastSigners=listOf("2".repeat(64))),null))
  }
}
