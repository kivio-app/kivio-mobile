import { corners, innerCorner } from './corners'
import { MotionPress as Pressable } from './phoneMotion'
import React, { useEffect, useRef, useState } from 'react'
import { useAppActive, useScreenFocused } from './motionClock'
import { findNearby } from '../../modules/kivio-transport'
import { discoverComputers } from './peerDiscovery'
import type { NearbyComputer } from '../../modules/kivio-transport/nearby'
import { Platform, View, Text, ScrollView, RefreshControl } from 'react-native'
import {
  Bot,
  FolderOpen,
  GitCompareArrows,
  Terminal,
  Monitor,
  RefreshCw,
  ScanQrCode,
  Cloud,
  Smartphone,
  ChevronRight,
  UserRound,
  ArrowRightLeft,
} from 'lucide-react-native'
import { platform } from './catalog'
import { mobile } from '../core'
import { deviceStatus, pairingInstructions, problem, useDirectory, type Target } from './flow'
import { linkExpired, linkNotice } from './linkStatus'
import { Group, Item, PlainList, row, useColors } from './phoneKit'
import { Button, Field, useKit } from './kit'
import { visibleDestinations, type Dispatch, type Destination } from './phoneRemote'

export function ComputerDestinations({
  request,
  destinations,
  disabled,
  choose,
  manage,
}: {
  request: Dispatch
  destinations: Destination[]
  disabled: boolean
  choose: (d: Destination) => void
  manage: () => void
}) {
  const c = useColors()
  const { t } = useKit()
  const [query, filter] = useState('')
  const [limit, setLimit] = useState(10)
  const filtered = visibleDestinations(destinations, query)
  const shown = filtered.slice(0, limit)
  const current = shown.filter((d) => d.current)
  const others = shown.filter((d) => !d.current)
  const send = !!request.text
  const symbol =
    request.tool === 'terminal'
      ? Terminal
      : request.tool === 'diff'
        ? GitCompareArrows
        : request.tool === 'files'
          ? FolderOpen
          : Monitor
  function option(dest: Destination) {
    const type =
      dest.kind === 'workspace'
        ? t('电脑工作区', 'Computer workspace')
        : dest.kind === 'project'
          ? send
            ? t('新建项目对话', 'New project chat')
            : t('项目工作区', 'Project workspace')
          : dest.kind === 'bot'
            ? t('数字员工', 'Bot')
            : dest.detail
    return (
      <Item
        key={JSON.stringify([dest.key, dest.kind, dest.id])}
        icon={dest.kind === 'project' ? FolderOpen : dest.kind === 'bot' ? Bot : symbol}
        title={dest.name || t('全部对话', 'All chats')}
        sub={[dest.device, type, !dest.available && t('当前不可用', 'Unavailable')].filter(Boolean).join(' · ')}
        disabled={!dest.available || disabled}
        onPress={() => choose(dest)}
      />
    )
  }
  const search = t('搜索电脑、项目或对话', 'Search computers, projects or chats')
  return (
    <>
      {send && (
        <Text
          selectable
          style={{ color: c.text, fontSize: 16, lineHeight: 24, paddingHorizontal: 9, paddingBottom: 13 }}
        >
          {request.text}
        </Text>
      )}
      {destinations.length > 5 && (
        <Field
          value={query}
          accessibilityLabel={search}
          placeholder={search}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          onChangeText={(value) => {
            filter(value)
            setLimit(10)
          }}
        />
      )}
      {current.length > 0 && <Group title={t('当前工作区', 'Current workspace')}>{current.map(option)}</Group>}
      {others.length > 0 && (
        <Group
          title={
            current.length
              ? t('其他位置', 'Other locations')
              : send
                ? t('选择目标并发送', 'Choose and send')
                : request.tool
                  ? undefined
                  : t('选择目标', 'Choose a destination')
          }
        >
          {others.map(option)}
        </Group>
      )}
      {!shown.length && <Text style={{ color: c.sub, padding: 14 }}>{t('没有匹配的结果', 'No matches')}</Text>}
      {filtered.length > limit && (
        <Item icon={ChevronRight} title={t('显示更多', 'Show more')} onPress={() => setLimit((n) => n + 20)} />
      )}
      <Item icon={Monitor} title={t('管理连接', 'Manage connections')} onPress={manage} />
    </>
  )
}

