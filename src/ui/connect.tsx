import { corners } from './corners'
import { LanguageMenu } from './languageMenu'
import { legacyLanAddress, parseLanPairing } from '../../modules/kivio-transport/nearby'
import { useLibrary } from './libraryBrowser'
import { usePrompt } from './prompts'
import { routesOf, sameDevice } from '../core/devices'
import { retryAfterSeconds } from '../core/decode'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useFocusEffect, useIsFocused } from '@react-navigation/native'
import { usePageBack } from './usePageBack'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  Animated,
  AppState,
  Easing,
  I18nManager,
  Keyboard,
  Linking,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { CameraView, useCameraPermissions } from 'expo-camera'
import {
  Bell,
  ChartNoAxesColumn,
  ChevronRight,
  CircleAlert,
  Clock3,
  Copy,
  ExternalLink,
  Globe,
  Inbox,
  Link2,
  LogOut,
  Monitor,
  QrCode,
  RefreshCw,
  ScanQrCode,
  ScanText,
  ShieldCheck,
  ShieldOff,
  Unlink,
} from 'lucide-react-native'
import { FocusablePressable as Pressable } from './gestures'
import {
  defaultLink,
  getNetworkProxy,
  parsePairingUrl,
  setNetworkProxy,
  testNetworkProxy,
  transport,
  type DeviceAuth,
  type NetworkProxyConfig,
  type NetworkProxyMode,
} from '../../modules/kivio-transport'
import {
  DEFAULT_NETWORK_PROXY,
  formatProxySummary,
  isProxyAddressValid,
  normalizeProxyConfig,
  shouldBypassProxy,
} from '../core/networkProxy'
import { stage } from '../stage'
import { mobile, type Host } from '../core'
import { afterRemovingRoute, defaultPlace } from './phonePlaces'
import { platform } from './catalog'
import { BottomSyncPill, ShimmerLabel, ThinkingOrb, useMotionActive } from './chatLoading'
import { formatElapsed, useSecondClock } from './motionClock'
import { GitHubMark, GoogleMark } from './glyphs'
import { ApprovalSteps, CopyCodeButton } from './welcome'
import { useConnectionRefresh } from './firstConnection'
import { linkDiagnostic } from './linkStatus'
import { usePhoneSwitch } from './phoneContext'
import { httpsAddress, isTailscaleHttpsAddress, previousPairStep, type PairStep } from './pairingSteps'
import { PushControls } from './push'
import { disableNotifications, notificationState, requestNotifications } from '../system'
import {
  Button,
  EASE_OUT,
  Field,
  Header,
  Row,
  Section,
  Segments,
  SurfaceCard,
  Toggle,
  Txt,
  styles,
  touch,
  useKit,
  useLayoutMetrics,
  usePress,
  useScalePress,
  useTabReselect,
  type Translate,
} from './kit'
import {
  ConnectionStatus,
  deviceStatus,
  join,
  machine,
  pairingInstructions,
  problem,
  stamp,
  useAction,
  useDirectory,
  useFlow,
  useLoad,
} from './flow'

const layout = StyleSheet.create({
  form: {
    width: '100%',
    maxWidth: 540,
    alignSelf: 'center',
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 32,
    gap: 16,
  },
  settings: { width: '100%', maxWidth: 640, alignSelf: 'center', paddingBottom: 96 },
  panel: { padding: 16, borderRadius: corners.card, gap: 12 },
  group: { paddingHorizontal: 20, gap: 12 },
  cluster: { gap: 10 },
  fact: { gap: 3 },
})

function FormDivider({ label }: { label: string }) {
  const { c } = useKit()
  const rule = { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: c.border }
  return (
    <View style={[styles.row, { gap: 12, marginVertical: 4 }]}>
      <View style={rule} />
      <Txt kind="meta" style={{ maxWidth: '80%', textAlign: 'center' }}>
        {label}
      </Txt>
      <View style={rule} />
    </View>
  )
}

function Issue({ message }: { message: string }) {
  const { c } = useKit()
  return (
    <View
      style={[
        styles.row,
        {
          alignItems: 'flex-start',
          backgroundColor: c.dangerSoft,
          borderRadius: corners.field,
          padding: 12,
          gap: 8,
        },
      ]}
    >
      <CircleAlert size={16} strokeWidth={1.85} color={c.danger} style={{ marginTop: 1 }} />
      <Txt
        kind="meta"
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={{ color: c.danger, flex: 1 }}
      >
        {message}
      </Txt>
    </View>
  )
}

function DeviceIdentity({ address, id }: { address: string; id: string }) {
  const { c, t } = useKit()
  return (
    <>
      <View style={layout.fact}>
        <Txt kind="meta">{t('连接地址', 'Address')}</Txt>
        <Txt selectable style={{ fontWeight: '500' }}>
          {address}
        </Txt>
      </View>
      <View style={layout.fact}>
        <Txt kind="meta">{t('设备标识', 'Device ID')}</Txt>
        <Txt kind="mono" selectable style={{ color: c.secondary }}>
          {id}
        </Txt>
      </View>
    </>
  )
}

function useFormBack(active: boolean, onBack: () => void) {
  usePageBack(active, () => {
    onBack()
    return true
  })
}

