package app.kivio.transport

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLException

class KivioTransportModule : Module() {
  private val io = Executors.newFixedThreadPool(10)
  private val storage = Executors.newSingleThreadExecutor()
  private val timer = ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true }
  private val files by lazy { PrivateFiles.shared(checkNotNull(appContext.reactContext).noBackupFilesDir) }
  private val wire = Wire()
  private val proxyLoaded = AtomicBoolean(false)
  private val push by lazy { UnifiedPush(checkNotNull(appContext.reactContext).applicationContext, files, wire) }
  private val accounts by lazy { Accounts(files, wire, ::close, ::detach) }
  private val sessions = ConcurrentHashMap<String, Stream>()
  private val keyLocks = ConcurrentHashMap<String, Any>()
  private val timerLock = Any()
  private var tickTask: ScheduledFuture<*>? = null
  private var pushTask: ScheduledFuture<*>? = null

  private fun ensureProxyLoaded() {
    if (proxyLoaded.compareAndSet(false, true)) {
      runCatching {
        files.loadProxy()?.let { raw ->
          wire.configureProxy(NetworkProxyConfig.from(JSONObject(raw)))
        }
      }
    }
  }

  private fun syncTimers() {
    synchronized(timerLock) {
      if (timer.isShutdown) return
      val hasSessions = sessions.isNotEmpty()
      if (hasSessions && tickTask == null) {
        tickTask = timer.scheduleAtFixedRate({
          if (sessions.isEmpty()) {
            syncTimers()
            return@scheduleAtFixedRate
          }
          for (stream in sessions.values) runCatching { stream.tick() }
        }, 5, 5, TimeUnit.SECONDS)
      } else if (!hasSessions && tickTask != null) {
        tickTask?.cancel(false)
        tickTask = null
      }
      val shouldRenewPush = UnifiedPush.foreground && hasSessions
      if (shouldRenewPush && pushTask == null) {
        pushTask = timer.scheduleWithFixedDelay({
          if (!UnifiedPush.foreground || sessions.isEmpty()) {
            syncTimers()
            return@scheduleWithFixedDelay
          }
          if (sessions.any { it.value.active }) {
            io.execute { runCatching { push.renewDue { id -> sessions[id]?.active == true } } }
          }
        }, 30, 30, TimeUnit.SECONDS)
      } else if (!shouldRenewPush && pushTask != null) {
        pushTask?.cancel(false)
        pushTask = null
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("KivioTransport")
    Events("frame")

    OnActivityEntersForeground {
      UnifiedPush.foreground = true
      syncTimers()
    }
    OnActivityEntersBackground {
      UnifiedPush.foreground = false
      syncTimers()
    }

    OnCreate { syncTimers() }

    AsyncFunction("request") { operation: String, raw: String, promise: Promise ->
      // Register generations in call order before dispatching to the I/O pool.
      val params = try {
        JSONObject(raw)
      } catch (_: Exception) {
        promise.resolve(json("error" to "INVALID").toString())
        return@AsyncFunction
      }
      val hostId = params.optString("id")
      val generation = params.optString("generation")
      val stream = when (operation) {
        "connect" -> {
          val next = Stream(hostId, generation, { sessions[it.hostId] === it }, ::ended, ::deliver)
          sessions.put(hostId, next)?.stop(notify = false)
          syncTimers()
          next
        }
        "disconnect" -> {
          sessions[hostId]?.takeIf { it.generation == generation }?.let {
            sessions.remove(hostId, it)
            it.stop(notify = false)
          }
          syncTimers()
          null
        }
        "remove" -> { close(hostId); null }
        else -> sessions[hostId]?.takeIf { it.generation == generation }
      }
      val queue = if (operation in listOf("read", "write", "removeFile", "catalog", "networkProxyGet", "networkProxySet", "ack", "subscribe", "workspaceWatch", "checkConnection")) storage else io
      queue.execute {
        val response = try {
          val value = execute(operation, params, stream)
          if (value is RawJson) json("raw" to value.text) else json("value" to if (value == Unit) null else value)
        } catch (exception: Exception) {
          if (operation == "connect" && stream != null) {
            sessions.remove(hostId, stream)
            stream.stop(notify = false)
            syncTimers()
          }
          val reason = when (exception) {
            is Failure -> exception.code
            is SSLException -> "HTTPS"
            is IOException -> if (operation in listOf("read", "write", "removeFile", "catalog")) "STORAGE" else "NETWORK"
            is android.system.ErrnoException -> "STORAGE"
            else -> "INVALID"
          }
          val failure = exception as? Failure
          json("error" to reason, "status" to (failure?.status ?: 0)).also { obj ->
            failure?.retryAfter?.takeIf { it > 0 }?.let { obj.put("retryAfter", it) }
          }
        }
        promise.resolve(response.toString())
      }
    }

    OnDestroy {
      synchronized(timerLock) {
        tickTask?.cancel(false)
        pushTask?.cancel(false)
        tickTask = null
        pushTask = null
      }
      timer.shutdownNow()
      sessions.keys.toList().forEach(::close)
      wire.close()
      storage.shutdown()
      io.shutdownNow()
    }
  }

  private fun execute(action: String, params: JSONObject, stream: Stream?): Any? {
    fun base() = secureBase(params.text("base"))
    fun resume() = if (params.has("resumeFrom")) params.getLong("resumeFrom").also { if (it < 0) fail("INVALID") } else null
    if (action !in setOf("read", "write", "removeFile")) ensureProxyLoaded()
    when (action) {
      "read" -> return files.load(params.text("key"))
      "write" -> return files.save(params.text("key"), params.getString("value"))
      "removeFile" -> return files.save(params.text("key"), null)
      "catalog" -> return files.vault().catalog()
      "networkProxyGet" -> return wire.currentProxy().toJson()
      "networkProxySet" -> {
        val next = NetworkProxyConfig.from(params)
        files.saveProxy(next.toJson().toString())
        wire.configureProxy(next)
        sessions.values.toList().forEach { it.stop() }
        return next.toJson()
      }
      "networkProxyTest" -> {
        val candidate = NetworkProxyConfig.from(params)
        val explicit = (params.opt("target") as? String)?.trim().orEmpty()
        val probeSuffix = if (params.optString("targetKind") == "direct") "/api/v1/descriptor" else "/api/v1/status"
        val target = when {
          explicit.isNotEmpty() -> secureBase(explicit) + probeSuffix
          else -> {
            val relay = runCatching { files.vault().optJSONObject("link")?.optString("relay") }.getOrNull()
            val clean = relay?.let { runCatching { secureBase(it) }.getOrNull() }
            (clean ?: "https://link.kivio-desktop.xyz") + "/api/v1/status"
          }
        }
        return json("latencyMs" to wire.testProxy(candidate, target))
      }
      "fetchPreview" -> return wire.fetchPreview(base(), params.text("path"))
      "discoverLanHosts" -> {
        val ctx = checkNotNull(appContext.reactContext).applicationContext
        val timeout = params.optLong("timeoutMs", 1600L)
        return LanDiscovery.discover(ctx, timeout)
      }
      "verificationCode" -> return files.vault().host(params.text("id")).key().verificationCode
      "pushState" -> return push.state()
      "enablePush" -> {
        if (sessions[params.text("id")]?.active != true) fail("NETWORK")
        return push.enable(params)
      }
      "disablePush" -> return push.disable(params.text("id"))
      "resolvePush" -> return push.resolve(params.text("ref"))
      "refreshLink" -> return accounts.discover()
      "linkStatus" -> return accounts.status(base())
      "startDeviceAuth" -> return accounts.start(base())
      "pollDeviceAuth" -> return accounts.poll(params.text("id"))
      "cancelDeviceAuth" -> return accounts.cancel(params.text("id"))
      "login" -> return accounts.login(base(), params.text("email"), params.text("password"))
      "logout" -> return accounts.logout()
      "probe" -> return wire.probe(base())
      "pair" -> return pair(base(), params.text("code"), params.text("expectedEnvironmentId"))
      "remove" -> return remove(params.text("id"), params.getBoolean("revoke"))
      "disconnect" -> return Unit
    }
    if (stream == null) fail("STALE")
    stream.checkCurrent()
    when (action) {
      "connect" -> return connect(stream)
      "checkConnection" -> return stream.tick(checkRoute = true)
      "subscribe" -> return stream.subscribe(resume(), params.optBoolean("includeAll"))
      "workspaceWatch" -> return stream.watch(params)
      "ack" -> return stream.ack(params.getLong("sequence"))
      "shell" -> {
        val query = listOfNotNull(resume()?.let { "resumeFrom=$it" },
          if (params.optBoolean("includeAll")) "omitOlderSettled=false" else null)
        return authorized(stream, "/api/v1/shell" + if (query.isEmpty()) "" else query.joinToString("&", "?"))
      }
      "rpc" -> {
        val body = json("cmd" to params.text("cmd"), "args" to params.getJSONObject("args"))
        if (params.has("commandId")) body.put("commandId", params.text("commandId"))
        return authorized(stream, "/api/v1/rpc", body)
      }
      else -> fail("INVALID")
    }
  }

  private fun deliver(hostId: String, generation: String, text: String) {
    sendEvent("frame", mapOf("id" to hostId, "generation" to generation, "frame" to text))
  }

  private fun close(hostId: String) {
    sessions.remove(hostId)?.stop(notify = false)
    syncTimers()
  }

  private fun ended(stream: Stream, revoked: Boolean) {
    if (!sessions.remove(stream.hostId, stream)) return
    syncTimers()
    if (revoked) runCatching { forget(stream.hostId) }
    val event = if (revoked) "session_revoked" else "disconnected"
    deliver(stream.hostId, stream.generation, json("type" to event).toString())
  }

  private fun pair(base: String, code: String, expected: String): JSONObject {
    // Browser master tokens must never be exchanged as phone pairings.
    if (!code.trim().matches(Regex("[A-Za-z0-9_-]{16}([A-Za-z0-9_-]{8})?"))) fail("PAIRING")
    val descriptor = wire.probe(base, expected)
    val temp = json("hosts" to JSONObject())
    val host = temp.newHost("direct", base, expected, descriptor.text("label"))
    host.put("platform", descriptor.getJSONObject("platform"))
    host.put("grant", wire.issue(base, host.key(), code.trim()))
    val pin = wire.hostKey(host)
    return files.update { vault ->
      vault.bindIdentity(host, pin)
      for (old in vault.hosts().records()) {
        if (!old.isLink() && old.text("environmentId") == expected && old.text("base") == base) {
          close(old.text("id"))
          vault.hosts().remove(old.text("id"))
        }
      }
      vault.hosts().put(host.text("id"), host)
      host.publicHost()
    }
  }

  private fun detach(host: JSONObject) {
    push.detach(host)
    if (host.has("push")) {
      val account = files.vault().optJSONObject("link")
      io.execute { runCatching { push.retire(host, account) } }
    }
  }

  private fun forget(hostId: String): JSONObject {
    close(hostId)
    return files.update { vault ->
      val host = vault.host(hostId)
      if (host.isLink()) {
        vault.getJSONObject("link").getJSONObject("ignored").put(host.text("environmentId"), true)
      }
      vault.hosts().remove(hostId)
      detach(host)
      host
    }
  }

  private fun remove(hostId: String, revoke: Boolean): Boolean {
    val old = forget(hostId)
    if (!revoke) return false
    return runCatching {
      val grant = old.getJSONObject("grant")
      val result = wire.request(old.text("base"), "/api/v1/auth/logout", JSONObject(), old.key(), grant.text("access"))
      JSONObject(result.text).opt("ok") == true
    }.getOrDefault(false)
  }

  private fun fresh(stream: Stream, force: Boolean = false): JSONObject {
    return synchronized(keyLocks.getOrPut(stream.hostId) { Any() }) {
      val host = files.vault().host(stream.hostId)
      stream.checkCurrent()
      val old = host.optJSONObject("grant")
      if (!force && old != null && old.getLong("expires") > System.currentTimeMillis() + 120000) return host
      val next = try {
        if (host.isLink()) accounts.grant(host, stream::checkCurrent)
        else wire.issue(host.text("base"), host.key(), host.getJSONObject("grant").text("access"), renew = true)
      } catch (e: Failure) {
        stream.checkCurrent()
        if (e.code == "REVOKED" || e.code == "SESSION" && !host.isLink()) {
          if (stream.active) stream.stop(revoked = true) else forget(stream.hostId)
          fail("REVOKED", e.status)
        }
        throw e
      }
      if (!host.isLink() && old?.text("sessionId") != next.text("sessionId")) fail("MISMATCH")
      // A direct renewal can rotate the bearer even if the caller leaves the
      // screen. Keep the rotation only in the matching authorization record.
      val updated = files.update { latest ->
        val current = latest.host(stream.hostId)
        if (current.key().thumbprint != host.key().thumbprint) fail("STALE")
        current.put("grant", next)
      }
      stream.checkCurrent()
      if (stream.active && (old?.optString("sessionId") != next.text("sessionId") ||
        old.optJSONArray("scopes")?.toString() != next.getJSONArray("scopes").toString())) {
        // Link grants are new sessions. Require another verified hello first.
        stream.stop()
        fail("STALE")
      }
      updated
    }
  }

  private fun connect(stream: Stream): JSONObject {
    val row = files.vault().host(stream.hostId)
    val base = row.text("base")
    val descriptor = wire.probe(base, row.text("environmentId"))
    var host = fresh(stream)
    val ticket = try {
      requestTicket(host, stream)
    } catch (error: Failure) {
      // An early 401 can be clock drift or sleep. Only a failed signed
      // renewal establishes that the direct authorization has ended.
      if (error.code != "SESSION") throw error
      host = fresh(stream, force = true)
      requestTicket(host, stream)
    }
    val pin = wire.hostKey(host, stream::checkCurrent)
    val grant = host.getJSONObject("grant")
    val subject = host.key().thumbprint
    files.update { latest ->
      stream.checkCurrent()
      val entry = latest.host(stream.hostId)
      if (entry.key().thumbprint != subject ||
        entry.getJSONObject("grant").text("sessionId") != grant.text("sessionId")) fail("STALE")
      latest.bindIdentity(entry, pin)
      entry.put("platform", descriptor.getJSONObject("platform"))
      if (!entry.isLink()) entry.put("label", descriptor.text("label"))
      Unit
    }
    if (pin != null) descriptor.put("hostKeyId", pin)
    descriptor.put("subjectId", subject)
    stream.open(wire.webSocketFactory(base), host, ticket)
    stream.scheduleRenewal(timer, grant.getLong("expires"), ::renew)
    stream.checkCurrent()
    push.relay.configure(host, descriptor.getJSONObject("capabilities"))
    stream.checkCurrent()
    if (host.has("push")) io.execute {
      runCatching {
        stream.checkCurrent()
        if (descriptor.getJSONObject("capabilities").opt("unifiedPush") == true) push.verify(host)
        else push.disable(stream.hostId, host.getJSONObject("push").text("token"))
      }
    }
    return descriptor.put("scopes", grant.getJSONArray("scopes")).put("workspaceWatch", stream.workspaceWatch)
  }

  private fun renew(stream: Stream) {
    if (sessions[stream.hostId] !== stream) return
    io.execute {
      try {
        val updated = fresh(stream)
        stream.scheduleRenewal(timer, updated.getJSONObject("grant").getLong("expires"), ::renew)
      } catch (e: Exception) {
        stream.stop(revoked = (e as? Failure)?.code == "REVOKED")
      }
    }
  }

  private fun requestTicket(host: JSONObject, stream: Stream): String {
    val token = host.getJSONObject("grant").text("access")
    val response = wire.request(host.text("base"), "/api/v1/auth/ws-ticket", JSONObject(),
      host.key(), token, current = stream::checkCurrent)
    return JSONObject(response.text).text("ticket")
  }

  private fun authorized(stream: Stream, path: String, body: JSONObject? = null): RawJson {
    if (!stream.active) fail("STALE")
    val host = fresh(stream)
    val grant = host.getJSONObject("grant")
    try {
      return wire.request(host.text("base"), path, body, host.key(), grant.text("access"),
        binary = body != null, current = stream::checkCurrent)
    } catch (e: Failure) {
      if (e.code == "SESSION" || e.code == "REVOKED") {
        stream.checkCurrent()
        val current = files.vault().host(stream.hostId).getJSONObject("grant")
        if (current.text("access") == grant.text("access")) {
          if (e.code == "SESSION") {
            // Never replay the failed RPC. Reconnect with a fresh grant, then
            // let the original subject reconcile any outstanding command.
            files.update { latest ->
              val saved = latest.host(stream.hostId).getJSONObject("grant")
              if (saved.text("access") == grant.text("access")) saved.put("expires", 0)
            }
            stream.stop()
          } else {
            stream.stop(revoked = true)
            fail("REVOKED", e.status)
          }
        }
      }
      throw e
    }
  }
}
