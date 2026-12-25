import { openWindow, WindowContext } from './src/development/WindowContext'
import React, { useEffect, useLayoutEffect, useState } from 'react'
import { AppState, Linking, Platform } from 'react-native'
import { enableFreeze } from 'react-native-screens'
import { onPushUrl } from './modules/kivio-transport'

enableFreeze(true)
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context'
import NetInfo from '@react-native-community/netinfo'
import UI from './src/ui'
import { parseWorkspaceUrl } from './src/ui/filters'
import { parseQuickUrl } from './src/ui/quickAccess'
import { phoneSession } from './src/ui/phoneDrafts'
import { phone } from './modules/kivio-agent'
import type { LaunchTarget } from './src/ui'
import { library, mobile } from './src/core'
import { shortcutReturns } from './src/ui/appleShortcut'
import { appleDevice, activityPublisher, observeActivityLanguage, observeAppIntent, resolveActivity } from './src/system'
import { intentDrafts, voiceLaunch } from './src/ui/intentDrafts'

// Android may attach the replacement root before detaching its predecessor on a
// configuration change. Keep one session until the last React root has left.
let roots = 0
let stopping: ReturnType<typeof setTimeout> | undefined
let endPhoneSession: ReturnType<typeof setTimeout> | undefined

// Keep sockets warm across brief app switches (e.g. replying in chat or copying
// a code) while iOS background-task keepalive holds the network open.
const BACKGROUND_GRACE_MS = 25_000