export function Pair({ fromPhone = false, scanNow = false }: { fromPhone?: boolean; scanNow?: boolean }) {
  const switchToPhone = usePhoneSwitch()
  const returnToPhone = fromPhone ? switchToPhone : null
  const { t, c, reduceMotion } = useKit()
  const flow = useFlow()
  const { change, settings } = useKit()
  const refreshConnection = useConnectionRefresh()
  const [permission, request, checkPermission] = useCameraPermissions()
  const [step, show] = useState<PairStep>({ kind: 'choose' })
  const [error, fail] = useState('')
  const [edited, checkAddress] = useState(false)
  const { run, busy } = useAction()
  const stepId = useRef(0)
  const id = stepId.current
  const scroll = useRef<React.ElementRef<typeof ScrollView>>(null)
  const denied = permission?.status === 'denied'
  const needsSettings = denied && !permission.canAskAgain
  const visible = useIsFocused()
  const move = useCallback((next: PairStep, message = '') => {
    stepId.current++
    Keyboard.dismiss()
    fail(message)
    checkAddress(false)
    show(next)
  }, [])
  const back = useCallback(() => {
    const previous = previousPairStep(step)
    if (previous) move(previous)
    else if (returnToPhone) returnToPhone()
    else flow.back()
  }, [step, flow, move, returnToPhone])
  useFormBack(step.kind !== 'choose' || !!returnToPhone, back)
  const [stepEnter] = useState(() => new Animated.Value(1))
  const firstStep = useRef(true)
  const [scanPulse] = useState(() => new Animated.Value(1))
  const [scanSweep] = useState(() => new Animated.Value(0))
  const scanActive = useMotionActive(step.kind === 'scan')
  const [cutoutHeight, setCutoutHeight] = useState(220)
  useEffect(() => {
    scroll.current?.scrollTo({ y: 0, animated: false })
    if (firstStep.current) {
      firstStep.current = false
      return
    }
    if (reduceMotion) {
      stepEnter.setValue(1)
      return
    }
    stepEnter.setValue(0)
    Animated.timing(stepEnter, {
      toValue: 1,
      duration: 180,
      easing: EASE_OUT,
      useNativeDriver: true,
      isInteraction: false,
    }).start()
  }, [step.kind, reduceMotion, stepEnter])
  useEffect(() => {
    if (!scanActive) {
      scanPulse.setValue(1)
      scanSweep.setValue(0)
      return
    }
    scanPulse.setValue(0.75)
    scanSweep.setValue(0)
    const pulseLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(scanPulse, {
          toValue: 1,
          duration: 1200,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(scanPulse, {
          toValue: 0.75,
          duration: 1200,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
      ]),
    )
    const sweepLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(scanSweep, {
          toValue: 1,
          duration: 1850,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(scanSweep, {
          toValue: 0,
          duration: 1850,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
      ]),
    )
    pulseLoop.start()
    sweepLoop.start()
    return () => {
      pulseLoop.stop()
      sweepLoop.stop()
    }
  }, [scanActive, scanPulse, scanSweep])
  useEffect(() => {
    if (!visible || permission?.canAskAgain !== false) return
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void checkPermission().catch(() => {})
    })
    return () => sub.remove()
  }, [visible, permission?.canAskAgain, checkPermission])

  function receive({ data }: { data: string }) {
    if (id !== stepId.current || !flow.isVisible()) return
    try {
      if (Platform.OS === 'android') {
        const qr = parseLanPairing(data)
        if (qr) return move({ kind: 'lan', address: qr.base, code: qr.code, lan: qr.lan })
        if (legacyLanAddress(data) || /^http:/i.test(data.trim()))
          return move(
            { kind: 'choose' },
            t(
              '手机不支持这个 HTTP 网页访问码。请改扫 HTTPS 配对码，或在两端登录同一 Kivio Link 账号。',
              'This HTTP code is for web access. Scan an HTTPS pairing code or sign in to the same Kivio Link account on both devices.',
            ),
          )
        if (/^kivio-lan:/i.test(data.trim()))
          return move(
            { kind: 'choose' },
            t('直连码不完整，请重新扫码。', 'Incomplete Kivio Direct code. Please scan again.'),
          )
      }
      const parsed = parsePairingUrl(data)
      move({
        kind: 'review',
        address: parsed.base,
        code: parsed.code,
        tlsFingerprint: parsed.tlsFingerprint,
      })
    } catch (e) {
      move({ kind: 'choose' }, problem(e, t))
    }
  }
  const failHere = (message: string) => {
    if (id === stepId.current) fail(message)
  }
  const openCamera = () =>
    run(async () => {
      fail('')
      if (needsSettings) return Linking.openSettings()
      const access = permission?.granted ? permission : await request()
      if (id !== stepId.current || !flow.isVisible()) return
      if (access.granted) move({ kind: 'scan' })
      else if (step.kind !== 'choose') move({ kind: 'choose' })
    }, failHere)
  // Only an explicit Scan action may open the camera. Returning to this
  // screen, leaving Settings or a failed scan must not restart it in a loop.
  const initialCamera = useRef(scanNow)
  useEffect(() => {
    if (!initialCamera.current || !visible || !permission || step.kind !== 'choose') return
    initialCamera.current = false
    if (permission.granted) move({ kind: 'scan' })
    else if (permission.status === 'undetermined' || permission.canAskAgain) void openCamera()
  }, [visible, permission, step.kind, move, openCamera])
  const manual = () => move({ kind: 'manual', address: '' })
  // A signed-in workspace is never replaced on the basis of an advertisement.
  // This read checks only the descriptor against the environment in the QR.
  useEffect(() => {
    if (step.kind !== 'lan' || !visible) return
    let active = true
    transport.probe(step.address, step.lan).then(
      (target) => {
        if (active && id === stepId.current) move({ ...step, kind: 'confirm', target, scanned: true })
      },
      (e) => {
        if (active && id === stepId.current) move({ kind: 'choose' }, problem(e, t))
      },
    )
    return () => {
      active = false
    }
  }, [step, visible, id, move, t])
  function verify() {
    if (step.kind !== 'manual' && step.kind !== 'review') return
    Keyboard.dismiss()
    checkAddress(true)
    if (
      step.kind === 'manual' &&
      (step.address.includes('#') ||
        (Platform.OS === 'android' && /^(?:kivio-lan|http):/i.test(step.address.trim())))
    ) {
      receive({ data: step.address })
      return
    }
    const address = httpsAddress(step.address)
    if (!address) return
    const tlsFingerprint = step.kind === 'review' ? step.tlsFingerprint : undefined
    void run(async () => {
      fail('')
      const target = await transport.probe(address, tlsFingerprint)
      if (id !== stepId.current) return
      move({
        kind: 'confirm',
        address,
        target,
        code: step.kind === 'review' ? step.code : '',
        scanned: step.kind === 'review',
        tlsFingerprint,
      })
    }, failHere)
  }
  function submit() {
    if (step.kind !== 'confirm' || !step.code.trim()) return
    void run(
      async () => {
        Keyboard.dismiss()
        fail('')
        const paired = await transport.pair(
          step.address,
          step.code.trim(),
          step.target.environmentId,
          step.lan ?? step.tlsFingerprint,
        )
        // Commit the new registration even if the user left while it was in flight.
        // Refresh errors must not ask the user to spend the single-use QR again.
        let discoveryError = ''
        try {
          await refreshConnection(paired)
        } catch (e) {
          discoveryError = problem(e, t)
        }
        if (id !== stepId.current || !flow.isVisible()) return
        const host = mobile
          .snapshot()
          .hosts.find(
            (h) =>
              h.key === paired.id ||
              (h.environmentId === paired.environmentId &&
                !!paired.hostKeyId &&
                h.hostKeyId === paired.hostKeyId),
          )
        if (
          host &&
          returnToPhone &&
          settings.workspace &&
          settings.workspace.environment !== host.environmentId
        ) {
          change({ workspace: defaultPlace([host]) })
        }
        move({ kind: 'choose' }, discoveryError)
        if (discoveryError && !host) return
        if (returnToPhone) returnToPhone(undefined, 'Workspace')
        else flow.root()
      },
      (message) => {
        if (id === stepId.current) move(step.lan ? { kind: 'choose' } : { ...step, code: '' }, message)
      },
    )
  }

  const title = {
    choose: t('扫码配对', 'Pair by QR code'),
    scan: t('扫描二维码', 'Scan QR code'),
    manual: t('扫码配对', 'Pair by QR code'),
    review: t('核对地址', 'Check the address'),
    lan: t('局域网连接', 'Local network'),
    confirm: t('核对电脑', 'Verify computer'),
  }[step.kind]
  const maskBg = 'rgba(10, 10, 14, 0.52)'
  return (
    <>
      <Header title={title} onBack={back} />
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" contentContainerStyle={layout.form}>
        <Animated.View
          style={{
            gap: 16,
            opacity: stepEnter,
            transform: [
              {
                translateY: stepEnter.interpolate({
                  inputRange: [0, 1],
                  outputRange: [8, 0],
                }),
              },
            ],
          }}
        >
          {(step.kind === 'choose' || step.kind === 'manual') && (
            <>
              <SurfaceCard style={{ padding: 16, gap: 8 }}>
                <Txt kind="title" accessibilityRole="header">
                  {t('在电脑上生成配对码', 'Get a pairing code on your computer')}
                </Txt>
                <Txt style={{ color: c.secondary }}>
                  {pairingInstructions(t, fromPhone && Platform.OS === 'android' && step.kind === 'choose')}
                </Txt>
              </SurfaceCard>
              {denied && (
                <Txt accessibilityLiveRegion="polite" kind="label" style={{ color: c.secondary }}>
                  {needsSettings
                    ? t('允许相机权限后即可扫码。', 'Allow camera access to scan.')
                    : t('扫码时才会使用相机。', 'The camera is used only while scanning.')}
                </Txt>
              )}
              {step.kind === 'choose' && !!error && <Issue message={error} />}
              <View style={layout.cluster}>
                <Button
                  icon={ScanQrCode}
                  variant="primary"
                  label={
                    needsSettings
                      ? t('在设置中开启相机', 'Open camera settings')
                      : t('打开相机扫码', 'Scan QR code')
                  }
                  busy={busy}
                  onPress={openCamera}
                />
                {step.kind === 'choose' && (
                  <>
                    <Button
                      variant="secondary"
                      label={t('手动输入地址', 'Enter address')}
                      disabled={busy}
                      onPress={manual}
                    />
                    <Button
                      variant="plain"
                      label={t('使用同一 Kivio Link 账号', 'Use the same Kivio Link account')}
                      disabled={busy}
                      onPress={() => flow.replace({ name: 'link', fromPhone })}
                    />
                  </>
                )}
              </View>
            </>
          )}
          {step.kind === 'scan' && (
            <>
              <View
                style={{
                  width: '100%',
                  maxWidth: 420,
                  aspectRatio: 1,
                  alignSelf: 'center',
                  borderRadius: corners.dialog,
                  borderCurve: 'continuous',
                  backgroundColor: '#0c0c0e',
                  overflow: 'hidden',
                }}
              >
                {visible && (
                  <CameraView
                    style={{ flex: 1 }}
                    barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                    onBarcodeScanned={receive}
                    onMountError={() => {
                      if (id === stepId.current)
                        move(
                          { kind: 'choose' },
                          t('无法启动相机，请手动输入。', 'Camera unavailable. Enter the address manually.'),
                        )
                    }}
                  />
                )}
                {/* 4-side dark scrim framing the 72% QR viewfinder cutout */}
                <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                  <View style={{ flex: 1, backgroundColor: maskBg }} />
                  <View style={{ flexDirection: 'row', height: '72%' }}>
                    <View style={{ flex: 1, backgroundColor: maskBg }} />
                    <Animated.View
                      onLayout={(e) => setCutoutHeight(Math.max(120, e.nativeEvent.layout.height))}
                      style={{
                        width: '72%',
                        height: '100%',
                        borderRadius: corners.card,
                        borderCurve: 'continuous',
                        borderWidth: 1.5,
                        borderColor: 'rgba(255, 255, 255, 0.34)',
                        overflow: 'hidden',
                        opacity: scanPulse,
                        transform: [
                          {
                            scale: scanPulse.interpolate({
                              inputRange: [0.75, 1],
                              outputRange: [0.99, 1.005],
                            }),
                          },
                        ],
                      }}
                    >
                      {/* Crisp 4-corner viewfinder brackets */}
                      {(
                        [
                          { top: 0, left: 0, borderTopWidth: 3, borderLeftWidth: 3, borderTopLeftRadius: corners.card },
                          {
                            top: 0,
                            right: 0,
                            borderTopWidth: 3,
                            borderRightWidth: 3,
                            borderTopRightRadius: corners.card,
                          },
                          {
                            bottom: 0,
                            left: 0,
                            borderBottomWidth: 3,
                            borderLeftWidth: 3,
                            borderBottomLeftRadius: corners.card,
                          },
                          {
                            bottom: 0,
                            right: 0,
                            borderBottomWidth: 3,
                            borderRightWidth: 3,
                            borderBottomRightRadius: corners.card,
                          },
                        ] as const
                      ).map((corner, idx) => (
                        <View
                          key={idx}
                          style={[
                            {
                              position: 'absolute',
                              width: 28,
                              height: 28,
                              borderColor: '#ffffff',
                            },
                            corner,
                          ]}
                        />
                      ))}
                      {!reduceMotion && (
                        <Animated.View
                          style={{
                            position: 'absolute',
                            left: 14,
                            right: 14,
                            height: 2,
                            borderRadius: corners.pill,
                            backgroundColor: '#85adff',
                            boxShadow: '0 0 12px 2px rgba(133, 173, 255, 0.65)',
                            opacity: scanSweep.interpolate({
                              inputRange: [0, 0.12, 0.88, 1],
                              outputRange: [0.25, 0.92, 0.92, 0.25],
                            }),
                            transform: [
                              {
                                translateY: scanSweep.interpolate({
                                  inputRange: [0, 1],
                                  outputRange: [14, Math.max(24, cutoutHeight - 16)],
                                }),
                              },
                            ],
                          }}
                        />
                      )}
                    </Animated.View>
                    <View style={{ flex: 1, backgroundColor: maskBg }} />
                  </View>
                  <View style={{ flex: 1, backgroundColor: maskBg }} />
                </View>
              </View>
              <Txt style={{ textAlign: 'center', color: c.muted }}>
                {t('将电脑上的配对二维码放入取景框内。', 'Align the pairing QR code on your computer inside the frame.')}
              </Txt>
              <Button label={t('改用手动输入', 'Enter manually')} variant="secondary" onPress={manual} />
            </>
          )}
          {step.kind === 'lan' && (
            <SurfaceCard style={{ padding: 20, gap: 12, alignItems: 'center' }}>
              <ThinkingOrb size={26} color={c.accent} />
              <ShimmerLabel
                text={t('正在核对电脑身份…', 'Verifying computer…')}
                fontSize={16}
                lineHeight={22}
              />
              <Txt kind="mono">{step.lan.address}</Txt>
              <Button label={t('取消', 'Cancel')} variant="plain" onPress={back} />
            </SurfaceCard>
          )}
          {(step.kind === 'manual' || step.kind === 'review') && (
            <>
              <View style={layout.cluster}>
                {step.kind === 'manual' ? (
                  <Field
                    label={
                      Platform.OS === 'android'
                        ? t('电脑地址或配对链接', 'Address or pairing link')
                        : t('电脑的 HTTPS 地址', 'Computer HTTPS address')
                    }
                    value={step.address}
                    placeholder={'https://pc.example.com'}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    autoFocus
                    maxLength={4096}
                    onBlur={() => checkAddress(true)}
                    onSubmitEditing={verify}
                    returnKeyType="next"
                    editable={!busy}
                    onChangeText={(address) => {
                      fail('')
                      // The fingerprint may precede or follow the code.
                      // Let the transport parser handle both forms. Partial
                      // IME input stays editable until a complete paste or submit.
                      if (address.length - step.address.length > 1 && address.includes('#')) {
                        try {
                          const parsed = parsePairingUrl(address)
                          if (parsed.tlsFingerprint || /^[\w-]{16}$/.test(parsed.code))
                            return receive({ data: address })
                        } catch {
                          // Submit will explain incomplete or invalid input.
                        }
                      }
                      show({ kind: 'manual', address })
                    }}
                  />
                ) : (
                  <SurfaceCard style={{ padding: 16, gap: 6 }}>
                    <Txt kind="meta">{t('二维码中的电脑地址', 'Address from the QR code')}</Txt>
                    <Txt kind="mono" selectable style={{ fontWeight: '600' }}>
                      {step.address}
                    </Txt>
                    {step.tlsFingerprint && (
                      <Txt kind="meta" style={{ color: c.secondary }}>
                        {t('配对码包含局域网 HTTPS 证书指纹。', 'The pairing code includes the LAN HTTPS certificate fingerprint.')}
                      </Txt>
                    )}
                  </SurfaceCard>
                )}
                {edited &&
                !!step.address.trim() &&
                !step.address.includes('#') &&
                !(Platform.OS === 'android' && parseLanPairing(step.address)) &&
                !httpsAddress(step.address) ? (
                  <Issue
                    message={
                      /^http:/i.test(step.address.trim())
                        ? problem('HTTPS', t)
                        : t(
                            '请填写完整 HTTPS 地址，不含查询参数或配对码。',
                            'Use a full HTTPS address without query parameters or a pairing code.',
                          )
                    }
                  />
                ) : error ? (
                  <Issue message={error} />
                ) : (
                  <Txt kind="meta">
                    {step.kind === 'manual'
                      ? t('核对电脑后再输入配对码。', 'Enter the pairing code after verifying the computer.')
                      : t(
                          '请确认地址与电脑上显示的一致。下一步只核对电脑身份。',
                          'Check that this address matches your computer. The next step only checks its identity.',
                        )}
                  </Txt>
                )}
              </View>
              <Button
                busy={busy}
                disabled={!step.address.trim()}
                icon={ShieldCheck}
                label={t('核对电脑', 'Verify computer')}
                onPress={verify}
              />
              {step.kind === 'manual' && (
                <Button
                  variant="plain"
                  label={t('使用 Kivio Link', 'Use Kivio Link')}
                  onPress={() => flow.replace({ name: 'link', fromPhone })}
                />
              )}
              {step.kind === 'review' && (
                <Button
                  disabled={busy}
                  variant="plain"
                  label={t('重新扫码', 'Scan again')}
                  onPress={openCamera}
                />
              )}
            </>
          )}
          {step.kind === 'confirm' && (
            <>
              <SurfaceCard style={{ padding: 16, gap: 12 }}>
                <View style={[styles.row, { gap: 12 }]}>
                  <View
                    style={[
                      styles.centered,
                      {
                        width: 42,
                        height: 42,
                        borderRadius: corners.inset,
                        borderCurve: 'continuous',
                        backgroundColor: c.successSoft,
                      },
                    ]}
                  >
                    <Monitor color={c.success} strokeWidth={1.8} size={22} />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={[styles.wrap, { gap: 6 }]}>
                      <Txt kind="title">{step.target.label}</Txt>
                      <View
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 2,
                          borderRadius: corners.pill,
                          borderCurve: 'continuous',
                          backgroundColor: c.soft,
                          borderWidth: StyleSheet.hairlineWidth,
                          borderColor: c.softLine,
                        }}
                      >
                        <Txt
                          kind="meta"
                          style={{ fontSize: 11, lineHeight: 15, color: c.accent, fontWeight: '600' }}
                        >
                          {step.lan
                            ? t('局域网直连', 'Direct LAN')
                            : isTailscaleHttpsAddress(step.address)
                              ? 'Tailscale HTTPS'
                              : step.tlsFingerprint
                                ? t('局域网 HTTPS', 'LAN HTTPS')
                                : 'HTTPS Direct'}
                        </Txt>
                      </View>
                    </View>
                    <Txt kind="meta" selectable>
                      {join(platform(step.target.platform.os), step.target.serverVersion)}
                    </Txt>
                  </View>
                </View>
                {step.lan ? (
                  <View style={{ gap: 14, paddingTop: 4 }}>
                    <View style={{ backgroundColor: c.softLine, height: StyleSheet.hairlineWidth }} />
                    <View style={{ alignItems: 'center', gap: 10, paddingVertical: 8 }}>
                      <Txt kind="meta">{t('与电脑上的核对码比对', 'Match this code on your computer')}</Txt>
                      <View style={[styles.row, { gap: 12, justifyContent: 'center', flexWrap: 'wrap' }]}>
                        {[step.lan.pin.slice(0, 4), step.lan.pin.slice(4, 8)].map((group, index) => (
                          <View
                            key={index}
                            style={{
                              backgroundColor: c.soft,
                              borderRadius: corners.pill,
                              paddingVertical: 9,
                              paddingHorizontal: 13,
                            }}
                          >
                            <Txt
                              kind="mono"
                              style={{
                                color: c.text,
                                fontSize: 24,
                                lineHeight: 32,
                                fontWeight: '600',
                                letterSpacing: 2,
                              }}
                            >
                              {group.toUpperCase()}
                            </Txt>
                          </View>
                        ))}
                      </View>
                      <Txt kind="meta" style={{ color: c.muted }}>
                        {step.lan.address}
                      </Txt>
                    </View>
                  </View>
                ) : (
                  <DeviceIdentity address={step.address} id={step.target.environmentId} />
                )}
              </SurfaceCard>
              {!step.lan && (
                <>
                  <Txt style={{ color: c.muted }}>
                    {t(
                      '请与电脑核对地址和设备标识，一致后再确认。',
                      'Check the address and device ID on your computer before confirming.',
                    )}
                  </Txt>
                  <View style={layout.cluster}>
                    <Field
                      label={
                        step.scanned && step.code
                          ? t('配对码（已扫码填入）', 'Pairing code from QR')
                          : t('配对码', 'Pairing code')
                      }
                      placeholder={t('在电脑上生成', 'From your computer')}
                      value={step.code}
                      autoCorrect={false}
                      autoCapitalize="none"
                      importantForAutofill="no"
                      autoComplete="off"
                      secureTextEntry
                      editable={!busy}
                      onChangeText={(code) => {
                        show({ ...step, scanned: false, code })
                        fail('')
                      }}
                    />
                    {error ? (
                      <Issue message={error} />
                    ) : (
                      <Txt kind="meta">
                        {t('5 分钟内有效，仅可使用一次。', 'Single-use code. Expires in 5 minutes.')}
                      </Txt>
                    )}
                  </View>
                </>
              )}
              <View style={layout.cluster}>
                <Button
                  label={step.lan ? t('连接这台电脑', 'Connect to computer') : t('确认配对', 'Confirm pairing')}
                  busy={busy}
                  disabled={!step.code.trim()}
                  icon={ShieldCheck}
                  onPress={submit}
                />
                <Button
                  disabled={busy}
                  variant="secondary"
                  label={step.scanned ? t('重新扫码', 'Scan again') : t('更换地址', 'Change address')}
                  onPress={step.scanned ? openCamera : back}
                />
              </View>
            </>
          )}
        </Animated.View>
      </ScrollView>
    </>
  )
}

