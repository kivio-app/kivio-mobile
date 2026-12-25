package app.kivio.agent

import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.*
import java.io.BufferedWriter
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.util.concurrent.Executors
import kotlin.concurrent.thread
import org.json.JSONObject

/** Only the user can type here. Never run a shell under the credentials UID. */
class ConsoleService : Service() {
  private external fun newPty(): Long
  private external fun resizePty(fd: Int, cols: Int, rows: Int)
  private external fun reapPty(child: Int)
  private var master: ParcelFileDescriptor? = null
  private var process: java.lang.Process? = null
  private var input: BufferedWriter? = null
  private var output: Messenger? = null
  private val writer = Executors.newSingleThreadExecutor()

  private fun emit(text: String, mode: String = "") {
    runCatching { output?.send(Message.obtain(null,1).apply {
      data = Bundle().apply { putString("chunk",text); putString("mode",mode) }
    }) }
  }

  private fun launch() {
    check(android.os.Process.myUid() % 100000 in 90000..99999)
    val pty = runCatching { System.loadLibrary("kivio_local"); newPty() }.getOrDefault(-1L)
    val stream: InputStream
    if (pty > 0) {
      val file = ParcelFileDescriptor.adoptFd(pty.toInt())
      master = file
      input = FileOutputStream(file.fileDescriptor).bufferedWriter()
      stream = FileInputStream(file.fileDescriptor)
      thread(name="console-wait") { reapPty((pty shr 32).toInt()) }
      emit("", "pty")
    } else {
      val builder = ProcessBuilder("/system/bin/sh", "-s").redirectErrorStream(true)
      builder.directory(java.io.File("/"))
      builder.environment().apply {
        clear()
        put("HOME","/")
        put("PATH","/system/bin")
        put("TERM","dumb")
      }
      val proc = builder.start()
      process = proc
      input = proc.outputStream.bufferedWriter()
      stream = proc.inputStream
      emit("设备仅支持逐行输入。请使用下方命令栏。\r\n","line")
    }
    thread(name="console-reader") {
      runCatching {
        stream.reader().use { reader ->
          val buf = CharArray(4096)
          while (true) {
            val n = reader.read(buf)
            if (n < 0) break
            emit(String(buf,0,n))
          }
        }
      }
      emit("\r\n[会话结束]\r\n","closed")
    }
  }

  private val channel = Messenger(Handler(Looper.getMainLooper()) { msg ->
    try {
      when (msg.what) {
        1 -> { output = msg.replyTo; launch() }
        2 -> {
          val data = msg.data.getString("command").orEmpty()
          writer.execute {
            runCatching {
              val line = if (master == null) data.replace('\r','\n') else data
              if (master == null) emit("$ " + line)
              input?.let { it.write(line); it.flush() }
            }.onFailure { emit("\r\n[无法写入，请重启]\r\n","closed") }
          }
        }
        3 -> master?.let {
          resizePty(it.fd,msg.arg1.coerceIn(10,500),msg.arg2.coerceIn(3,500))
        }
      }
    } catch (_: Exception) { emit("系统未允许启动隔离终端。\r\n","closed") }
    true
  })
  override fun onBind(intent: Intent): IBinder = channel.binder
  override fun onDestroy() {
    writer.shutdownNow()
    runCatching { master?.close() }
    process?.destroy()
    super.onDestroy()
  }
}

internal class ConsoleLink : ServiceConnection {
  @Volatile private var service: Messenger? = null
  private var owner: Context? = null
  private val output = StringBuffer()
  private var mode = "opening"
  private var receiver: Messenger? = null

  fun read(): String = synchronized(output) {
    val parts = JSONObject().put("mode",mode).put("chunk",output.toString()).toString()
    output.setLength(0)
    parts
  }
  @Synchronized fun open(c: Context) {
    close()
    synchronized(output) { output.setLength(0); mode = "opening" }
    val ctx = c.applicationContext
    check(ctx.bindService(Intent(ctx,ConsoleService::class.java),this,Context.BIND_AUTO_CREATE))
    owner = ctx
  }
  @Synchronized fun close() {
    owner?.let { runCatching { it.unbindService(this) } }
    owner = null
    receiver = null
    service = null
  }
  @Synchronized override fun onServiceConnected(name: ComponentName, binder: IBinder) {
    if (owner == null) return
    val port = Messenger(binder)
    service = port
    receiver = Messenger(Handler(Looper.getMainLooper()) { msg ->
      if (service === port) synchronized(output) {
        val next = msg.data.getString("mode").orEmpty()
        if (next.isNotBlank()) mode = next
        output.append(msg.data.getString("chunk").orEmpty())
        if (output.length > 65536) output.delete(0,output.length - 54000)
      }
      true
    })
    runCatching { port.send(Message.obtain(null,1).apply { replyTo=receiver }) }
      .onFailure { onServiceDisconnected(name) }
  }
  override fun onServiceDisconnected(name: ComponentName) {
    service = null
    synchronized(output) { mode="closed"; output.append("\r\n[终端已断开]\r\n") }
  }
  fun send(command: String) {
    require(command.length <= 4096)
    checkNotNull(service).send(Message.obtain(null,2).apply { data=Bundle().apply { putString("command", command) } })
  }
  fun resize(size: String) {
    val parts = size.split("x")
    if (parts.size != 2) return
    val cols = parts[0].toIntOrNull()?.takeIf { it in 1..1000 } ?: return
    val rows = parts[1].toIntOrNull()?.takeIf { it in 1..1000 } ?: return
    service?.send(Message.obtain(null,3,cols,rows))
  }
}