export default function App({ kivioWindow }: { exp?: unknown; kivioWindow?: string } = {}) {
  const [frame] = useState(() => openWindow(kivioWindow))
  useLayoutEffect(() => frame.attach(), [frame])
  const [target, setTarget] = useState<LaunchTarget | undefined>(frame.initial)
  const [launchReady, ready] = useState(false)
  useEffect(() => {
    ++roots
    clearTimeout(stopping)
    clearTimeout(endPhoneSession)
    let live = true,
      foreground = AppState.currentState !== 'background',
      connected = true
    let suspendTimer: ReturnType<typeof setTimeout> | undefined
    let backgroundedAt: number | undefined
    const clearSuspendTimer = () => {
      if (suspendTimer !== undefined) {
        clearTimeout(suspendTimer)
        suspendTimer = undefined
      }
    }
    const publish = activityPublisher()
    let canPublish = false
    let incoming = 0
    const resolveUrl = async (url: string | null | undefined) => {
      if (!url || !live) return
      if (Platform.OS === 'ios' && shortcutReturns.receive(url, appleDevice.returnScheme)) return
      frame.cancel()
      const request = ++incoming
      const quick = parseQuickUrl(url, !!phone || (Platform.OS === 'ios' && appleDevice.returnScheme === 'kiviolocal'))
      if (quick) return setTarget({ quick })
      const workspace = parseWorkspaceUrl(url)
      if (workspace) return setTarget({ workspace })
      const next = await resolveActivity(url).catch(() => undefined)
      if (live && request === incoming && next) setTarget(next)
    }
    let resolving = Promise.resolve()
    const onUrl = (url: string | null | undefined) => (resolving = resolveUrl(url))
    const links = Linking.addEventListener('url', (e) => onUrl(e.url))
    const intents = observeAppIntent((raw) => {
      const action = (raw && typeof raw === 'object' && 'action' in raw && raw.action === 'schedule' &&
        'id' in raw && typeof raw.id === 'string' && /^[0-9a-f-]{36}$/i.test(raw.id))
        ? { scheduleId: raw.id }
        : voiceLaunch.open(raw) ?? intentDrafts.open(raw)
      if (!action || !live) return
      frame.cancel()
      ++incoming
      if ('voiceTicket' in action && voiceLaunch.deliver(action.voiceTicket)) return
      setTarget(action)
    })
    const push = Platform.OS === 'ios' ? onPushUrl(onUrl) : undefined
    void Linking.getInitialURL()
      .then(async (url) => {
        // Android reuses the old Activity intent on a configuration change.
        if (!incoming && !frame.recreated) void onUrl(url)
        // A newer native intent may have overtaken getInitialURL or a slow push lookup.
        let request: Promise<void>
        do {
          request = resolving
          await request
        } while (live && request !== resolving)
      })
      .catch(() => {})
      .finally(() => {
        if (!live) return
        ready(true)
        canPublish = true
        publish(mobile.snapshot())
      })
    const lifecycle = AppState.addEventListener('change', (v) => {
      library.foregrounded(v==='active')
      if (v === 'active') {
        const bgStart = backgroundedAt
        backgroundedAt = undefined
        const hadTimer = suspendTimer !== undefined
        clearSuspendTimer()
        if (!foreground) {
          foreground = true
          mobile.setActive(true, connected)
        } else if (hadTimer || bgStart !== undefined) {
          const elapsed = bgStart !== undefined ? Date.now() - bgStart : 0
          if (elapsed >= BACKGROUND_GRACE_MS) {
            // iOS froze the process before our JS grace timer could fire; force an
            // immediate clean reconnect instead of waiting on a dead socket timeout.
            mobile.setActive(false, connected)
            mobile.setActive(true, connected)
          } else {
            // Verify live sockets with a lightweight heartbeat without tearing down
            // healthy connections or flashing an offline state, and refresh the cloud
            // directory (debounced) so newly linked computers appear immediately.
            mobile.probe?.()
            void mobile.refreshDirectory?.().catch(() => {})
          }
        }
        if (canPublish) publish(mobile.snapshot(), true)
      } else if (v === 'background') {
        // Persist pending cache immediately in case the OS terminates us early,
        // then allow a short grace window before tearing down sockets.
        mobile.prepareBackground?.()
        if (backgroundedAt === undefined) backgroundedAt = Date.now()
        if (foreground && suspendTimer === undefined) {
          suspendTimer = setTimeout(() => {
            suspendTimer = undefined
            if (!live) return
            foreground = false
            mobile.setActive(false, connected)
          }, BACKGROUND_GRACE_MS)
        }
      }
      // Ignore transient iOS 'inactive' states (Control Center, Notification Center,
      // App Switcher, Face ID, Share Sheet) so connections stay uninterrupted.
    })
    // On Android the new root mounts between onPause and onResume. Do not
    // retire both working sockets for a transient background reading.
    if (!foreground && frame.recreated)
      suspendTimer = setTimeout(() => {
        suspendTimer = undefined
        if (live && !foreground) mobile.setActive(false, connected)
      }, 1250)
    const network = NetInfo.addEventListener((s) => {
      connected = s.isConnected !== false
      if (foreground || !connected || !suspendTimer) mobile.setActive(foreground, connected, s.type)
    })
    const off = mobile.subscribe(() => {
      if (canPublish) publish(mobile.snapshot())
    })
    const language = observeActivityLanguage(() => {
      if (canPublish) publish(mobile.snapshot(), true)
    })
    // Avoid opening sockets during a background launch before catalog restoration.
    if (!suspendTimer) mobile.setActive(foreground, connected)
    library.foregrounded(foreground)
    void library.start()
    void mobile.start().catch(() => {})
    return () => {
      live = false
      clearSuspendTimer()
      links.remove()
      push?.()
      intents?.()
      lifecycle.remove()
      network()
      off()
      language()
      roots -= 1
      if (!roots && phone) endPhoneSession = setTimeout(() => {
        if (!roots) phoneSession.close()
      }, 5000)
      if (!roots)
        stopping = setTimeout(() => {
          if (!roots) { library.stop(); mobile.stop() }
        }, kivioWindow ? 1250 : 250)
    }
  }, [])
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <WindowContext.Provider value={frame}>
        <UI target={target} launchReady={launchReady} />
      </WindowContext.Provider>
    </SafeAreaProvider>
  )
}