function LinkServer({
  current,
  choose,
  back,
}: {
  current: string
  choose: (address: string) => void
  back: () => void
}) {
  const { t, c } = useKit()
  const [draft, update] = useState(current)
  const [edited, check] = useState(false)
  const address = httpsAddress(draft)
  const apply = () => {
    Keyboard.dismiss()
    check(true)
    if (address) choose(address)
  }
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={layout.form}>
      <View style={layout.cluster}>
        <Txt style={{ color: c.muted }}>
          {t(
            '使用自托管服务时，填写与电脑端相同的可信地址。请求与回复都会经过该服务。',
            'For self-hosting, enter the same trusted address as on your computer. Requests and replies pass through this server.',
          )}
        </Txt>
        <Field
          label={t('Link 服务器地址', 'Link server address')}
          placeholder="https://"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          value={draft}
          onChangeText={update}
          selectTextOnFocus
          returnKeyType="go"
          onSubmitEditing={apply}
          onBlur={() => check(true)}
        />
        {edited && !!draft.trim() && !address && (
          <Issue
            message={t(
              '请输入完整的 HTTPS 地址，不含账号、参数或配对码。',
              'Enter a full HTTPS address without credentials, query parameters or pairing codes.',
            )}
          />
        )}
      </View>
      <View style={layout.cluster}>
        <Button label={t('检查服务', 'Check server')} disabled={!draft.trim()} onPress={apply} />
        {draft !== defaultLink && (
          <Button
            variant="secondary"
            label={t('恢复默认地址', 'Restore default address')}
            onPress={() => update(defaultLink)}
          />
        )}
        <Button variant="plain" label={t('取消编辑', 'Cancel editing')} onPress={back} />
      </View>
    </ScrollView>
  )
}

