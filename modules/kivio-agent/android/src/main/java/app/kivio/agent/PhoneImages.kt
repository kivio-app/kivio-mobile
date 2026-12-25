package app.kivio.agent

import android.app.Activity
import android.content.ClipData
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ColorSpace
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import java.util.UUID
import java.util.zip.CRC32
import kotlin.math.sqrt

class PhoneImageProvider : FileProvider()

private const val STAGING="staging"
private const val MAX_PNG=8*1024*1024
private const val MAX_SOURCE=20*1024*1024

/** The UI gets a local URI. Every subsequent operation resolves the chat and opaque id again. */
internal class PhoneImages(context:Context) {
  private val app=context.applicationContext
  private val files=PhoneImageFiles(app.filesDir,app.cacheDir){bytes->
    decode(bytes,false).recycle()
  }

  fun store(chat:String,outputs:List<ByteArray>,parent:String=""):JSONArray=files.store(chat,outputs,parent)
  fun file(chat:String,id:String):File?=files.file(chat,id)
  fun discard(chat:String,id:String)=files.discard(chat,id)
  fun deleteChat(chat:String)=files.deleteChat(chat)
  fun adopt(chat:String,id:String):JSONObject=files.adopt(chat,id)

  /** Called only with the URI from the system picker. Never persist the original or its grant. */
  fun importImage(uri:Uri):JSONObject {
    require(uri.scheme==ContentResolver.SCHEME_CONTENT && !uri.authority.isNullOrBlank())
    val source=app.contentResolver.openInputStream(uri)?.use{PhoneImageFiles.readSource(it)}
      ?:throw IOException("图片无法读取")
    return files.stage(normalize(source))
  }

  private fun normalize(source:ByteArray):ByteArray {
    var bitmap=decode(source,true)
    try {
      val out=ByteArrayOutputStream()
      while(true){
        out.reset()
        if(!bitmap.compress(Bitmap.CompressFormat.PNG,100,out))throw IOException("图片转换失败")
        if(out.size()<=MAX_PNG)return out.toByteArray()
        // Busy photographs can exceed the upload limit even at 2048 px.
        val scale=.96*sqrt(MAX_PNG.toDouble()/out.size())
        val next=Bitmap.createScaledBitmap(bitmap,(bitmap.width*scale).toInt().coerceAtLeast(1),
          (bitmap.height*scale).toInt().coerceAtLeast(1),true)
        check(next!==bitmap)
        bitmap.recycle()
        bitmap=next
      }
    }finally{bitmap.recycle()}
  }

