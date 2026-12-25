package app.kivio.agent

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFilePermissions
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONArray
import org.json.JSONObject

/** Only authenticated ciphertext reaches disk. The non-exportable key stays
 * in AndroidKeyStore. Losing the key never silently replaces the account list. */
internal class ChatGptStore(root:File,private val key:()->SecretKey=::androidKey){
  private val dir=File(root,"chatgpt-accounts")
  private val data=File(dir,"accounts.v1")
  private val aad="Kivio ChatGPT accounts v1".toByteArray()
  private val maxBytes=8*1024*1024

  // A separate short lock protects the directory. Login never holds either
  // lock while waiting for a browser. A rotating refresh has one writer even
  // across service instances and processes.
  fun <T> session(id:String,work:()->T):T {
    if(!accountId.matches(id))throw ChatGptAccounts.Failure("login")
    return locked(id,sessionLocks[id.hashCode() and 15],work)
  }
  private fun <T> locked(name:String,monitor:Any,work:()->T):T=synchronized(monitor){
    try{
      check(dir.isDirectory || dir.mkdirs() || dir.isDirectory)
      RandomAccessFile(File(dir,"$name.lock"),"rw").use{file->
        file.channel.lock().use{work()}
      }
    }catch(e:ChatGptAccounts.Failure){throw e}
    catch(_:Exception){throw ChatGptAccounts.Failure("storage")}
  }
  fun read():JSONObject=locked("directory",directoryLock){load()}
  fun <T> edit(work:(JSONObject)->T):T=locked("directory",directoryLock){
    val state=load()
    val result=work(state)
    write(state)
    result
  }

  private fun load():JSONObject{
    if(!data.exists())return JSONObject().put("accounts",JSONArray())
    require(data.length() in 29..maxBytes.toLong())
    val bytes=data.readBytes()
    val cipher=Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE,key(),GCMParameterSpec(128,bytes,0,12))
    cipher.updateAAD(aad)
    val decoded=cipher.doFinal(bytes,12,bytes.size-12)
    try {
      val value=JSONObject(String(decoded,Charsets.UTF_8))
      value.getJSONArray("accounts")
      require(value.optString("host").startsWith("urn:uuid:"))
      return value
    }finally{decoded.fill(0)}
  }
  private fun write(state:JSONObject){
    if(!state.has("host"))state.put("host","urn:uuid:"+UUID.randomUUID())
    val cipher=Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE,key())
    cipher.updateAAD(aad)
    check(cipher.iv.size==12)
    val clear=state.toString().toByteArray()
    val ciphertext=try{cipher.doFinal(clear)}finally{clear.fill(0)}
    check(ciphertext.size+12<=maxBytes)
    val temp=File.createTempFile(".accounts-",".tmp",dir)
    try{
      val path=temp.toPath()
      if("posix" in path.fileSystem.supportedFileAttributeViews())
        Files.setPosixFilePermissions(path,PosixFilePermissions.fromString("rw-------"))
      FileOutputStream(temp).use{out->
        out.write(cipher.iv)
        out.write(ciphertext)
        out.fd.sync()
      }
      Files.move(path,data.toPath(),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING)
    }finally{temp.delete()}
  }
  companion object {
    private const val ALIAS="app.kivio.chatgpt.accounts.v1"
    private val directoryLock=Any()
    private val sessionLocks=Array(16){Any()}
    private val accountId=Regex("chatgpt-[0-9a-f-]{36}")
    private fun androidKey():SecretKey {
      val store=KeyStore.getInstance("AndroidKeyStore").apply{load(null)}
      (store.getKey(ALIAS,null) as? SecretKey)?.let{return it}
      val generator=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore")
      generator.init(KeyGenParameterSpec.Builder(ALIAS,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
      return generator.generateKey()
    }
  }
}