export function LinkAccount({fromPhone=false}:{fromPhone?:boolean} = {}) {
  const switchToPhone=usePhoneSwitch()
  const returnToPhone=fromPhone ? switchToPhone : null
  const { c, t, notice, feedback } = useKit()
  const flow = useFlow()
  const refreshConnection = useConnectionRefresh()
  const { account } = useDirectory()
  const [url, choose] = useState(account?.relay || defaultLink)
  const serverName = url.replace(/^https:\/\//i, '')
  const [editing, edit] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, fail] = useState('')
  const [grant, setGrant] = useState<{ auth: DeviceAuth; url: string; expiresAt: number }>()
  const [signingIn, setSigningIn] = useState<string>()
  const authClock = useSecondClock(Boolean(grant))
  const authRemainingMs = grant ? Math.max(0, grant.expiresAt - (authClock > 0 ? authClock : Date.now())) : 0
  const busy = !!signingIn
  const attempt = useRef(0)
  const active = useRef('')
  const inFlight = useRef(false)
  const status = useLoad(() => transport.linkStatus(url), [url])
  const cancel = useCallback(() => {
    ++attempt.current
    if (active.current) transport.cancelDeviceAuth(active.current).catch(() => {})
    active.current = ''
    inFlight.current = false
    setSigningIn(undefined)
    setGrant(undefined)
    setPassword('')
  }, [])
  useEffect(() => cancel, [cancel])
  const back = useCallback(() => {
    if (editing) edit(false)
    else if (grant) {
      cancel()
      fail('')
    } else if(returnToPhone) returnToPhone()
    else flow.back()
  }, [editing, grant, cancel, flow, returnToPhone])
  useFormBack(editing || !!grant || !!returnToPhone, back)
  const options = editing || status.busy || status.failure ? null : status.data
  const providers = options?.providers.filter((p) => p === 'github' || p === 'google') ?? []
  const unavailable = !!options && !options.passwordAuthEnabled && !providers.length
  const canRetry = !!status.failure || unavailable
  async function login(provider?: string) {
    if (
      inFlight.current ||
      busy ||
      active.current ||
      !options ||
      (!provider && (!options.passwordAuthEnabled || !email.trim() || !password))
    )
      return
    inFlight.current = true
    Keyboard.dismiss()
    setSigningIn(provider || 'password')
    fail('')
    const id = ++attempt.current
    try {
      if (provider) {
        const auth = await transport.startDeviceAuth(url)
        if (id !== attempt.current) {
          await transport.cancelDeviceAuth(auth.id)
          return
        }
        active.current = auth.id
        const href =
          url +
          '/api/v1/auth/' +
          provider +
          '/start?user_code=' +
          encodeURIComponent(auth.userCode) +
          (provider === 'google' ? '&prompt=select_account' : '')
        const expires = Date.now() + auth.expiresIn * 1000
        setGrant({ auth, url: href, expiresAt: expires })
        await Linking.openURL(href).catch(() =>
          fail(t('请手动打开浏览器。', 'Open the browser to continue.')),
        )
        let interval = Math.max(1, auth.interval) * 1000
        while (id === attempt.current) {
          await new Promise((resolve) => setTimeout(resolve, interval))
          if (id !== attempt.current) return
          if (Date.now() >= expires) throw new Error('EXPIRED')
          try {
            const state = await transport.pollDeviceAuth(auth.id)
            if (state === 'approved') break
            if (state === 'slow_down') interval += 5000
          } catch (e) {
            if (e instanceof Error && e.message === 'NETWORK') {
              interval = Math.min(30000, interval + 5000)
            } else if (e instanceof Error && e.message === 'RATE_LIMITED') {
              const hintSec = retryAfterSeconds(e)
              interval = Math.min(30000, Math.max(interval + 5000, (hintSec ?? 5) * 1000))
            } else throw e
          }
        }
      } else {
        await transport.login(url, email.trim(), password)
      }
      if (id !== attempt.current) return
      active.current = ''
      const refreshing = refreshConnection()
      if (flow.isVisible()) {
        if(returnToPhone) returnToPhone()
        else flow.root()
      }
      // The sign-in form has already closed. Report a directory failure on
      // the destination screen instead of writing to the unmounted form.
      await refreshing.catch((error) => {
        notice(t('未能刷新电脑列表。', 'Could not refresh the computer list. ') + problem(error, t))
      })
    } catch (e) {
      if (id === attempt.current) fail(problem(e, t))
    } finally {
      if (id === attempt.current) cancel()
    }
  }
  return (
    <>
      <Header
        title={editing ? t('更换服务器', 'Change server') : t('登录并连接', 'Sign in to connect')}
        onBack={back}
      />
      {editing ? (
        <LinkServer
          current={url}
          back={back}
          choose={(next) => {
            if (url === next) status.reload()
            else choose(next)
            edit(false)
          }}
        />
      ) : (
        <ScrollView
          key={grant ? 'browser' : 'account'}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={layout.form}
        >
          {grant ? (
            <>
              <View style={layout.cluster}>
                <View style={[styles.row, { justifyContent: 'space-between', gap: 10 }]}>
                  <View style={[styles.row, { flex: 1, gap: 10 }]}>
                    <ThinkingOrb size={20} color={c.accent} />
                    <ShimmerLabel
                      text={t('等待浏览器授权…', 'Waiting for authorization…')}
                      fontSize={16}
                      lineHeight={22}
                      color={c.secondary}
                      highlightColor={c.text}
                      weight="600"
                    />
                  </View>
                  {authRemainingMs > 0 && (
                    <View
                      style={{
                        paddingHorizontal: 9,
                        paddingVertical: 3,
                        borderRadius: corners.pill,
                        borderCurve: 'continuous',
                        backgroundColor: c.surface,
                        borderWidth: StyleSheet.hairlineWidth,
                        borderColor: c.border,
                      }}
                    >
                      <Txt kind="meta" style={{ fontVariant: ['tabular-nums'], fontWeight: '500' }}>
                        {formatElapsed(authRemainingMs)}
                      </Txt>
                    </View>
                  )}
                </View>
                <Txt style={{ color: c.muted }}>
                  {t(
                    '在浏览器中核对验证码，登录完成后回到这里。',
                    'Match this code in your browser, then return here after signing in.',
                  )}
                </Txt>
                <SurfaceCard
                  style={{
                    padding: 20,
                    alignItems: 'center',
                    gap: 14,
                    marginVertical: 4,
                    borderColor: c.softLine,
                  }}
                >
                  <Txt kind="meta">{t('设备核验码', 'Verification code')}</Txt>
                  <Txt
                    kind="mono"
                    selectable
                    style={{
                      fontSize: 27,
                      lineHeight: 35,
                      fontWeight: '600',
                      letterSpacing: 3,
                      textAlign: 'center',
                    }}
                  >
                    {grant.auth.userCode}
                  </Txt>
                  <CopyCodeButton code={grant.auth.userCode} />
                </SurfaceCard>
              </View>
              {!!error && <Issue message={error} />}
              <View style={layout.cluster}>
                <Button
                  icon={ExternalLink}
                  label={t('打开浏览器', 'Open browser')}
                  onPress={() =>
                    Linking.openURL(grant.url).catch(() =>
                      fail(t('无法打开浏览器', 'Cannot open the browser')),
                    )
                  }
                />
                <Button
                  variant="secondary"
                  icon={Copy}
                  label={t('复制授权链接', 'Copy sign-in link')}
                  onPress={() =>
                    Clipboard.setStringAsync(grant.url)
                      .then(() => {
                        feedback('confirm')
                        notice(
                          t(
                            '已复制授权链接，可在电脑浏览器打开完成登录',
                            'Sign-in link copied. Open it in any browser to finish signing in.',
                          ),
                        )
                      })
                      .catch(() => notice(t('复制失败', 'Could not copy')))
                  }
                />
                <Txt kind="meta" style={{ textAlign: 'center', color: c.muted }}>
                  {t(
                    '如手机使用应用内代理且系统浏览器无法访问，可复制链接在电脑浏览器打开授权。',
                    'If your phone browser cannot reach the server through the in-app proxy, open the copied link on another device.',
                  )}
                </Txt>
                <Button variant="plain" label={t('取消登录', 'Cancel sign-in')} onPress={back} />
              </View>
            </>
          ) : (
            <>
              <View style={layout.cluster}>
                <Txt kind="title" accessibilityRole="header">
                  {t('登录电脑上使用的账号', 'Use the same account as on your computer')}
                </Txt>
                <Txt style={{ color: c.muted }}>
                  {t(
                    '登录后会自动查找电脑。首次连接时，可能需要在电脑上批准这台手机。',
                    'We’ll look for your computers after sign-in. Your computer may ask you to approve this phone.',
                  )}
                </Txt>
                {url !== defaultLink && (
                  <Txt selectable kind="mono">
                    {url}
                  </Txt>
                )}
              </View>
              <View style={layout.cluster}>
                <Txt kind="meta" style={{ textAlign: 'center' }}>
                  {url === defaultLink
                    ? t(
                        '请求与回复通过 ' + serverName + ' 中继。',
                        'Requests and replies go through ' + serverName + '.',
                      )
                    : t(
                        '请求与回复通过上方的自定义服务器中继。',
                        'Requests and replies go through the custom server shown above.',
                      )}
                </Txt>
                <Button
                  variant="plain"
                  disabled={busy}
                  label={t('更换服务器', 'Change server')}
                  onPress={() => {
                    setPassword('')
                    setEmail('')
                    fail('')
                    edit(true)
                  }}
                />
              </View>
              {status.busy && (
                <View style={[styles.row, styles.centered, { paddingVertical: 6, gap: 9 }]}>
                  <ThinkingOrb size={16} color={c.accent} />
                  <ShimmerLabel
                    text={t('正在检查登录方式…', 'Checking sign-in options…')}
                    fontSize={13}
                    lineHeight={18}
                  />
                </View>
              )}
              {canRetry && (
                <View style={layout.cluster}>
                  <Issue
                    message={
                      status.failure || t('此服务没有可用的登录方式。', 'No sign-in methods are available.')
                    }
                  />
                  <Button icon={RefreshCw} label={t('重试', 'Retry')} onPress={status.reload} />
                </View>
              )}
              {!!providers.length && (
                <View style={layout.cluster}>
                  {providers.map((p, i) => {
                    const name = p === 'github' ? 'GitHub' : 'Google'
                    return (
                      <Button
                        key={p}
                        busy={signingIn === p}
                        disabled={busy && signingIn !== p}
                        variant={i === 0 ? 'primary' : 'secondary'}
                        icon={p === 'github' ? GitHubMark : GoogleMark}
                        label={t('使用 ' + name + ' 登录', 'Continue with ' + name)}
                        onPress={() => login(p)}
                      />
                    )
                  })}
                </View>
              )}
              {options?.passwordAuthEnabled && (
                <>
                  {providers.length > 0 && (
                    <FormDivider label={t('或使用邮箱登录', 'Or sign in with email')} />
                  )}
                  <Field
                    label={t('邮箱', 'Email')}
                    editable={!busy}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoCorrect={false}
                    value={email}
                    onChangeText={(next) => {
                      setEmail(next)
                      fail('')
                    }}
                  />
                  <Field
                    label={t('密码', 'Password')}
                    editable={!busy}
                    value={password}
                    secureTextEntry
                    autoComplete="off"
                    importantForAutofill="no"
                    returnKeyType="go"
                    onSubmitEditing={() => login()}
                    onChangeText={(next) => {
                      setPassword(next)
                      fail('')
                    }}
                  />
                </>
              )}
              {!!error && <Issue message={error} />}
              {options?.passwordAuthEnabled && (
                <Button
                  label={t('登录', 'Sign in')}
                  disabled={!email.trim() || !password || (busy && signingIn !== 'password')}
                  busy={signingIn === 'password'}
                  onPress={() => login()}
                />
              )}
            </>
          )}
        </ScrollView>
      )}
    </>
  )
}

const proxyListeners = new Set<(config: NetworkProxyConfig) => void>()
function notifyProxyListeners(config: NetworkProxyConfig) {
  for (const listener of proxyListeners) listener(config)
}

