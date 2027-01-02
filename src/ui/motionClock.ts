import { useContext, useEffect, useState, useSyncExternalStore } from 'react'
import { AppState, type AppStateStatus } from 'react-native'
import { NavigationContext } from '@react-navigation/native'

// Single shared AppState subscription across the entire app so dozens of
// mounted chat rows / orbs / shimmer labels never register N native listeners.
let appActive = AppState.currentState === 'active'
const appListeners = new Set<() => void>()
let appSub: { remove(): void } | null = null

function handleAppState(next: AppStateStatus) {
  const active = next === 'active'
  if (active === appActive) return
  appActive = active
  appListeners.forEach((listener) => listener())
  syncClockTimer()
}

function subscribeAppActive(listener: () => void) {
  appListeners.add(listener)
  if (!appSub) {
    appActive = AppState.currentState === 'active'
    appSub = AppState.addEventListener('change', handleAppState)
  }
  return () => {
    appListeners.delete(listener)
    if (appListeners.size === 0 && clockListeners.size === 0 && appSub) {
      appSub.remove()
      appSub = null
    }
  }
}

function getAppActiveSnapshot() {
  return appActive
}

const noopSubscribe = () => () => {}
const alwaysFalse = () => false

/**
 * Returns true while the host app is in the foreground (`active`).
 * Pass `enabled = false` to skip subscribing entirely (zero overhead).
 */
export function useAppActive(enabled = true): boolean {
  return useSyncExternalStore(
    enabled ? subscribeAppActive : noopSubscribe,
    enabled ? getAppActiveSnapshot : alwaysFalse,
    alwaysFalse,
  )
}

// Single shared 1-second aligned clock for all elapsed timers (`useElapsed`).
// Automatically pauses when 0 subscribers are active or when the app backgrounds.
let clockNow = Date.now()
const clockListeners = new Set<() => void>()
let clockTimer: ReturnType<typeof setInterval> | null = null

function syncClockTimer() {
  const shouldRun = clockListeners.size > 0 && appActive
  if (shouldRun && !clockTimer) {
    clockNow = Date.now()
    clockTimer = setInterval(() => {
      clockNow = Date.now()
      clockListeners.forEach((listener) => listener())
    }, 1000)
  } else if (!shouldRun && clockTimer) {
    clearInterval(clockTimer)
    clockTimer = null
  }
}

function subscribeClock(listener: () => void) {
  clockListeners.add(listener)
  if (!appSub) {
    appActive = AppState.currentState === 'active'
    appSub = AppState.addEventListener('change', handleAppState)
  }
  syncClockTimer()
  return () => {
    clockListeners.delete(listener)
    syncClockTimer()
    if (appListeners.size === 0 && clockListeners.size === 0 && appSub) {
      appSub.remove()
      appSub = null
    }
  }
}

function getClockSnapshot() {
  return clockNow
}

const zeroSnapshot = () => 0

/**
 * Shared 1-second timestamp tick that pauses cleanly when inactive or backgrounded.
 */
export function useSecondClock(active: boolean): number {
  return useSyncExternalStore(
    active ? subscribeClock : noopSubscribe,
    active ? getClockSnapshot : zeroSnapshot,
    zeroSnapshot,
  )
}

/**
 * Safe screen-focus tracker that registers zero navigation listeners when
 * `enabled` is false (e.g. historical non-streaming chat rows) and falls back
 * gracefully if ever rendered outside a NavigationContainer.
 */
export function useScreenFocused(enabled = true): boolean {
  const nav = useContext(NavigationContext)
  const [focused, setFocused] = useState(() => (enabled && nav ? nav.isFocused() : true))

  useEffect(() => {
    if (!enabled || !nav) return
    setFocused(nav.isFocused())
    const unsubFocus = nav.addListener('focus', () => setFocused(true))
    const unsubBlur = nav.addListener('blur', () => setFocused(false))
    return () => {
      unsubFocus()
      unsubBlur()
    }
  }, [enabled, nav])

  return enabled ? (nav ? focused : true) : false
}

export function formatElapsed(ms: number) {
  const secs = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(secs / 60)
  const s = secs % 60
  if (m >= 60) {
    const h = Math.floor(m / 60)
    return `${h}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  return `${m}:${String(s).padStart(2, '0')}`
}

export function useElapsedMillis(since?: number, active = true) {
  const enabled = Boolean(active && since && since > 0)
  const focused = useScreenFocused(enabled)
  const now = useSecondClock(enabled && focused)
  if (!enabled || !since) return undefined
  const current = now > 0 ? now : Date.now()
  return Math.max(0, current - since)
}

export function useElapsed(since?: number, active = true) {
  const ms = useElapsedMillis(since, active)
  return ms == null ? undefined : formatElapsed(ms)
}