  private fun decode(bytes:ByteArray,reference:Boolean):Bitmap {
    if(Build.VERSION.SDK_INT>=28){
      // ImageDecoder honors EXIF orientation and rejects incomplete images by default.
      return ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(bytes))){decoder,info,_->
        decoder.allocator=ImageDecoder.ALLOCATOR_SOFTWARE
        if(reference){
          // Outputs are only decoded to check integrity. A grayscale or
          // unknown input does not promise a three-component RGB source.
          if(info.colorSpace?.model==ColorSpace.Model.RGB)
            decoder.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB))
          val (w,h)=PhoneImageFiles.target(info.size.width,info.size.height)
          decoder.setTargetSize(w,h)
        }
      }
    }
    val options=BitmapFactory.Options()
    if(reference){
      options.inJustDecodeBounds=true
      BitmapFactory.decodeByteArray(bytes,0,bytes.size,options)
      val (w,h)=PhoneImageFiles.target(options.outWidth,options.outHeight)
      options.inJustDecodeBounds=false
      options.inSampleSize=1
      while(maxOf(options.outWidth,options.outHeight)/options.inSampleSize>maxOf(w,h))
        options.inSampleSize*=2
    }
    val image=BitmapFactory.decodeByteArray(bytes,0,bytes.size,options)?:throw IOException("图片无法解码")
    if(!reference)return image
    val orientation=runCatching{ExifInterface(bytes.inputStream()).getAttributeInt(ExifInterface.TAG_ORIENTATION,1)}
      .getOrDefault(1)
    val matrix=Matrix()
    when(orientation){
      ExifInterface.ORIENTATION_FLIP_HORIZONTAL->matrix.setScale(-1f,1f)
      ExifInterface.ORIENTATION_ROTATE_180->matrix.setRotate(180f)
      ExifInterface.ORIENTATION_FLIP_VERTICAL->matrix.setScale(1f,-1f)
      ExifInterface.ORIENTATION_TRANSPOSE->{matrix.setRotate(90f);matrix.postScale(-1f,1f)}
      ExifInterface.ORIENTATION_ROTATE_90->matrix.setRotate(90f)
      ExifInterface.ORIENTATION_TRANSVERSE->{matrix.setRotate(-90f);matrix.postScale(-1f,1f)}
      ExifInterface.ORIENTATION_ROTATE_270->matrix.setRotate(-90f)
      else->return image
    }
    return Bitmap.createBitmap(image,0,0,image.width,image.height,matrix,true).also{if(it!==image)image.recycle()}
  }

  /** Before scoped storage the caller can offer the share sheet instead of requesting storage access. */
  fun save(chat:String,id:String):Boolean {
    if(Build.VERSION.SDK_INT<29 || chat==STAGING)return false
    val source=file(chat,id)?:return false
    return runCatching{
      val resolver=app.contentResolver
      val values=ContentValues().apply{
        put(MediaStore.Images.Media.DISPLAY_NAME,"Kivio_${System.currentTimeMillis()}_${id.takeLast(8)}.png")
        put(MediaStore.Images.Media.MIME_TYPE,"image/png")
        put(MediaStore.Images.Media.RELATIVE_PATH,Environment.DIRECTORY_PICTURES+"/Kivio")
        put(MediaStore.Images.Media.IS_PENDING,1)
      }
      val uri=resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI,values)?:return false
      var published=false
      try{
        val size=source.length()
        check(size in 1L..MAX_PNG.toLong())
        val written=resolver.openOutputStream(uri)?.use{out->source.inputStream().use{it.copyTo(out)}}
        check(written==size && resolver.openFileDescriptor(uri,"r")?.use{it.statSize}==size)
        values.clear()
        values.put(MediaStore.Images.Media.IS_PENDING,0)
        published=resolver.update(uri,values,null,null)==1
        published
      }finally{
        if(!published)runCatching{resolver.delete(uri,null,null)}
      }
    }.getOrDefault(false)
  }

  /** Success means the chooser opened. Android does not report a recipient's delivery here. */
  fun share(activity:Activity,chat:String,id:String):Boolean {
    if(chat==STAGING || activity.isFinishing || activity.isDestroyed)return false
    val source=file(chat,id)?:return false
    return runCatching{
      val uri=FileProvider.getUriForFile(app,app.packageName+".chatimages",source)
      val send=Intent(Intent.ACTION_SEND).apply{
        type="image/png"
        putExtra(Intent.EXTRA_STREAM,uri)
        clipData=ClipData.newRawUri(null,uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      activity.startActivity(Intent.createChooser(send,null))
      true
    }.getOrDefault(false)
  }
}

/** The chat message is the only index. No model-provided URI or path is ever used for lookup. */
internal class PhoneImageFiles(files:File,cache:File,private val decode:(ByteArray)->Unit) {
  private val root=File(files.canonicalFile,"phone-images")
  private val staging=File(cache.canonicalFile,"phone-image-inputs")

  init {synchronized(lock){expire()}}

  private fun directory(chat:String):File? {
    if(!chatKey.matches(chat))return null
    val dir=if(chat==STAGING)staging else File(root,chat)
    return runCatching{dir.takeIf{it.canonicalFile==it}}.getOrNull()
  }

  private fun expired(file:File)=System.currentTimeMillis()-file.lastModified()>=24*60*60*1000L

  private fun expire(){
    directory(STAGING)?.listFiles()?.forEach{if(it.isFile && expired(it))it.delete()}
  }

  fun file(chat:String,id:String):File?=synchronized(lock){
    if(!imageKey.matches(id))return null
    val source=File(directory(chat)?:return null,"$id.png")
    if(!source.isFile || !source.canRead() || source.length() !in 1L..MAX_PNG.toLong() ||
       runCatching{source.canonicalFile}.getOrNull()!=source)return null
    if(chat==STAGING && expired(source)){source.delete();return null}
    source
  }

  fun discard(chat:String,id:String){
    synchronized(lock){
      if(!imageKey.matches(id))return
      File(directory(chat)?:return,"$id.png").delete()
    }
  }

  fun deleteChat(chat:String){
    synchronized(lock){
      if(chat==STAGING)return
      val dir=directory(chat)?:return
      // No recursive traversal, even if a damaged directory contains links.
      dir.listFiles()?.forEach{it.delete()}
      dir.delete()
    }
  }

  fun stage(png:ByteArray):JSONObject=synchronized(lock){
    expire()
    publish(STAGING,listOf(png),"").getJSONObject(0)
  }

  fun adopt(chat:String,id:String):JSONObject=synchronized(lock){
    val input=file(STAGING,id)?:throw IOException("参考图不可用，请重新选择")
    val saved=store(chat,listOf(input.readBytes())).getJSONObject(0)
    input.delete()
    saved
  }

  fun store(chat:String,outputs:List<ByteArray>,parent:String=""):JSONArray=synchronized(lock){
    require(chat!=STAGING && outputs.size in 1..4)
    require(parent.isEmpty() || file(chat,parent)!=null){"参考图不属于当前对话"}
    publish(chat,outputs,parent)
  }

  /** Hold the same process lock as lookup, adoption and deletion until the entire batch is visible. */
  private fun publish(chat:String,outputs:List<ByteArray>,parent:String):JSONArray {
    val dir=requireNotNull(directory(chat))
    check(dir.isDirectory || dir.mkdirs())
    val items=JSONArray()
    val staged=mutableListOf<Pair<File,File>>()
    val moved=mutableListOf<File>()
    var complete=false
    try {
      for(bytes in outputs){
        if(Thread.currentThread().isInterrupted)throw InterruptedException()
        val (width,height)=pngSize(bytes)
        decode(bytes)
        val id="img_"+UUID.randomUUID().toString().replace("-","")
        val temp=File(dir,".$id.tmp")
        val final=File(dir,"$id.png")
        check(!final.exists() && temp.createNewFile())
        staged+=temp to final
        temp.writeBytes(bytes)
        check(temp.length()==bytes.size.toLong())
        val item=JSONObject().put("id",id).put("uri","file://"+final.toURI().rawPath)
          .put("width",width).put("height",height)
        if(parent.isNotEmpty())item.put("parent",parent)
        items.put(item)
      }
      for((temp,final) in staged){
        if(Thread.currentThread().isInterrupted)throw InterruptedException()
        if(!temp.renameTo(final))throw IOException("图片保存失败")
        moved+=final
      }
      complete=true
      return items
    }finally{
      if(!complete){
        staged.forEach{it.first.delete()}
        moved.forEach{it.delete()}
      }
    }
  }

  companion object {
    private val lock=Any()
    private val chatKey=Regex("[a-zA-Z0-9_-]{1,128}")
    private val imageKey=Regex("img_[0-9a-f]{32}")

    fun readSource(stream:InputStream):ByteArray {
      val out=ByteArrayOutputStream()
      val buffer=ByteArray(16384)
      while(true){
        val n=stream.read(buffer)
        if(n<0)break
        require(n>0 && n<=MAX_SOURCE-out.size()){"原图超过 20 MiB"}
        out.write(buffer,0,n)
      }
      require(out.size()>0)
      return out.toByteArray()
    }

    fun target(width:Int,height:Int):Pair<Int,Int> {
      require(width in 1..32768 && height in 1..32768 && width.toLong()*height<=128_000_000)
      val longest=maxOf(width,height)
      if(longest<=2048)return width to height
      return maxOf(1,width*2048/longest) to maxOf(1,height*2048/longest)
    }

    // Some platform decoders tolerate truncation. Check the frame, chunk boundaries and checksums
    // before allocating pixels, then require a full Android decode in publish().
    private fun pngSize(bytes:ByteArray):Pair<Int,Int> {
      require(bytes.size in 57..MAX_PNG){"PNG 数据为空或超过 8 MiB"}
      val buf=ByteBuffer.wrap(bytes)
      require(buf.long==0x89504e470d0a1a0auL.toLong())
      var w=0
      var h=0
      var data=false
      val crc=CRC32()
      while(buf.remaining()>=12){
        val length=buf.int
        val start=buf.position()
        val kind=buf.int
        require(length in 0..buf.remaining()-4)
        crc.reset()
        crc.update(bytes,start,length+4)
        require(crc.value.toInt()==buf.getInt(start+4+length))
        if(w==0)require(kind==0x49484452)
        when(kind){
          0x49484452->{ // IHDR
            require(w==0 && length==13)
            w=buf.int
            h=buf.int
            require(w in 1..8192 && h in 1..8192 && w.toLong()*h<=16_777_216)
          }
          0x49444154->if(length>0)data=true // IDAT
          0x49454e44->{ // IEND
            require(length==0 && data && buf.remaining()==4)
            return w to h
          }
        }
        buf.position(start+8+length)
      }
      throw IOException("PNG 图片不完整")
    }
  }
}