export function Settings({ asTab = false }: { asTab?: boolean } = {}) {
  const state = useDirectory()
  const { open, back, selection } = useFlow()
  const { t, c, settings, change, reduceMotion } = useKit()
  const ask = usePrompt()
  const { rail } = useLayoutMetrics()
  const insets = useSafeAreaInsets()
  const scroll = useRef<React.ElementRef<typeof ScrollView>>(null)
  useTabReselect(asTab ? 'Settings' : '', () => {
    if (asTab) scroll.current?.scrollTo({ y: 0, animated: !reduceMotion })
  })
  const logout = useAction()
  const { busy, run } = useAction()
  const [proxySummary, setProxySummary] = useState<NetworkProxyConfig>(DEFAULT_NETWORK_PROXY)
  useFocusEffect(
    useCallback(() => {
      void mobile.refreshDirectory?.().catch(() => {})
    }, []),
  )
  useEffect(() => {
    let active = true
    getNetworkProxy()
      .then((cfg) => {
        if (active) setProxySummary(normalizeProxyConfig(cfg))
      })
      .catch(() => {})
    const onUpdate = (cfg: NetworkProxyConfig) => setProxySummary(cfg)
    proxyListeners.add(onUpdate)
    return () => {
      active = false
      proxyListeners.delete(onUpdate)
    }
  }, [])
  const accountExpired = state.error === 'LOGIN' || state.error === 'REVOKED'
  const ignoredCount = state.ignoredCount ?? 0
  return (
    <>
      <Header title={t('设置', 'Settings')} onBack={asTab ? undefined : back} />
      <ScrollView
        ref={scroll}
        refreshControl={
          <RefreshControl
            colors={[c.accent]}
            tintColor={c.accent}
            refreshing={busy}
            onRefresh={() => run(() => mobile.refresh())}
          />
        }
        contentContainerStyle={[
          layout.settings,
          { paddingBottom: !asTab ? 36 + insets.bottom : (rail ? 24 : 96) + insets.bottom },
        ]}
      >
        <Section title={t('账号', 'Account')} />
        {state.account ? (
          <>
            <Row
              full
              title={state.account.email || 'Kivio Link'}
              subtitle={state.account.relay}
              icon={Link2}
              iconColor={accountExpired ? c.danger : c.secondary}
              right={
                accountExpired ? (
                  <Txt kind="meta" numberOfLines={1} style={{ color: c.danger, fontWeight: '500' }}>
                    {t('登录已过期', 'Sign-in expired')}
                  </Txt>
                ) : undefined
              }
            />
            <Row
              title={accountExpired ? t('重新登录', 'Sign in again') : t('切换账号', 'Switch account')}
              subtitle={
                accountExpired
                  ? t('登录已过期，请重新登录账号', 'Session expired. Sign in again.')
                  : t('更换或重新授权 Kivio Link 账号', 'Sign in with a different Kivio Link account')
              }
              icon={RefreshCw}
              iconColor={accountExpired ? c.danger : c.accent}
              chevron
              selected={selection?.name === 'link' || undefined}
              onPress={() => open({ name: 'link' })}
            />
          </>
        ) : (
          <Row
            title={t('使用 Kivio Link', 'Use Kivio Link')}
            icon={Link2}
            iconColor={c.accent}
            selected={selection?.name === 'link' || undefined}
            onPress={() => open({ name: 'link' })}
          />
        )}
        <Section
          title={t('电脑', 'Computers')}
          count={state.hosts.length}
          action={
            state.hosts.length || state.account
              ? {
                  label: t('刷新', 'Refresh'),
                  busy,
                  onPress: () => run(() => mobile.refresh()),
                }
              : undefined
          }
        />
        {state.hosts.map((h) => (
          <Row
            key={h.key}
            title={h.label}
            icon={machine(h)}
            selected={(selection?.name === 'device' && selection.hostId === h.key) || undefined}
            subtitle={join(
              routesOf(state).filter((route) => sameDevice(route, h)).length > 1
                ? t('多条线路', 'Multiple routes')
                : routeName(h, t, true),
              h.os && platform(h.os),
              h.status !== 'online' &&
                h.lastSync &&
                t(stamp(h.lastSync) + ' 更新', 'Updated ' + stamp(h.lastSync)),
            )}
            chevron
            right={<ConnectionStatus host={h} />}
            onPress={() => open({ name: 'device', hostId: h.key })}
          />
        ))}
        {state.account && ignoredCount > 0 && (
          <Row
            title={t('恢复已隐藏的电脑', 'Restore hidden computers')}
            subtitle={t(
              '已隐藏 ' + ignoredCount + ' 台电脑，点击恢复显示',
              ignoredCount + ' hidden — tap to restore',
            )}
            icon={RefreshCw}
            iconColor={c.accent}
            disabled={busy}
            onPress={() => run(() => mobile.refresh({ resetIgnored: true }))}
          />
        )}
        <Row
          title={t('扫码直接配对', 'Pair directly')}
          icon={QrCode}
          iconColor={c.accent}
          selected={selection?.name === 'pair' || undefined}
          onPress={() => open({ name: 'pair' })}
        />
        <Section title={t('网络', 'Network')} />
        <Row
          title={t('网络代理', 'Network proxy')}
          subtitle={formatProxySummary(proxySummary, t)}
          icon={Globe}
          chevron
          selected={selection?.name === 'proxy' || undefined}
          onPress={() => open({ name: 'proxy' })}
        />
        <Section title={t('活动与记录', 'Activity and history')} />
        {Platform.OS === 'ios' && (
          <Row
            title={t('手机助手与快捷指令', 'Phone assistant and Shortcuts')}
            icon={ScanText}
            selected={selection?.name === 'appleTools' || undefined}
            onPress={() => open({ name: 'appleTools' })}
          />
        )}
        <Row
          title={t('交付记录', 'Delivery history')}
          icon={Clock3}
          selected={selection?.name === 'receipts' || undefined}
          onPress={() => open({ name: 'receipts' })}
        />
        <Row
          title={t('通知与活动', 'Notifications and activity')}
          icon={Bell}
          selected={selection?.name === 'notifications' || undefined}
          onPress={() => open({ name: 'notifications' })}
        />
        {stage >= 2 && (
          <Row
            title={t('模型用量', 'Model usage')}
            icon={ChartNoAxesColumn}
            selected={selection?.name === 'usage' || undefined}
            onPress={() => open({ name: 'usage' })}
          />
        )}
        <Section title={t('外观', 'Appearance')} />
        <Segments
          variant="pill"
          items={[t('系统', 'System'), t('浅色', 'Light'), t('深色', 'Dark')]}
          index={['system', 'light', 'dark'].indexOf(settings.theme)}
          onChange={(i) => change({ theme: i === 0 ? 'system' : i === 1 ? 'light' : 'dark' })}
        />
        <LanguageMenu inset={20} />
        <Txt kind="meta" style={{ color: c.muted, paddingHorizontal: 20, paddingTop: 8, paddingBottom: 4 }}>
          {t('外观和语言仅应用于当前设备。', 'Appearance and language apply only to this device.')}
        </Txt>
        <Section title={t('交互', 'Interaction')} />
        {(['haptics', 'resume'] as const).map((key, index) => {
          const label =
            key === 'haptics'
              ? t('触觉反馈', 'Haptic feedback')
              : t('重启后回到上次页面', 'Resume after restart')
          const info =
            key === 'haptics'
              ? t(
                  '选择和确认时轻振，取决于系统设置。',
                  'Light taps on selection and confirmation, subject to system settings.',
                )
              : t('只恢复已授权的对话、Bot 或任务。', 'Restores authorized chats, bots and tasks only.')
          return (
            <View
              key={key}
              style={[
                styles.row,
                {
                  paddingHorizontal: 20,
                  paddingVertical: 12,
                  borderBottomWidth: index === 0 ? StyleSheet.hairlineWidth : 0,
                  borderColor: c.border,
                },
              ]}
            >
              <View style={{ flex: 1, gap: 3 }}>
                <Txt style={{ fontSize: 15, fontWeight: '500' }}>{label}</Txt>
                <Txt kind="meta">{info}</Txt>
              </View>
              <Toggle
                accessibilityLabel={label}
                accessibilityHint={info}
                hitSlop={8}
                value={settings[key]}
                onValueChange={(value) => change({ [key]: value })}
              />
            </View>
          )
        })}
        {state.account && (
          <View style={[layout.group, { marginTop: 16 }]}>
            <Button
              variant="danger"
              label={t('退出 Kivio Link', 'Sign out of Kivio Link')}
              icon={LogOut}
              busy={logout.busy}
              onPress={() =>
                ask(
                  t('退出 Kivio Link', 'Sign out of Kivio Link'),
                  t(
                    '将移除 Link 授权、缓存与草稿。独立直连保留。',
                    'This removes Link authorizations, cached data and drafts. Direct pairings are kept.',
                  ),
                  [
                    { text: t('取消', 'Cancel'), style: 'cancel' },
                    {
                      text: t('退出', 'Sign out'),
                      style: 'destructive',
                      onPress: () => logout.run(() => mobile.logout()),
                    },
                  ],
                )
              }
            />
          </View>
        )}
      </ScrollView>
    </>
  )
}

function routeName(route: Host, t: Translate, inSettings = false) {
  if (route.kind === 'link') return 'Kivio Link'
  if (route.lanAddress) return t('局域网直连', 'Direct LAN')
  if (isTailscaleHttpsAddress(route.base)) return inSettings ? t('Tailscale 直连', 'Tailscale Direct') : 'Tailscale HTTPS'
  if (route.tlsFingerprint) return t('局域网 HTTPS', 'LAN HTTPS')
  return inSettings ? t('独立直连', 'Direct') : 'HTTPS'
}