export function Segments({
  names,
  index,
  select,
}: {
  names: string[]
  index: number
  select: (i: number) => void
}) {
  const c = useColors()
  return (
    <View
      style={[
        row,
        { marginHorizontal: 16, padding: 4, backgroundColor: c.surface, borderRadius: corners.field, marginTop: 11 },
      ]}
    >
      {names.map((name, i) => (
        <Pressable
          key={name}
          accessibilityRole="tab"
          accessibilityState={{ selected: index === i }}
          onPress={() => select(i)}
          style={{
            flex: 1,
            backgroundColor: index === i ? c.paper : 'transparent',
            borderRadius: innerCorner(corners.field, 4),
            minHeight: 40,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Text
            style={{
              color: index === i ? c.text : c.sub,
              fontSize: 14,
              fontWeight: index === i ? '600' : '400',
            }}
          >
            {name}
          </Text>
        </Pressable>
      ))}
    </View>
  )
}

export type ComputerLink = Target | { phonePair: true | 'link' | 'scan' }
type Props = {
  go: (target: ComputerLink) => void
}

export function useComputerRefresh() {
  const { notice, t } = useKit()
  const [refreshing, set] = useState(false)
  async function refresh() {
    if (refreshing) return
    set(true)
    try {
      await mobile.refresh()
    } catch {
      notice(t('刷新失败，请检查设备连接', 'Could not refresh. Check the connection.'))
    } finally {
      set(false)
    }
  }
  return { refreshing, refresh }
}

function NearbyResults({ go, onDevices }: Props & { onDevices: boolean }) {
  const { t } = useKit(),
    c = useColors()
  const directory = useDirectory()
  const { account, hosts, ready } = directory
  const linkMessage = linkNotice(directory, t)
  const expired = linkExpired(directory)
  const [checking, setChecking] = useState(false)
  const [found, setFound] = useState<NearbyComputer[]>()
  const [detail, select] = useState('')
  const [message, setMessage] = useState('')
  const serial = useRef(0)
  const local = Platform.OS === 'android'
  const firstVisit = (local || !!account) && ready && !onDevices && !hosts.length
  const active = useAppActive(firstVisit)
  const focused = useScreenFocused(firstVisit)
  // No polling or permissions prompts. Start one bounded native browse only
  // when the user actually visits the empty Computer tab. The camera and
  // account actions stay usable, even on networks without multicast.
  useEffect(() => {
    if (!active || !focused || serial.current) return
    const timer = setTimeout(() => {
      if (!serial.current) void refresh(true)
    }, 280)
    return () => clearTimeout(timer)
  }, [active, focused])
  useEffect(() => () => {
    if (serial.current) serial.current++
  }, [])
  async function refresh(quiet = false) {
    if (checking) return
    const ticket = ++serial.current
    select('')
    setChecking(true)
    setFound(undefined)
    setMessage('')
    try {
      const result = await discoverComputers({
        browse: local ? findNearby : undefined,
        link: account ? () => mobile.refresh(quiet ? 'discovery' : undefined) : undefined,
        reload: () => mobile.refresh('local'),
        current: () => ticket === serial.current,
        onNearby: setFound,
      })
      if (!result || ticket !== serial.current) return
      const { rows, moved, lanError, linkError } = result
      const latest = mobile.snapshot()
      const registered = latest.hosts
      if (moved) {
        setMessage(t('已核对电脑身份，正在连接新地址。', 'Computer verified. Reconnecting to its new address.'))
      } else if (linkNotice(latest, t)) {
        // The live directory below also follows resume and pull-to-refresh.
        // A LAN failure must not obscure the result of the account lookup.
        return
      } else if (lanError && (!quiet || !registered.length)) {
        setMessage(problem(lanError, t))
      } else if (
        onDevices &&
        registered.length &&
        !linkError &&
        rows.every((pc) => registered.some((h) => h.environmentId === pc.environmentId))
      ) {
        setMessage(t('未发现新电脑。', 'No new computers found.'))
      } else if (onDevices && !account && !rows.length && !linkError && !registered.length) {
        setMessage(t(
          '未找到附近电脑。可扫描电脑上的配对二维码，或在两端登录同一 Kivio Link 账号。',
          'No computers found nearby. Scan a pairing QR code or sign in to the same Kivio Link account on both devices.',
        ))
      }
    } catch (e) {
      if (ticket === serial.current) setMessage(problem(e, t))
    } finally {
      if (ticket === serial.current) setChecking(false)
    }
  }
  return (
    <View style={{ width: '100%', gap: 10 }}>
      {local && !onDevices && (
        <Button icon={ScanQrCode} label={t('扫码连接', 'Scan QR code')} onPress={() => go({ phonePair: 'scan' })} />
      )}
      {(local || account) && (
        <Button
          icon={RefreshCw}
          variant={onDevices || local ? 'secondary' : 'primary'}
          label={
            checking
              ? account && found
                ? t('正在核对账号设备…', 'Checking linked computers…')
                : t('正在查找电脑…', 'Looking for computers…')
              : found && !onDevices && local
                ? found.length || message || account ? t('重新查找电脑', 'Search again') : t('未发现电脑 · 重试', 'No computers found · Retry')
                : t('查找我的电脑', 'Find my computers')
          }
          busy={checking}
          onPress={() => void refresh()}
        />
      )}
      {!!message && !linkMessage && (
        <Text
          accessibilityLiveRegion="polite"
          style={{ fontSize: 14, lineHeight: 21, color: c.sub, textAlign: 'center' }}
        >
          {message}
        </Text>
      )}
      {!!linkMessage && (
        <Text
          accessibilityLiveRegion="polite"
          style={{ fontSize: 14, lineHeight: 21, color: c.text, textAlign: 'center' }}
        >
          {linkMessage}
        </Text>
      )}
      {found?.map((pc) => {
        // A DNS-SD name can be spoofed. Use the label and key of the authenticated
        // record, never transfer its credentials to the advertising address.
        const known = hosts.filter((h) => h.environmentId === pc.environmentId)
        const host = known.length === 1 ? known[0] : undefined
        if (host && onDevices) return null
        return (
          <View key={pc.address} style={{ borderRadius: corners.card, backgroundColor: c.surface, padding: 14, gap: 10 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={host ? {} : { expanded: detail === pc.address }}
              onPress={() => {
                if (host) return go({ hostId: host.key })
                if (pc.nativePairing) return go({ phonePair: 'scan' })
                select(detail === pc.address ? '' : pc.address)
              }}
              style={[row, { gap: 12, minHeight: 46 }]}
            >
              <Monitor size={21} color={c.blue} />
              <View style={{ flex: 1, gap: 3 }}>
                <Text numberOfLines={1} style={{ color: c.text, fontSize: 16, fontWeight: '600' }}>
                  {host?.label || pc.label}
                </Text>
                <Text style={{ color: c.sub, fontSize: 13 }}>
                  {host
                    ? t('打开工作区', 'Open workspace')
                    : pc.nativePairing ? t('扫码直连', 'Scan to connect') : t('同一网络', 'Same network')}
                </Text>
              </View>
              {pc.nativePairing && !host ? (
                <ScanQrCode size={19} color={c.blue} />
              ) : (
                <ChevronRight
                  color={c.sub}
                  size={17}
                  style={{ transform: [{ rotate: detail === pc.address ? '90deg' : '0deg' }] }}
                />
              )}
            </Pressable>
            {!host && detail === pc.address && (
              <>
                <Text style={{ fontSize: 14, lineHeight: 21, color: c.sub }}>
                  {t(
                    '在这台电脑的「设置 → 远程访问」中关联 Kivio Link 并允许远程访问，或在「网页访问」中生成 HTTPS 配对码。',
                    'Open Settings → Remote Access on this computer. Link it to Kivio Link and allow remote access, or generate an HTTPS pairing code under Web access.',
                  )}
                </Text>
                <Button label={t('扫描配对码', 'Scan pairing code')} onPress={() => go({ phonePair: 'scan' })} />
              </>
            )}
          </View>
        )
      })}
      {!onDevices && (
        <>
          {!local && (
            <Button
              icon={ScanQrCode}
              variant="secondary"
              label={t('扫码连接', 'Scan QR code')}
              onPress={() => go({ phonePair: 'scan' })}
            />
          )}
          <Button
            icon={account ? UserRound : Cloud}
            variant={account || local ? 'plain' : 'primary'}
            label={expired ? t('重新登录', 'Sign in again')
              : account ? t('切换账号', 'Switch account') : t('登录 Kivio Link', 'Sign in with Kivio Link')}
            onPress={() => go({ phonePair: 'link' })}
          />
        </>
      )}
    </View>
  )
}

export function ConnectStart({ go }: Props) {
  const c = useColors(),
    { t } = useKit()
  const directory = useDirectory()
  const { account } = directory
  const [help, show] = useState(false)
  return (
    <ScrollView
      contentContainerStyle={{
        flexGrow: 1,
        paddingHorizontal: 25,
        paddingBottom: 98,
        paddingTop: 24,
        justifyContent: 'center',
      }}
    >
      <View style={{ maxWidth: 420, width: '100%', alignSelf: 'center', alignItems: 'center' }}>
        <View style={[row, { gap: 13, marginBottom: 23 }]}>
          <View style={{ backgroundColor: c.surface, borderRadius: corners.card, padding: 16 }}>
            <Smartphone size={29} strokeWidth={1.6} color={c.text} />
          </View>
          <ArrowRightLeft color={c.sub} strokeWidth={1.6} size={18} />
          <View style={{ backgroundColor: c.tint, borderRadius: corners.card, padding: 14 }}>
            <Monitor size={33} strokeWidth={1.7} color={c.blue} />
          </View>
        </View>
        <Text
          accessibilityRole="header"
          style={{ color: c.text, fontWeight: '600', fontSize: 23, textAlign: 'center' }}
        >
          {t('连接电脑', 'Connect a computer')}
        </Text>
        <Text
          style={{
            color: c.sub,
            fontSize: 15,
            lineHeight: 23,
            textAlign: 'center',
            marginTop: 10,
            maxWidth: 330,
          }}
        >
          {t(
            '在电脑「设置 → 远程访问 → Kivio Link」登录同一账号，开启「允许远程访问本机」，确认下方显示「本机已在线」。',
            'On your computer, sign in to the same account in Settings → Remote Access → Kivio Link. Turn on remote access and check for “Online” below the switch.',
          )}
        </Text>
        {account && (
          <View
            style={[
              row,
              {
                marginTop: 18,
                backgroundColor: c.surface,
                borderRadius: corners.field,
                paddingHorizontal: 13,
                paddingVertical: 10,
                gap: 8,
                maxWidth: '100%',
              },
            ]}
          >
            <Cloud color={c.blue} size={16} />
            <Text style={{ color: c.sub, fontSize: 14 }}>
              {linkExpired(directory) ? t('登录已过期', 'Session expired') : t('已登录', 'Signed in')}
            </Text>
            <Text
              numberOfLines={1}
              ellipsizeMode="middle"
              style={{ color: c.text, fontWeight: '500', fontSize: 14, flexShrink: 1 }}
            >
              {account.email || account.relay}
            </Text>
          </View>
        )}
        <View style={{ width: '100%', marginTop: 22 }}>
          <NearbyResults key={JSON.stringify([account?.relay, account?.email])} go={go} onDevices={false} />
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: help }}
          onPress={() => show((v) => !v)}
          style={[row, { gap: 3, minHeight: 44, paddingHorizontal: 12 }]}
        >
          <Text style={{ fontSize: 13, color: c.sub }}>{t('在哪里找到二维码？', 'Where is the QR code?')}</Text>
          <ChevronRight color={c.sub} size={14} style={{ transform: [{ rotate: help ? '90deg' : '0deg' }] }} />
        </Pressable>
        {help && (
          <Text style={{ textAlign: 'center', fontSize: 14, color: c.sub, lineHeight: 21 }}>
            {pairingInstructions(t, Platform.OS === 'android')}
          </Text>
        )}
      </View>
    </ScrollView>
  )
}

export function Computers({ go }: Props) {
  const c = useColors(),
    { t } = useKit()
  const directory = useDirectory()
  const { hosts, account } = directory
  const { refresh, refreshing } = useComputerRefresh()
  if (!hosts.length) return <ConnectStart go={go} />
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 32 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={c.sub} />}
    >
      <PlainList>
        <Group title={t('我的电脑', 'My computers')}>
          {hosts.map((h) => (
            <Item
              key={h.key}
              icon={Monitor}
              title={h.label || h.machine}
              sub={[
                platform(h.os),
                h.kind === 'link' ? 'Kivio Link' : h.lanAddress ? t('局域网直连', 'Direct LAN') : 'HTTPS',
              ]
                .filter(Boolean)
                .join(' · ')}
              value={deviceStatus(h, t)}
              onPress={() => go({ hostId: h.key })}
            />
          ))}
        </Group>
        <Group title={t('添加电脑', 'Add a computer')}>
          <Item
            icon={Cloud}
            title={
              account
                ? t('Kivio Link 账号', 'Kivio Link account')
                : t('登录 Kivio Link', 'Sign in with Kivio Link')
            }
            sub={account ? (linkExpired(directory) ? t('登录已过期', 'Session expired') : t('已登录', 'Signed in'))
              + ' · ' + (account.email || account.relay) : undefined}
            onPress={() => go({ phonePair: 'link' })}
          />
          <Item
            icon={ScanQrCode}
            title={t('扫码连接', 'Scan QR code')}
            onPress={() => go({ phonePair: 'scan' })}
          />
        </Group>
        {(Platform.OS === 'android' || account) && (
          <NearbyResults key={JSON.stringify([account?.relay, account?.email])} go={go} onDevices />
        )}
      </PlainList>
    </ScrollView>
  )
}
