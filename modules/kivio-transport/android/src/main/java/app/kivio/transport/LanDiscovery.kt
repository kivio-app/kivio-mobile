package app.kivio.transport

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import org.json.JSONArray
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Discovers Kivio hosts advertised on the local Wi-Fi via `_kivio._tcp.` NSD/mDNS.
 * Reads only public identity TXT metadata (`env_id`, `label`, `os`, `machine`, `version`, `ts_https`).
 */
internal object LanDiscovery {
  private const val SERVICE_TYPE = "_kivio._tcp."

  @Suppress("DEPRECATION")
  fun discover(context: Context, timeoutMs: Long = 1600L): JSONArray {
    val clamped = timeoutMs.coerceIn(500L, 5000L)
    val nsd = context.getSystemService(Context.NSD_SERVICE) as? NsdManager ?: return JSONArray()
    val found = ConcurrentHashMap<String, JSONObject>()
    val startLatch = CountDownLatch(1)
    val resolveLock = Any()

    val listener = object : NsdManager.DiscoveryListener {
      override fun onStartDiscoveryFailed(serviceType: String?, errorCode: Int) {
        startLatch.countDown()
      }

      override fun onStopDiscoveryFailed(serviceType: String?, errorCode: Int) = Unit

      override fun onDiscoveryStarted(regType: String?) {
        startLatch.countDown()
      }

      override fun onDiscoveryStopped(serviceType: String?) = Unit

      override fun onServiceLost(serviceInfo: NsdServiceInfo?) = Unit

      override fun onServiceFound(serviceInfo: NsdServiceInfo?) {
        val info = serviceInfo ?: return
        synchronized(resolveLock) {
          runCatching {
            nsd.resolveService(info, object : NsdManager.ResolveListener {
              override fun onResolveFailed(si: NsdServiceInfo?, errorCode: Int) = Unit

              override fun onServiceResolved(resolved: NsdServiceInfo?) {
                val r = resolved ?: return
                val attrs = r.attributes ?: emptyMap()
                fun txt(key: String): String =
                  attrs[key]?.let { String(it, StandardCharsets.UTF_8).trim() }.orEmpty()

                val serviceName = r.serviceName?.trim().orEmpty()
                val envId = txt("env_id")
                val key = envId.ifEmpty { serviceName }
                if (key.isEmpty()) return

                val label = txt("label").ifEmpty { serviceName.ifEmpty { key } }
                val tsRaw = txt("ts_https").trimEnd('/')
                val tsHttps = if (tsRaw.startsWith("https://")) tsRaw else ""
                val hostAddr = r.host?.hostAddress?.trim().orEmpty()
                val port = r.port

                val obj = JSONObject()
                  .put("environmentId", envId.ifEmpty { key })
                  .put("label", label)
                  .put("source", if (tsHttps.isNotEmpty()) "lan+tailscale" else "lan")
                if (tsHttps.isNotEmpty()) obj.put("tailscaleHttpsUrl", tsHttps)
                if (hostAddr.isNotEmpty() && port > 0) obj.put("lanAddress", "http://$hostAddr:$port")
                txt("os").takeIf { it.isNotEmpty() }?.let { obj.put("os", it) }
                txt("machine").takeIf { it.isNotEmpty() }?.let { obj.put("machine", it) }
                txt("version").takeIf { it.isNotEmpty() }?.let { obj.put("version", it) }
                found[key] = obj
              }
            })
          }
        }
      }
    }

    try {
      nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
      startLatch.await(400L, TimeUnit.MILLISECONDS)
      Thread.sleep(clamped)
    } catch (_: Throwable) {
      // Return whatever hosts were discovered before interruption.
    } finally {
      runCatching { nsd.stopServiceDiscovery(listener) }
    }

    val sorted = found.values.sortedWith(
      compareByDescending<JSONObject> { it.optString("tailscaleHttpsUrl").isNotEmpty() }
        .thenBy { it.optString("label").lowercase() }
    )
    val result = JSONArray()
    for (item in sorted) result.put(item)
    return result
  }
}