function RouteOption({
  route,
  inspected,
  inUse,
  divider,
  onSelect,
}: {
  route: Host
  inspected: boolean
  inUse: boolean
  divider: boolean
  onSelect?: () => void
}) {
  const { c, t, feedback, reduceMotion } = useKit()
  const Icon = route.kind === 'link' ? Link2 : ShieldCheck
  const name = routeName(route, t)
  const press = usePress(
    onSelect
      ? () => {
          feedback('select')
          onSelect()
        }
      : undefined,
  )
  const springPress = useScalePress(reduceMotion, 0.984, !onSelect)
  const forward = I18nManager.isRTL ? { transform: [{ scaleX: -1 }] } : undefined
  return (
    <Animated.View
      style={{
        borderTopWidth: divider ? StyleSheet.hairlineWidth : 0,
        borderColor: c.border,
        transform: [{ scale: springPress.scale }],
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: inspected }}
        accessibilityLabel={join(
          name,
          inUse && t('当前使用', 'In use'),
          inspected && !inUse && t('当前查看', 'Viewing'),
          deviceStatus(route, t),
          route.lanAddress ?? route.base,
        )}
        disabled={!onSelect}
        {...press}
        onPressIn={() => {
          press.onPressIn?.()
          if (onSelect) springPress.onPressIn()
        }}
        onPressOut={springPress.onPressOut}
        style={({ pressed }) => [
          styles.row,
          {
            minHeight: touch + 14,
            paddingHorizontal: 14,
            paddingVertical: 12,
            gap: 12,
            backgroundColor: pressed && onSelect ? c.hover : inspected ? c.soft : 'transparent',
          },
        ]}
      >
        <View
          style={[
            styles.centered,
            {
              width: 36,
              height: 36,
              borderRadius: corners.inset,
              borderCurve: 'continuous',
              backgroundColor: inspected ? c.card : c.surface,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: inspected ? c.softLine : c.border,
            },
          ]}
        >
          <Icon size={18} strokeWidth={1.8} color={inspected ? c.accent : c.secondary} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <View style={[styles.row, { gap: 6, minWidth: 0 }]}>
            <Txt kind="label" numberOfLines={1} ellipsizeMode="tail" style={{ fontWeight: inspected ? '600' : '500', color: c.text, flexShrink: 1, minWidth: 0 }}>
              {name}
            </Txt>
            {inUse && (
              <View
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 2,
                  borderRadius: corners.pill,
                  borderCurve: 'continuous',
                  backgroundColor: inspected ? c.card : c.soft,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: c.softLine,
                }}
              >
                <Txt kind="meta" style={{ fontSize: 11, lineHeight: 15, color: c.accent, fontWeight: '600' }}>
                  {t('当前使用', 'In use')}
                </Txt>
              </View>
            )}
            {inspected && !inUse && (
              <View
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 2,
                  borderRadius: corners.pill,
                  borderCurve: 'continuous',
                  backgroundColor: c.card,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: c.border,
                }}
              >
                <Txt kind="meta" style={{ fontSize: 11, lineHeight: 15, color: c.secondary, fontWeight: '500' }}>
                  {t('查看中', 'Viewing')}
                </Txt>
              </View>
            )}
          </View>
          <Txt kind="meta" numberOfLines={1} ellipsizeMode="middle">
            {route.lanAddress ?? route.base}
          </Txt>
        </View>
        <View style={[styles.row, { gap: 4 }]}>
          <ConnectionStatus host={route} />
          {!inspected && <ChevronRight size={16} strokeWidth={1.75} color={c.muted} style={forward} />}
        </View>
      </Pressable>
    </Animated.View>
  )
}

export function DeviceDetails({ host: h }: { host: Host }) {
  const resources=useLibrary()
  const directory = useDirectory()
  const paths = routesOf(directory).filter((route) => sameDevice(route, h))
  const primary = directory.hosts.find((route) => sameDevice(route, h))
  const multiple = paths.length > 1
  const { c, t, notice, feedback, reduceMotion, settings, change } = useKit()
  const ask = usePrompt()
  const { back, open } = useFlow()
  const { run, busy } = useAction()
  const Machine = machine(h)
  const diagnostic = linkDiagnostic(h, t)
  const detailEnter = useRef(new Animated.Value(1)).current
  const prevRouteKey = useRef(h.key)
  useEffect(() => {
    if (prevRouteKey.current === h.key) return
    prevRouteKey.current = h.key
    if (reduceMotion) {
      detailEnter.setValue(1)
      return
    }
    detailEnter.setValue(0.35)
    Animated.spring(detailEnter, {
      toValue: 1,
      damping: 23,
      stiffness: 320,
      mass: 0.75,
      useNativeDriver: true,
      isInteraction: false,
    }).start()
  }, [h.key, reduceMotion, detailEnter])
  const cloudManaged = h.kind === 'link' || h.learned === true
  const hideOnlyLabel = cloudManaged
    ? t('在此手机隐藏', 'Hide on this phone')
    : t('仅从手机移除', 'Remove from phone')
  const revokeAndHideLabel = cloudManaged
    ? t('撤销授权并隐藏', 'Revoke access & hide')
    : t('撤销电脑授权并移除', 'Revoke access & remove')
  function remove(revoke: boolean) {
    const title = revoke ? revokeAndHideLabel : hideOnlyLabel
    ask(
      title,
      h.label +
        '\n' +
        (cloudManaged
          ? revoke
            ? t(
                '将撤销此电脑的访问授权并在此手机上隐藏。之后可在「恢复已隐藏的电脑」中重新显示。',
                'Revoke access on this computer and hide it on this phone. You can restore it anytime via Restore hidden computers.',
              )
            : t(
                '将从此手机移除并隐藏此电脑，不会撤销电脑端授权。之后可在「恢复已隐藏的电脑」中重新显示。',
                'Remove and hide this computer on this phone without revoking it. You can restore it anytime via Restore hidden computers.',
              )
          : revoke
            ? t('向电脑请求撤销授权。即使电脑未响应，手机也会移除此线路。', 'This route will be removed from your phone even if the computer does not confirm revocation.')
            : t(
                '仅从此设备移除这条线路，不会向电脑请求撤销授权。',
                'Remove this route from this device without revoking it on the computer.',
              )) +
        '\n' +
        (cloudManaged
          ? t(
              '将清除此电脑在手机上的缓存、待发消息和草稿。',
              'This computer’s cache, queued messages and drafts on this phone will be deleted.',
            )
          : t(
              '只清除这条线路的缓存、待发消息和草稿。',
              'Only this route’s cache, queued messages and drafts will be deleted.',
            )),
      [
        { text: t('取消', 'Cancel'), style: 'cancel' },
        {
          text: title,
          style: 'destructive',
          onPress: () =>
            run(async () => {
              const ok = await mobile.remove(h.key, revoke)
              const workspace = afterRemovingRoute(settings.workspace, h, mobile.snapshot().hosts)
              if (workspace !== settings.workspace) change({ workspace })
              notice(
                revoke
                  ? ok
                    ? t('授权已撤销', 'Access revoked')
                    : t('本机已移除，远端未确认', 'Removed locally. Remote revocation unconfirmed.')
                  : t('已从此设备移除', 'Removed from device'),
              )
              back()
            }),
        },
      ],
    )
  }
  return (
    <>
      {resources.panel}
      <Header title={t('电脑详情', 'Computer details')} onBack={back} />
      <BottomSyncPill visible={h.status === 'connecting'} label="Connecting…" />
      <ScrollView contentContainerStyle={[layout.settings, { paddingTop: 16, paddingBottom: 56 }]}>
        <View style={layout.group}>
          <SurfaceCard style={{ padding: 16, gap: 12 }}>
            <View style={[styles.row, { gap: 12 }]}>
              <View
                style={[
                  styles.centered,
                  {
                    width: 46,
                    height: 46,
                    borderRadius: corners.field,
                    borderCurve: 'continuous',
                    backgroundColor:
                      h.status === 'online'
                        ? c.successSoft
                        : h.status === 'connecting' || h.status === 'approval'
                          ? c.skySoft
                          : c.surface,
                  },
                ]}
              >
                <Machine
                  size={22}
                  color={
                    h.status === 'online'
                      ? c.success
                      : h.status === 'connecting' || h.status === 'approval'
                        ? c.sky
                        : c.text
                  }
                  strokeWidth={1.75}
                />
              </View>
              <View style={[layout.fact, { flex: 1, gap: 5 }]}>
                <Txt kind="title" selectable>
                  {h.label}
                </Txt>
                <View style={[styles.row, { gap: 8, minWidth: 0 }]}>
                  <ConnectionStatus host={h} variant="pill" />
                  <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ flex: 1, minWidth: 0 }}>
                    {join(routeName(h, t), platform(h.os), h.serverVersion)}
                  </Txt>
                </View>
              </View>
            </View>
            <Txt kind="meta">
              {h.kind === 'link'
                ? t(
                    '经 Kivio Link 中继，数据会经过 Link 服务器。',
                    'Relayed via Kivio Link. Data passes through the Link server.',
                  )
                : h.lanAddress
                  ? t('在当前局域网内加密直连电脑。', 'Encrypted connection over your local network.')
                  : isTailscaleHttpsAddress(h.base)
                    ? t(
                        '经 Tailscale MagicDNS 可信 HTTPS 端到端直连电脑。',
                        'Direct end-to-end HTTPS connection over Tailscale MagicDNS.',
                      )
                    : h.tlsFingerprint
                      ? t(
                          '通过局域网 HTTPS 直连电脑，并核对配对码中的证书指纹。',
                          'Connect directly over LAN HTTPS using the certificate fingerprint from the pairing code.',
                        )
                      : t('可信 HTTPS 直连', 'Direct HTTPS connection')}
            </Txt>
          </SurfaceCard>
          <Button label={t("资料同步","Sync to phone")} variant="secondary" onPress={()=>resources.open(h)}/>
          {h.status === 'mismatch' && <Issue message={problem('MISMATCH', t)} />}
          {h.status === 'approval' && <ApprovalSteps route={h.key} />}
          {h.status === 'upgrade' && <Issue message={problem('UPGRADE', t)} />}
          {!!diagnostic && <Issue message={diagnostic} />}
          {h.status === 'login' || h.status === 'revoked' || h.status === 'mismatch' ? (
            <Button
              label={t('重新授权', 'Reauthorize')}
              onPress={() => open({ name: h.kind === 'link' || h.learned ? 'link' : 'pair' })}
            />
          ) : (
            <Button
              label={t('重新连接', 'Reconnect')}
              icon={RefreshCw}
              variant="secondary"
              busy={busy}
              onPress={() => run(() => h.kind === 'link'
                ? Promise.all([mobile.retry(h.key), mobile.refresh('discovery')])
                : mobile.retry(h.key))}
            />
          )}
        </View>
        {multiple && (
          <>
            <Section title={t('连接线路', 'Connection routes')} count={paths.length} />
            <View style={layout.group}>
              <SurfaceCard>
                {paths.map((route, idx) => (
                  <RouteOption
                    key={route.key}
                    route={route}
                    divider={idx > 0}
                    inspected={route.key === h.key}
                    inUse={primary?.key === route.key}
                    onSelect={route.key === h.key ? undefined : () => open({ name: 'device', hostId: route.key })}
                  />
                ))}
              </SurfaceCard>
              <Txt kind="meta">
                {h.kind === 'link' || h.learned
                  ? t(
                      'Kivio Link 与自动发现的直连线路共享同一账号授权。已打开的对话、草稿和待确认操作保留在原线路。',
                      'Kivio Link and discovered direct routes share unified account access. Open chats, drafts and pending commands stay on their original route.',
                    )
                  : t(
                      '每条线路单独授权。已打开的对话、草稿和待确认操作保留在原线路。',
                      'Each route has independent access. Open chats, drafts and pending commands stay on their original route.',
                    )}
              </Txt>
              {primary?.key !== h.key && h.status === 'online' && h.directoryReady && (
                <Button
                  variant="secondary"
                  label={t('使用此线路查看目录', 'Use this route for lists')}
                  onPress={() =>
                    run(async () => {
                      feedback('confirm')
                      mobile.selectRoute(h.key)
                    })
                  }
                />
              )}
            </View>
          </>
        )}
        <Section
          title={
            multiple
              ? join(routeName(h, t), t('线路详情', 'Route details'))
              : t('诊断信息', 'Diagnostics')
          }
        />
        <Animated.View
          style={[
            layout.group,
            {
              opacity: detailEnter,
              transform: [
                {
                  translateY: detailEnter.interpolate({
                    inputRange: [0.35, 1],
                    outputRange: [8, 0],
                  }),
                },
              ],
            },
          ]}
        >
          <SurfaceCard style={{ padding: 16, gap: 12 }}>
            <DeviceIdentity address={h.lanAddress ?? h.base} id={h.environmentId} />
            <View style={layout.fact}>
              <Txt kind="meta">{t('上次同步', 'Last sync')}</Txt>
              <Txt>{stamp(h.lastSync, true) || t('暂无记录', 'No recorded sync')}</Txt>
            </View>
            <View style={layout.fact}>
              <Txt kind="meta">{t('访问权限', 'Access')}</Txt>
              <Txt>{h.status !== 'online'
                ? t('连接后核对', 'Checked after connecting')
                : h.writable ? t('允许写入', 'Writes allowed') : t('当前仅可查看', 'Read only')}</Txt>
              <Txt kind="meta">
                {h.canStop
                  ? t('支持按轮次停止', 'Can stop a specific turn')
                  : h.status === 'online'
                    ? t(
                        '按轮次停止不可用，请检查授权或更新电脑端。',
                        'Stopping a specific turn is unavailable. Check access or update the computer.',
                      )
                    : t('连接后才能核对停止权限。', 'Reconnect to check stop permissions.')}
              </Txt>
            </View>
          </SurfaceCard>
        </Animated.View>
        <Section
          title={
            multiple && h.kind !== 'link' && !h.learned
              ? t('管理此线路授权', 'Manage this route')
              : t('管理授权', 'Manage access')
          }
        />
        <View style={[layout.group, { gap: 16 }]}>
          <View style={{ gap: 6 }}>
            <Button
              variant="secondary"
              label={hideOnlyLabel}
              icon={Unlink}
              disabled={busy}
              onPress={() => remove(false)}
            />
            <Txt kind="meta">
              {cloudManaged
                ? t(
                    '仅在此手机隐藏并清除缓存，不解绑云端账号；之后可随时恢复显示。',
                    'Hides on this phone and clears local cache without unlinking from Kivio Link; restore anytime.',
                  )
                : t(
                    '清除本机缓存与草稿，保留电脑端授权记录。',
                    'Clears local cache and drafts without revoking on the computer.',
                  )}
            </Txt>
          </View>
          <View style={{ gap: 6 }}>
            <Button
              variant="danger"
              icon={ShieldOff}
              label={revokeAndHideLabel}
              disabled={busy}
              onPress={() => remove(true)}
            />
            <Txt kind="meta">
              {h.status === 'online'
                ? t('请求电脑撤销此手机的访问权限。', 'Asks the computer to revoke access for this phone.')
                : t('电脑未连接，可能需要稍后在电脑上撤销授权。', 'The computer is offline. You may need to revoke access there later.')}
            </Txt>
          </View>
        </View>
      </ScrollView>
    </>
  )
}

