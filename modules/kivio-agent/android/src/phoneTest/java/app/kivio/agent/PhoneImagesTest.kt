package app.kivio.agent

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.URI
import java.nio.ByteBuffer
import java.util.Base64
import java.util.zip.CRC32
import java.util.zip.InflaterInputStream

class PhoneImagesTest {
  @get:Rule val temp=TemporaryFolder()

  // Static RGB fixtures, one IDAT and unfiltered scanlines. No Android or desktop graphics runtime.
  private fun png(width:Int=4,height:Int=3)=Base64.getDecoder().decode(when(width to height){
    4 to 3 ->"iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGO4bekPRww4OQBLRBClfSujDQAAAABJRU5ErkJggg=="
    3 to 7 ->"iVBORw0KGgoAAAANSUhEUgAAAAMAAAAHCAIAAABC22D+AAAAEElEQVR4nGO4bekPQQwUsAAHOx0gmYANdQAAAABJRU5ErkJggg=="
    4 to 11->"iVBORw0KGgoAAAANSUhEUgAAAAQAAAALCAIAAADXxbv8AAAAEUlEQVR4nGO4bekPRwwDzgEAJDw9BfJM9QgAAAAASUVORK5CYII="
    else->error("unknown fixture")
  })

  private fun readFixture(bytes:ByteArray){
    val header=ByteBuffer.wrap(bytes)
    val pixels=InflaterInputStream(bytes.inputStream(41,header.getInt(33))).use{it.readBytes()}
    check(pixels.size==header.getInt(20)*(1+header.getInt(16)*3))
  }

  private fun images(decode:(ByteArray)->Unit=::readFixture)=
    PhoneImageFiles(File(temp.root,"private folder"),File(temp.root,"cache"),decode)

  @Test fun singleChannelOutputKeepsItsOriginalPixels(){
    val gray=Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAAAAADRSSBWAAAAC0lEQVR4nGOQOAMAAP8A5crRV4IAAAAASUVORK5CYII=")
    val store=images{bytes->
      assertEquals(0,bytes[25].toInt())
      val pixels=InflaterInputStream(bytes.inputStream(41,ByteBuffer.wrap(bytes).getInt(33))).use{it.readBytes()}
      assertArrayEquals(byteArrayOf(0,24,204.toByte()),pixels)
    }
    val row=store.store("gray",listOf(gray)).getJSONObject(0)
    assertEquals(2,row.getInt("width"))
    assertArrayEquals(gray,store.file("gray",row.getString("id"))!!.readBytes())
  }

  @Test fun batchSurvivesReloadAndKeepsOriginalAndEditSeparate(){
    val first=images().store("chat-1",listOf(png(),png(3,7)))
    assertEquals(2,first.length())
    val img=first.getJSONObject(1)
    val id=img.getString("id")
    assertTrue(id.matches(Regex("img_[0-9a-f]{32}")))
    assertNotEquals(first.getJSONObject(0).getString("id"),id)
    assertTrue(img.getString("uri").startsWith("file://"))
    assertEquals(3,img.getInt("width"))
    assertEquals(7,img.getInt("height"))
    assertFalse(img.has("parent"))
    val store=images()
    val original=checkNotNull(store.file("chat-1",id))
    assertEquals(original.canonicalFile,File(URI(img.getString("uri"))).canonicalFile)
    assertArrayEquals(png(3,7),original.readBytes())
    val edit=store.store("chat-1",listOf(png()),id).getJSONObject(0)
    assertEquals(id,edit.getString("parent"))
    assertNotEquals(id,edit.getString("id"))
    store.discard("chat-1",edit.getString("id"))
    assertNull(store.file("chat-1",edit.getString("id")))
    assertTrue(original.isFile)
  }

  @Test fun lookupDeleteAndEditNeverCrossChatsOrTrustAPath(){
    val store=images()
    val id=store.store("a",listOf(png())).getJSONObject(0).getString("id")
    val other=store.store("b",listOf(png())).getJSONObject(0).getString("id")
    val file=checkNotNull(store.file("a",id))
    assertNull(store.file("b",id))
    assertThrows(IllegalArgumentException::class.java){store.store("b",listOf(png()),id)}
    for(bad in listOf("../a","a/..",".","..","",file.path,"file://"+file.path,"content://gallery/1")){
      assertNull(store.file(bad,id))
      assertNull(store.file("a",bad))
      store.discard("a",bad)
      store.deleteChat(bad)
      assertThrows(IllegalArgumentException::class.java){store.store(bad,listOf(png()))}
    }
    assertTrue(file.exists())
    store.deleteChat("a")
    assertNull(images().file("a",id))
    assertTrue(checkNotNull(images().file("b",other)).exists())
  }