export function Notifications() {
  const { t, c } = useKit()
  const { open, back } = useFlow()
  const directory = useDirectory()
  const { hosts } = directory
  const [state, set] = useState('')
  const enabled = hosts.filter((h) => h.inboxReady && h.notificationsEnabled).length
  const apple = Platform.OS === 'ios'
  const activity = apple ? t('实时活动', 'Live Activities') : t('进行中的工作', 'Ongoing work')
  const description = apple
    ? state === 'granted'
      ? t(
          '实时活动已开启。轻点锁定屏幕上的活动可返回原任务。',
          'Live Activities are on. Tap the activity on your Lock Screen to return to the task.',
        )
      : state === 'denied'
        ? t(
            '要查看实时进度，请在系统设置中允许 Kivio 使用实时活动。',
            'Allow Live Activities for Kivio in Settings to see progress.',
          )
        : state === 'unsupported'
          ? t(
              '此设备或安装版本不支持实时活动。',
              'Live Activities are unavailable on this device or app build.',
            )
          : t(
              '需要在系统设置中允许实时活动。开启后，锁定屏幕会显示进度。',
              'Live Activities require permission in Settings. Progress will appear on your Lock Screen.',
            )
    : state === 'granted'
      ? t('已允许显示进行中的工作。', 'Ongoing activity is on.')
      : state === 'denied'
        ? t('通知已在系统设置中关闭。', 'Notifications are disabled in system settings.')
        : state === 'unsupported'
          ? t('此设备暂不支持持续活动。', 'Ongoing activity is unavailable on this device.')
          : t(
              '允许系统显示工作进度。点按活动可以回到原任务。',
              'Show ongoing activity. Tap to return to the original task.',
            )
  const action =
    state === 'denied'
      ? t('打开系统设置', 'Open system settings')
      : apple
        ? state === 'granted'
          ? t('关闭实时活动', 'Turn off Live Activities')
          : t('开启实时活动', 'Enable Live Activities')
        : state === 'granted'
          ? t('关闭活动', 'Turn off')
          : t('开启活动', 'Enable activity')
  const { run, busy } = useAction()
  useEffect(() => {
    const refresh = () =>
      notificationState()
        .then(set)
        .catch(() => set('unsupported'))
    void refresh()
    const sub = AppState.addEventListener('change', (v) => {
      if (v === 'active') void refresh()
    })
    return () => sub.remove()
  }, [])
  return (
    <>
      <Header title={t('通知与活动', 'Notifications and activity')} onBack={back} />
      <ScrollView contentContainerStyle={[layout.settings, { paddingBottom: 56 }]}>
        <Section title={activity} />
        <View style={layout.group}>
          {state ? (
            <Txt style={{ color: c.muted }}>{description}</Txt>
          ) : (
            <View style={[styles.row, { gap: 8, paddingVertical: 4 }]}>
              <ThinkingOrb size={15} color={c.accent} />
              <ShimmerLabel text={t('正在检查通知状态…', 'Checking notification status…')} fontSize={13} lineHeight={18} />
            </View>
          )}
          {!!state && state !== 'unsupported' && (
            <Button
              variant="secondary"
              icon={state === 'denied' ? ExternalLink : Bell}
              busy={busy}
              label={action}
              onPress={() =>
                run(async () => {
                  if (state === 'granted') {
                    await disableNotifications()
                    set(await notificationState())
                  } else if (state === 'denied') await Linking.openSettings()
                  else set(await requestNotifications())
                })
              }
            />
          )}
        </View>
        <Section title={t('后台推送', 'Background push')} />
        <View style={layout.group}>
          <PushControls />
          {!routesOf(directory).some((h) => h.kind === 'link') && (
            <Button
              label={t('了解 Kivio Link', 'About Kivio Link')}
              icon={Link2}
              variant="plain"
              onPress={() => open({ name: 'link' })}
            />
          )}
          <Button
            label={t('查看收件箱', 'View inbox')}
            icon={Inbox}
            onPress={() => open({ name: 'feed', section: 'inbox' })}
          />
        </View>
        {hosts.length > 0 && (
          <>
            <Section title={t('电脑端提醒', 'Computer alerts')} />
            {hosts.length > 1 && hosts.every((h) => h.inboxReady) && (
              <Txt kind="meta" style={{ paddingHorizontal: 20, marginBottom: 8 }}>
                {t(
                  `已开启 ${enabled} / ${hosts.length} 台电脑的提醒`,
                  `Alerts enabled on ${enabled} of ${hosts.length} computers`,
                )}
              </Txt>
            )}
            {hosts.map((h) => (
              <Row
                key={h.key}
                title={h.label}
                icon={machine(h)}
                subtitle={deviceStatus(h, t)}
                chevron
                right={
                  <Txt
                    kind="meta"
                    style={{ color: h.inboxReady && h.notificationsEnabled ? c.success : c.muted }}
                  >
                    {!h.inboxReady
                      ? h.status === 'online' && !h.full
                        ? t('需完整权限', 'Full access required')
                        : t('待同步', 'Not synced')
                      : h.notificationsEnabled
                        ? t('已开启', 'Enabled')
                        : t('未开启', 'Off')}
                  </Txt>
                }
                onPress={() => open({ name: 'device', hostId: h.key })}
              />
            ))}
          </>
        )}
      </ScrollView>
    </>
  )
}

const PROXY_MODES: readonly NetworkProxyMode[] = ['system', 'none', 'custom']

export function NetworkProxy() {
  const { back } = useFlow()
  const { t, c, feedback, notice, reduceMotion } = useKit()
  const directory = useDirectory()
  const [saved, setSaved] = useState<NetworkProxyConfig>(DEFAULT_NETWORK_PROXY)
  const [draft, setDraft] = useState<NetworkProxyConfig>(DEFAULT_NETWORK_PROXY)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [selectedProbeBase, setSelectedProbeBase] = useState<string>()
  const [testOutcome, setTestOutcome] = useState<{
    key: string
    ok: boolean
    text: string
  } | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    getNetworkProxy()
      .then((cfg) => {
        if (!mounted.current) return
        const clean = normalizeProxyConfig(cfg)
        setSaved(clean)
        setDraft(clean)
      })
      .catch(() => {})
      .finally(() => {
        if (mounted.current) setLoading(false)
      })
    return () => {
      mounted.current = false
    }
  }, [])

  const custom = draft.mode === 'custom'
  const trimmedUrl = draft.url.trim()
  const trimmedBypass = draft.bypass.trim()
  const urlInvalid = custom && !isProxyAddressValid(trimmedUrl)
  const normalizedDraft: NetworkProxyConfig = {
    mode: draft.mode,
    url: trimmedUrl,
    bypass: trimmedBypass,
  }
  const dirty =
    normalizedDraft.mode !== saved.mode ||
    normalizedDraft.url !== saved.url ||
    normalizedDraft.bypass !== saved.bypass

  // Build smart probe targets: Link relay if signed in, paired Direct HTTPS hosts, and fallback Link.
  const probeTargets = (() => {
    const out: { base: string; kind: 'link' | 'direct'; label: string; tlsFingerprint?: string }[] = []
    const seen = new Set<string>()
    if (directory.account?.relay) {
      seen.add(directory.account.relay)
      out.push({
        base: directory.account.relay,
        kind: 'link',
        label: directory.account.relay === defaultLink ? 'Kivio Link' : directory.account.relay.replace(/^https:\/\//i, ''),
      })
    }
    for (const r of routesOf(directory)) {
      if (r.kind === 'direct' && !r.lanAddress && !seen.has(r.base)) {
        seen.add(r.base)
        out.push({
          base: r.base,
          kind: 'direct',
          label: r.label || r.base.replace(/^https:\/\//i, ''),
          tlsFingerprint: r.tlsFingerprint,
        })
      }
    }
    if (!out.length) {
      out.push({ base: defaultLink, kind: 'link', label: 'Kivio Link' })
    }
    return out
  })()
  const activeTarget = probeTargets.find((x) => x.base === selectedProbeBase) ?? probeTargets[0]!
  const targetHost = (() => {
    try {
      return new URL(activeTarget.base).hostname
    } catch {
      return ''
    }
  })()
  const targetBypassed = custom && !!targetHost && shouldBypassProxy(targetHost, trimmedBypass)
  const draftKey = JSON.stringify([normalizedDraft, activeTarget.base, activeTarget.kind, activeTarget.tlsFingerprint])

  const handleModeChange = (index: number) => {
    const mode = PROXY_MODES[index] ?? 'system'
    if (mode === draft.mode) return
    feedback('select')
    setDraft((prev) => ({ ...prev, mode }))
  }

  const handleTest = async () => {
    if (testing || urlInvalid) return
    Keyboard.dismiss()
    setTesting(true)
    setTestOutcome(null)
    try {
      const outcome = await testNetworkProxy(
        normalizedDraft,
        activeTarget.base,
        activeTarget.kind,
        activeTarget.tlsFingerprint,
      )
      if (!mounted.current) return
      feedback('confirm')
      setTestOutcome({
        key: draftKey,
        ok: true,
        text: t(
          `连通正常 · ${outcome.latencyMs} ms${targetBypassed ? ' · 已绕过代理' : ''}`,
          `Connected · ${outcome.latencyMs} ms${targetBypassed ? ' · bypassed proxy' : ''}`,
        ),
      })
    } catch (e) {
      if (!mounted.current) return
      setTestOutcome({
        key: draftKey,
        ok: false,
        text: `${t('探测未通过', 'Probe failed')}: ${problem(e, t)}`,
      })
    } finally {
      if (mounted.current) setTesting(false)
    }
  }

  const handleSave = async () => {
    if (saving || !dirty || urlInvalid) return
    Keyboard.dismiss()
    setSaving(true)
    try {
      const applied = normalizeProxyConfig(await setNetworkProxy(normalizedDraft))
      if (!mounted.current) return
      setSaved(applied)
      setDraft(applied)
      notifyProxyListeners(applied)
      feedback('confirm')
      notice(t('已应用网络代理，正在重新连接', 'Network proxy applied. Reconnecting'))
      void mobile.refresh().catch(() => {})
    } catch (e) {
      if (!mounted.current) return
      notice(problem(e, t))
    } finally {
      if (mounted.current) setSaving(false)
    }
  }

  return (
    <>
      <Header title={t('网络代理', 'Network proxy')} onBack={back} />
      <ScrollView
        contentContainerStyle={[layout.settings, { paddingBottom: 56 }]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
      >
        <Section title={t('代理模式', 'Proxy mode')} />
        <Segments
          variant="pill"
          items={[t('系统代理', 'System proxy'), t('不使用代理', 'No proxy'), t('自定义代理', 'Custom proxy')]}
          index={Math.max(0, PROXY_MODES.indexOf(draft.mode))}
          onChange={handleModeChange}
        />
        <Txt kind="meta" style={{ color: c.muted, paddingHorizontal: 20, paddingTop: 8 }}>
          {draft.mode === 'system'
            ? t(
                '跟随手机当前 Wi-Fi 代理与系统 VPN 路由。',
                'Follows the device Wi-Fi proxy and system VPN routing.',
              )
            : draft.mode === 'none'
              ? t(
                  'Kivio 连接跳过系统 HTTP/SOCKS 代理直连（系统级 TUN VPN 仍由系统控制）。',
                  'Bypasses system HTTP/SOCKS proxies (OS-level TUN VPN routing remains system-controlled).',
                )
              : t(
                  '通过指定的 HTTP / HTTPS / SOCKS5 代理转发 Kivio 的网络请求与实时连接。',
                  'Routes Kivio HTTPS requests and live connections through the proxy below.',
                )}
        </Txt>

        {custom && (
          <View style={[layout.group, { marginTop: 16 }]}>
            <Field
              label={t('代理地址', 'Proxy address')}
              value={draft.url}
              onChangeText={(url) => setDraft((prev) => ({ ...prev, url }))}
              placeholder="http://127.0.0.1:7890"
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              keyboardType="url"
              returnKeyType="next"
              style={styles.mono}
            />
            {urlInvalid && trimmedUrl.length > 0 ? (
              <Txt kind="meta" style={{ color: c.danger, marginTop: -4 }}>
                {t('格式应为 协议://主机:端口（支持 http、https、socks5、socks5h）', 'Expected scheme://host:port (http, https, socks5, or socks5h)')}
              </Txt>
            ) : (
              <Txt kind="meta" style={{ color: c.muted, marginTop: -4 }}>
                {t(
                  '支持 http、https、socks5、socks5h，可写账号密码，如 socks5://user:pass@127.0.0.1:1080',
                  'Supports http, https, socks5, socks5h, with optional credentials, e.g. socks5://user:pass@127.0.0.1:1080',
                )}
              </Txt>
            )}

            <Field
              label={t('不走代理的地址', 'Bypass list')}
              value={draft.bypass}
              onChangeText={(bypass) => setDraft((prev) => ({ ...prev, bypass }))}
              placeholder="*.corp.local, 192.168.0.0/16"
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              returnKeyType="done"
              style={styles.mono}
            />
            <Txt kind="meta" style={{ color: c.muted, marginTop: -4 }}>
              {t(
                '逗号或空格分隔，如 *.corp.local, 192.168.0.0/16。本机回环地址始终自动绕过。',
                'Comma or space separated, e.g. *.corp.local, 192.168.0.0/16. Loopback addresses are always bypassed.',
              )}
            </Txt>
          </View>
        )}

        <Section title={t('测试与生效', 'Test and apply')} />
        <View style={layout.group}>
          <SurfaceCard style={{ padding: 16, gap: 12 }}>
            <View style={{ gap: 4 }}>
              <View style={[styles.row, { justifyContent: 'space-between', gap: 8 }]}>
                <Txt style={{ fontSize: 15, fontWeight: '600', flex: 1 }}>
                  {t('测试连接', 'Test connection')}
                </Txt>
                {custom && !urlInvalid && (
                  <View
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 2,
                      borderRadius: corners.pill,
                      borderCurve: 'continuous',
                      backgroundColor: targetBypassed ? c.surface : c.soft,
                      borderWidth: StyleSheet.hairlineWidth,
                      borderColor: targetBypassed ? c.border : c.softLine,
                    }}
                  >
                    <Txt
                      kind="meta"
                      style={{
                        fontSize: 11,
                        lineHeight: 15,
                        color: targetBypassed ? c.secondary : c.accent,
                        fontWeight: '600',
                      }}
                    >
                      {targetBypassed ? t('规则绕过', 'Bypassed') : t('经由代理', 'Via proxy')}
                    </Txt>
                  </View>
                )}
              </View>
              <Txt kind="meta">
                {t(
                  `使用上方当前设置（无需先保存）探测 ${activeTarget.base.replace(/^https:\/\//i, '')}。`,
                  `Probes ${activeTarget.base.replace(/^https:\/\//i, '')} with the settings above without saving first.`,
                )}
              </Txt>
            </View>
            {probeTargets.length > 1 && (
              <View style={[styles.wrap, { gap: 6 }]}>
                {probeTargets.map((item) => {
                  const selected = item.base === activeTarget.base
                  return (
                    <Pressable
                      key={item.base}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      onPress={() => {
                        feedback('select')
                        setSelectedProbeBase(item.base)
                      }}
                      style={({ pressed }) => [
                        styles.row,
                        {
                          gap: 5,
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                          borderRadius: corners.pill,
                          borderCurve: 'continuous',
                          backgroundColor: selected ? c.soft : pressed ? c.hover : c.surface,
                          borderWidth: StyleSheet.hairlineWidth,
                          borderColor: selected ? c.softLine : c.border,
                        },
                      ]}
                    >
                      <Txt
                        kind="meta"
                        numberOfLines={1}
                        style={{
                          fontSize: 12,
                          color: selected ? c.accent : c.secondary,
                          fontWeight: selected ? '600' : '500',
                          maxWidth: 180,
                        }}
                      >
                        {item.label}
                      </Txt>
                    </Pressable>
                  )
                })}
              </View>
            )}
            {testOutcome?.key === draftKey && (
              <View
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 9,
                  borderRadius: corners.inset,
                  borderCurve: 'continuous',
                  backgroundColor: testOutcome.ok ? c.successSoft : c.dangerSoft,
                }}
              >
                <Txt
                  kind="meta"
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={{
                    color: testOutcome.ok ? c.success : c.danger,
                    fontWeight: '500',
                    fontVariant: ['tabular-nums'],
                  }}
                >
                  {testOutcome.text}
                </Txt>
              </View>
            )}
            <Button
              variant="secondary"
              label={testing ? t('正在探测…', 'Testing…') : t('测试代理连接', 'Test connection')}
              icon={RefreshCw}
              busy={testing}
              disabled={loading || testing || urlInvalid}
              onPress={() => void handleTest()}
            />
          </SurfaceCard>

          <Button
            variant="primary"
            label={
              saving
                ? t('正在应用…', 'Applying…')
                : dirty
                  ? t('保存并应用', 'Save and apply')
                  : t('已是当前生效配置', 'Active configuration')
            }
            busy={saving}
            disabled={loading || saving || !dirty || urlInvalid}
            onPress={() => void handleSave()}
          />
        </View>

        <Txt kind="meta" style={{ color: c.muted, paddingHorizontal: 20, paddingTop: 14, lineHeight: 19 }}>
          {t(
            '作用于本机 Kivio 连接 Kivio Link 与电脑的 HTTPS / WebSocket 通信及 Bot 页面预览。Google / GitHub 外部浏览器登录页和外链网页仍遵循手机系统网络设置。代理配置仅存于本机应用私有目录（不参与系统备份），不同步云端。',
            'Applies to Kivio Link, direct computer HTTPS/WebSocket traffic, and Bot Page previews on this device. External browser sign-in sheets (Google / GitHub) and external web links continue to follow system network settings. Proxy settings are stored privately on this device only.',
          )}
        </Txt>
      </ScrollView>
    </>
  )
}