  @Test fun missingOrMalformedOutputRollsBackOnlyThisBatch(){
    val store=images()
    val good=png()
    val prior=store.store("chat",listOf(good)).getJSONObject(0)
    val original=checkNotNull(store.file("chat",prior.getString("id")))
    val dir=checkNotNull(original.parentFile)
    val corrupt=good.clone().apply{this[30]=(this[30].toInt() xor 1).toByte()}
    val bad=listOf(byteArrayOf(),ByteArray(100),corrupt,good.copyOf(good.size-5),good+0.toByte(),ByteArray(8*1024*1024+1))
    for(broken in bad){
      assertTrue(runCatching{store.store("chat",listOf(good,broken))}.isFailure)
      assertEquals(listOf(original),dir.listFiles()?.toList())
    }
    assertThrows(IllegalArgumentException::class.java){store.store("chat",emptyList())}
    assertThrows(IllegalArgumentException::class.java){store.store("chat",List(5){good})}
    assertArrayEquals(good,original.readBytes())
  }

  @Test fun pixelBoundsCheckedBeforeDecodeAndDecodeFailureNeverPublishes(){
    var calls=0
    val store=images{if(++calls==2)throw IOException("invalid pixel stream")}
    val big=png()
    val header=ByteBuffer.wrap(big)
    header.putInt(16,8192)
    header.putInt(20,8192)
    header.putInt(29,CRC32().apply{update(big,12,17)}.value.toInt())
    assertThrows(IllegalArgumentException::class.java){store.store("chat",listOf(big))}
    assertEquals(0,calls)
    assertThrows(IOException::class.java){store.store("chat",listOf(png(),png()))}
    assertEquals(2,calls)
    assertTrue(temp.root.walkTopDown().none{it.isFile})
  }

  @Test fun interruptedBeforePublicationRemovesTemporaryFiles(){
    val store=images{Thread.currentThread().interrupt()}
    try{
      assertThrows(InterruptedException::class.java){store.store("chat",listOf(png()))}
    }finally{
      Thread.interrupted()
    }
    assertTrue(temp.root.walkTopDown().none{it.isFile})
  }

  @Test fun adoptionIsACopyThenDeleteAndFailureLeavesTheStagedInputUsable(){
    val store=images()
    val id=store.stage(png(4,11)).getString("id")
    val input=checkNotNull(store.file("staging",id))
    assertNull(store.file("chat",id))
    assertThrows(IllegalArgumentException::class.java){store.adopt("staging",id)}
    assertThrows(IOException::class.java){images{throw IOException("decode failed")}.adopt("chat",id)}
    assertTrue(input.exists())
    val adopted=store.adopt("chat",id)
    assertFalse(input.exists())
    assertNotEquals(id,adopted.getString("id"))
    assertArrayEquals(png(4,11),checkNotNull(store.file("chat",adopted.getString("id"))).readBytes())
    assertThrows(IOException::class.java){store.adopt("chat",id)}
    assertEquals(11,adopted.getInt("height"))
  }

  @Test fun onlyStagingExpiresEvenWhenAppRestarts(){
    val store=images()
    val id=store.stage(png()).getString("id")
    val second=store.stage(png()).getString("id")
    val input=checkNotNull(store.file("staging",id))
    val kept=checkNotNull(store.file("chat",store.store("chat",listOf(png())).getJSONObject(0).getString("id")))
    val dayAgo=System.currentTimeMillis()-25*60*60*1000L
    assertTrue(input.setLastModified(dayAgo))
    assertTrue(kept.setLastModified(dayAgo))
    val restart=images()
    assertFalse(input.exists())
    assertTrue(kept.isFile)
    assertNotNull(restart.file("staging",second))
    restart.discard("staging",second)
    assertNull(restart.file("staging",second))
  }

  @Test fun sourceIsBoundedWithoutTrustingMetadataOrUpscaling(){
    val data=png()
    assertArrayEquals(data,PhoneImageFiles.readSource(data.inputStream()))
    assertThrows(IllegalArgumentException::class.java){PhoneImageFiles.readSource(byteArrayOf().inputStream())}
    val endless=object:InputStream(){
      override fun read()=0
      override fun read(b:ByteArray,off:Int,len:Int)=len
    }
    assertThrows(IllegalArgumentException::class.java){PhoneImageFiles.readSource(endless)}
    assertEquals(32 to 7,PhoneImageFiles.target(32,7))
    assertEquals(1536 to 2048,PhoneImageFiles.target(3000,4000))
    assertEquals(2048 to 1,PhoneImageFiles.target(12000,1))
    assertThrows(IllegalArgumentException::class.java){PhoneImageFiles.target(0,1)}
    assertThrows(IllegalArgumentException::class.java){PhoneImageFiles.target(32768,32768)}
  }
}
