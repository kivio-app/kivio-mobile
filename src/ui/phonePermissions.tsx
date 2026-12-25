import { corners } from './corners'
import { MotionPress as Pressable } from './phoneMotion'
import React, { useState } from 'react'
import { AppState, PermissionsAndroid, Platform, ScrollView, Text, View } from 'react-native'
import {
  AppWindow,
  Battery,
  Bell,
  Bot,
  Camera,
  Check,
  ChevronDown,
  Cloud,
  Cpu,
  ListChecks,
  Mic,
  PanelTop,
  Settings,
  ShieldCheck,
  Smartphone,
  Wrench,
} from 'lucide-react-native'
import { phone, type PhoneView } from '../../modules/kivio-agent'
import { Toggle, useKit, useWindowMetrics } from './kit'
import { AnchorPopup } from './phoneMotion'
import { SlideMenu, useMenuTrigger } from './slideMenu'
import type { AnchorRect } from './popupPlacement'
import { PlainList, Group, Item, row, useColors } from './phoneKit'

type Props = {
  state: PhoneView
  perform: (kind: string, value?: string) => void
  request: (kind: 'microphone' | 'notifications' | 'camera') => void
  root: () => void
  pref: (key: string, value: string) => void
  reload: () => Promise<void>
  notice: (text: string) => void
}

type MenuGrant = {
  verified: boolean
  total: number
  granted: number
  missing: { id: string; name: string }[]
}

function useMenuGrant(connected: boolean, notice: (text: string) => void) {
  const {t} = useKit()
  const [menu, show] = useState<MenuGrant>()
  const [waiting, wait] = useState(false)
  const mounted = React.useRef(false)
  const request = React.useRef(false)
  const last = React.useRef(0)
  const reload = React.useCallback(async () => {
    if (!phone || !connected) return
    const run = ++last.current
    const next = JSON.parse(await phone.menuScope()) as MenuGrant
    if (mounted.current && run === last.current) show(next)
    return next
  }, [connected])
  React.useEffect(() => {
    mounted.current = true
    const update = () => void reload().catch(() => {})
    if (!connected) show(undefined)
    else update()
    const sub = AppState.addEventListener('focus', update)
    return () => {
      last.current++
      mounted.current = false
      sub.remove()
    }
  }, [connected, reload])
  const names = menu?.missing.map((app) => app.name) ?? []
  const summary = !connected
    ? undefined
    : !menu?.verified
      ? t("模块已连接","Module connected")
      : menu.total === 0
        ? t("没有支持菜单快捷方式的应用","No apps support this menu shortcut")
        : t('已启用 '+menu.granted+' / '+menu.total+' 个推荐应用', menu.granted+' of '+menu.total+' recommended apps enabled')
  const apply = async () => {
    if (!phone || !connected || request.current || !menu?.verified || !names.length) return
    request.current = true
    wait(true)
    try {
      const result = await phone.requestMenuScope(menu.missing.map((app) => app.id))
      if (!mounted.current) return
      const latest = await reload()
      if (!mounted.current) return
      if (latest?.verified && latest.missing.length === 0 && latest.total > 0) return
      if (result === 'pending') notice(t("请在 LSPosed 确认上一次申请。","Confirm the previous request in LSPosed."))
      else if (result === 'stale') notice(t("推荐应用有变化，请重新查看。","Recommendations changed. Check the list again."))
      else if (result === 'disconnected') notice(t("模块连接已断开。","Module disconnected."))
      else if (result !== 'review' || !latest?.verified || latest.granted === menu.granted)
        notice(t("尚未检测到新增授权，可在 LSPosed 管理器中核对。","No new access detected. Check LSPosed Manager."))
    } catch {
      if (mounted.current) notice(t("请在 LSPosed 管理器中核对应用。","Check the app selection in LSPosed Manager."))
    } finally {
      request.current = false
      if (mounted.current) wait(false)
    }
  }
  return { summary, waiting, names: connected && menu?.verified ? names : [], apply }
}

function TaskScreenPicker({state,pref}: Pick<Props, 'state'|'pref'>) {
  const {t, feedback}=useKit()
  const c=useColors()
  const {width,height,fontScale}=useWindowMetrics()
  const trigger=React.useRef<React.ElementRef<typeof View>>(null)
  const [anchor,set]=useState<AnchorRect>()
  const unavailable=state.active || !!state.device.background
  const locked=React.useRef(unavailable)
  locked.current=unavailable
  React.useEffect(()=>set(undefined),[width,height,fontScale,unavailable])
  const screens=[
    {id:'auto',name:t('自动','Auto'),hint:t('优先用副屏，不可用时先问我','Prefer a separate display. Ask before using this screen.')},
    {id:'visible',name:t('主屏','This screen'),hint:t('直接在当前屏幕操作','Let me watch and take over.')},
    {id:'background',name:t('副屏','Separate display'),hint:t('副屏不可用时等待设置','Wait for setup if unavailable.')},
  ]
  const current=screens.find(s=>s.id===state.prefs.taskSurface)??screens[0]
  const open=()=>trigger.current?.measureInWindow((x,y,width,height)=>{
    if(width && height && !locked.current){feedback('select');set({x,y,width,height})}
  })
  const slide=useMenuTrigger(open)
  const label=t('默认操作位置','Run phone tasks on')
  return <>
    <Item icon={AppWindow} title={label}
      disabled={unavailable} slide={slide.handlers}
      onPress={open}
      right={<View ref={trigger} collapsable={false} style={[row,{gap:3}]}>
        <Text style={{color:anchor?c.blue:c.sub,fontSize:14}}>{current.name}</Text>
        <ChevronDown size={16} color={anchor?c.blue:c.sub}/>
      </View>}/>
    {anchor && !unavailable && <AnchorPopup anchor={anchor} intent="details" cardWidth={Math.min(344,294*Math.max(1,fontScale))}
      estimatedHeight={Math.ceil(216*Math.max(1,fontScale))} onClose={()=>set(undefined)}>
      {(close,maxHeight)=><SlideMenu label={label} maxHeight={maxHeight} trigger={slide} close={close}
        items={screens.map(item=>({
          key:item.id, title:item.name, subtitle:item.hint, selected:current.id===item.id,
          run:()=>{if(!locked.current)pref('taskSurface',item.id)},
        }))}/>}
    </AnchorPopup>}
  </>
}

export function PhonePermissions({ state, perform, request, root, pref, reload, notice }: Props) {
  const { t } = useKit()
  const c = useColors(),
    d = state.device
  const menu = useMenuGrant(d.lsposed, notice)
  const [scopeBusy, setScopeBusy] = useState(false)
  const requestSystem = async () => {
    if (!phone || scopeBusy || !d.lsposed) return
    setScopeBusy(true)
    try {
      if (!d.systemScope) {
        const result = await phone.requestMenuScope(['system'])
        if (result !== 'review') notice(t('请在 LSPosed 管理器中检查系统框架作用域', 'Check the System Framework scope in LSPosed.'))
        else notice(t('请重启设备以载入系统模块', 'Restart your device to load the system module.'))
      }
      await reload()
    } catch {
      notice(t('暂时无法连接系统模块', 'Could not connect to the system module.'))
    } finally {
      setScopeBusy(false)
    }
  }
  React.useEffect(() => {
    if (!d.lsposed || d.systemDisplay) return
    const id = setTimeout(() => void reload().catch(() => {}), 1250)
    return () => clearTimeout(id)
  }, [d.lsposed, d.systemScope, d.systemDisplay])
  const [selecting, setSelecting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [selection, change] = useState<string[]>([])
  const flag = (title: string, enabled: boolean, tap: () => void) => (
    <Toggle accessibilityLabel={title} value={enabled} onValueChange={tap} />
  )
  function label(text: string, ok = false) {
    return (
      <View
        style={{
          borderRadius: corners.field,
          paddingVertical: 6,
          paddingHorizontal: ok ? 2 : 11,
          backgroundColor: ok ? 'transparent' : c.tint,
        }}
      >
        <Text style={{ fontSize: 13, fontWeight: '600', color: ok ? c.sub : c.blue }}>{text}</Text>
      </View>
    )
  }
  const P = PermissionsAndroid.PERMISSIONS
  const items = [
    {
      id: 'accessibility',
      icon: ListChecks,
      title: t("手机操控","Phone control"),
      on: d.accessibility && d.controlsLive,
      tap: () => perform('accessibility'),
    },
    {
      id: 'assistant',
      icon: Bot,
      title: t("默认数字助理","Default assistant"),
      on: state.assistant && d.voiceActive && d.voiceReady,
      tap: () => perform('assistant'),
    },
    {
      id: 'microphone',
      icon: Mic,
      title: t("麦克风","Microphone"),
      on: d.microphone,
      tap: () => request('microphone'),
      permission: P.RECORD_AUDIO,
    },
    {
      id: 'notifications',
      icon: Bell,
      title: t("任务通知","Task notifications"),
      on: d.notification,
      tap: () => request('notifications'),
      permission: Number(Platform.Version) >= 33 ? P.POST_NOTIFICATIONS : undefined,
    },
    {
      id: 'camera',
      icon: Camera,
      title: t("相机","Camera"),
      sub: t("扫码配对电脑","Scan a computer pairing code"),
      on: d.camera,
      tap: () => request('camera'),
      permission: P.CAMERA,
    },
    {
      id: 'battery',
      icon: Battery,
      title: t("后台运行","Background activity"),
      sub: t("在电池优化中允许后台任务","Allow background tasks in battery settings"),
      on: d.backgroundAllowed,
      tap: () => perform('batteryAccess'),
    },
  ]
  const missing = items.filter((x) => !x.on)
  const chosen = missing.filter((x) => selection.includes(x.id))
  function begin() {
    change(missing.map((x) => x.id))
    setSelecting(true)
  }
  async function batch() {
    if (busy) return
    setBusy(true)
    try {
      const permissions = chosen.flatMap((x) => (x.permission ? [x.permission] : []))
      if (permissions.length) {
        const checked = await Promise.all(permissions.map((p) => PermissionsAndroid.check(p)))
        const ask = permissions.filter((_, i) => !checked[i])
        if (ask.length) await PermissionsAndroid.requestMultiple(ask)
      }

      change([])
      setSelecting(false)
      await reload()
      const steps = chosen.filter((x) => !x.permission || (x.id === 'notifications' && !permissions.length))
      if (steps.length) {
        // Advance only when the user returns from the previous OS page and it is enabled.
        // Leaving it off or returning to a different screen ends this walkthrough.
        setQueue(steps.map((x) => x.id))
      }
    } catch {
      notice(t("暂时无法申请，请点单项管理","Open the permissions one at a time."))
    } finally {
      setBusy(false)
    }
  }
  const [queue, setQueue] = useState<string[]>([])
  const [waiting, setWaiting] = useState(false)
  React.useEffect(() => {
    if (!queue.length) return
    const target = items.find((x) => x.id === queue[0])
    if (!target || target.on) {
      setWaiting(false)
      setQueue(queue.slice(1))
      return
    }
    if (waiting) return
    const timer = setTimeout(() => {
      if (AppState.currentState === 'active') {
        setWaiting(true)
        target.tap()
      }
    }, 360)
    return () => clearTimeout(timer)
  }, [queue, waiting, state])
  React.useEffect(() => {
    if (!waiting) return
    const sub = AppState.addEventListener('change', (value) => {
      if (value === 'active') void reload()
    })
    return () => sub.remove()
  }, [waiting, reload])
  const auto = state.prefs.screenMode !== 'off' && state.prefs.screenMode !== 'manual'
  const changeScreen = () => pref('screenMode', auto ? 'off' : 'auto')
  const share = state.profile !== '' && state.prefs.wakeScreenProvider === state.profile
  const live = d.notification && d.promoted && state.prefs.island !== '0'
  const toggleLive = () => {
    if (!d.notification) return request('notifications')
    if (!d.promoted) return perform('liveSettings')
    return pref('island', live ? '0' : '1')
  }
  const decision = state.profiles.find((p) => p.id === state.decisionProfile)
  const taskAccess = () => perform(d.modelAccess ? 'forgetAccess' : 'allowElements', state.decisionProfile)
  const visibleText = () => perform(d.visibleAccess ? 'visibleOff' : 'visibleText', state.decisionProfile)
  const visibleImage = () => perform(d.visibleImages ? 'visibleText' : 'visibleImage', state.decisionProfile)
  const taskImages = () => perform(d.modelImages ? 'allowElements' : 'allowImages', state.decisionProfile)
  const shareScreen = () => pref('wakeScreenProvider', share ? '' : state.profile)
  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 36 }}>
      <PlainList>
        <View style={[row, { justifyContent: 'space-between', paddingVertical: 10 }]}>
          <Text style={{ color: c.sub, fontSize: 13 }}>
            {queue.length
              ? t('逐项设置 · 还剩 '+queue.length+' 项',queue.length+' remaining')
              : selecting
                ? t("选择需要的权限","Choose permissions")
                : t('常用权限  ','Permissions  ') + (items.length - missing.length) + ' / ' + items.length}
          </Text>
          {missing.length > 0 && (
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={
                queue.length
                  ? () => {
                      setQueue([])
                      setWaiting(false)
                    }
                  : selecting
                    ? () => setSelecting(false)
                    : begin
              }
            >
              {label(queue.length ? t("结束","Finish") : selecting ? t("取消","Cancel") : t("批量授权","Set up"))}
            </Pressable>
          )}
        </View>
        <Group>
          {items.map((x) => {
            const picked = selection.includes(x.id)
            const choosing = selecting && !x.on
            return (
              <Item
                key={x.id}
                icon={x.icon}
                title={x.title}
                sub={x.sub}
                right={
                  choosing ? (
                    <View
                      style={{
                        width: 23,
                        height: 23,
                        borderRadius: corners.pill,
                        borderWidth: 1,
                        borderColor: picked ? c.blue : c.line,
                        backgroundColor: picked ? c.blue : c.bg,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {picked && <Check size={16} color={c.onAccent} />}
                    </View>
                  ) : (
                    label(
                      x.on
                        ? t("已开启","On")
                        : x.id === 'accessibility' && d.accessibility
                          ? t("重新连接","Reconnect")
                          : state.assistant && x.id === 'assistant'
                            ? t("重新选择","Select again")
                            : t("开启","Enable"),
                      x.on,
                    )
                  )
                }
                onPress={
                  choosing
                    ? () => change(picked ? selection.filter((v) => v !== x.id) : [...selection, x.id])
                    : x.tap
                }
              />
            )
          })}
          {selecting && (
            <Item
              title={busy ? t("正在申请…","Requesting…") : t('依次申请 · '+chosen.length+' 项','Continue · '+chosen.length)}
              color={c.blue}
              disabled={!chosen.length || busy}
              onPress={() => void batch()}
            />
          )}
        </Group>
        <Group title={t("助手","Assistant")}>
          <TaskScreenPicker state={state} pref={pref}/>
          {Number(Platform.Version) >= 36 && (d.promoted || d.promotionSettings) && (
            <Item
              icon={AppWindow}
              title={t("实时通知","Live updates")}
              sub={t("任务进度由系统显示","Show task progress in system notifications")}
              onPress={toggleLive}
              right={d.notification && d.promoted ? flag(t("实时通知","Live updates"), live, toggleLive) : label(t("开启","Enable"), false)}
            />
          )}
          <Item
            icon={Smartphone}
            title={t("自动读取画面","Automatic screen reading")}
            sub={t("唤醒画面仅在内存暂存，用完即清除，最长 60 秒。查找联系人时可在本机识别所选窗口。与模型共享文字或图片需另行授权。","The wake screen stays in memory for up to 60 seconds and is cleared after use. Contact lookup can read the selected window on this device. Sharing text or images with a model requires separate permission.")}
            onPress={changeScreen}
            right={flag(t("自动读取画面","Automatic screen reading"), auto, changeScreen)}
          />
        </Group>
        {decision && decision.endpoint !== 'device' && (
          <Group title={t("手机操控 · ","Phone control · ") + decision.model}>
            <Item
              icon={Smartphone}
              title={t("读取前台控件","Read on-screen controls")}
              sub={t("与模型共享目标窗口的文字和位置，包括本机识别的联系人信息","Share text and positions from the selected window with the model, including locally recognized contact details.")}
              onPress={visibleText}
              right={flag(t("读取前台控件","Read on-screen controls"), d.visibleAccess, visibleText)}
            />
            {auto && d.visibleAccess && Number(Platform.Version) >= 34 && (
              <Item
                icon={AppWindow}
                title={t("按需查看应用画面","Use app screenshots")}
                sub={t("控件不足时仅发送目标窗口截图","Only share the target window if controls are insufficient")}
                onPress={visibleImage}
                right={flag(t("按需查看应用画面","Use app screenshots"), d.visibleImages, visibleImage)}
              />
            )}
            <Item
              icon={Cloud}
              title={t("读取后台控件","Read background controls")}
              sub={t("共享任务、整页文字和位置，供模型判断联系人和操作","Share the task, on-screen text and positions for contact and action decisions")}
              onPress={taskAccess}
              right={flag(t("读取后台控件","Read background controls"), d.modelAccess, taskAccess)}
            />
            {auto && (
              <Item
                icon={AppWindow}
                title={t("按需查看副屏","Use virtual screen images")}
                sub={t("文字不足时允许模型查看副屏截图","Let the model see the virtual display when text is insufficient")}
                onPress={taskImages}
                right={flag(t("按需查看副屏","Use virtual screen images"), d.modelImages, taskImages)}
              />
            )}
          </Group>
        )}
        {state.endpoint !== 'device' && !!state.profile && auto && (
          <Group title={t("对话 · ","Chat · ") + state.model}>
            <Item
              icon={Smartphone}
              title={t("按需查看唤醒画面","Use screen on wake")}
              sub={share ? t("回答需要时，可向此模型发送唤醒时的文字或截图","Share text or a screenshot with this model only when needed") : t("向此模型发送页面文字或截图前先询问","Ask before sharing text or a screenshot with this model")}
              onPress={shareScreen}
              right={flag(t("按需查看唤醒画面","Use screen on wake"), share, shareScreen)}
            />
          </Group>
        )}
        <Group title={t("系统增强","System access")}>
          {d.shizuku !== 'unavailable' && (
            <Item
              icon={AppWindow}
              title="Shizuku"
              sub={d.displayBackend === "shizuku" ? t("当前用于副屏","Selected for separate display")
                : d.shizuku === 'authorized' ? t("备用，优先使用 Root 和 LSPosed","Backup after Root and LSPosed") : undefined}
              right={label(
                { ready: t("授权","Grant"), authorized: t("已授权","Granted"), stopped: t("启动","Start"), absent: t("获取","Get") }[d.shizuku],
                d.shizuku === 'authorized',
              )}
              onPress={() => perform('shizuku')}
            />
          )}
          <Item
            icon={ShieldCheck}
            title="Root"
            sub={
              d.displayBackend === 'root'
                ? t("副屏首选，执行时复核授权","Preferred for separate display · verified on use")
                : d.root === 'configured'
                ? d.rootChecked
                  ? t("上次验证通过 ·","Last verified · ") + new Date(d.rootChecked).toLocaleString()
                  : t("已有授权记录","Past approval on file")
                : undefined
            }
            right={label(d.root === 'configured' ? t("重新验证","Verify again") : t("检测并授权","Check access"))}
            onPress={root}
          />
          {d.root === 'configured' && (
            <Item icon={Wrench} title={t("Root 工具","Root tools")} onPress={() => perform('power')} />
          )}
          <Item
            icon={Cpu}
            title="LSPosed"
            sub={d.systemDisplay ? (d.displayBackend === "root" ? t("系统副屏已连接，Root 无法连接时备用","System display ready as backup for Root")
              : t("系统副屏已连接","System display connected")) : menu.summary || (d.moduleManager ? t("在管理器中启用模块","Enable the module in LSPosed") : undefined)}
            right={d.moduleManager ? label(t("打开管理器","Open manager")) : label(d.lsposed ? t("已连接","Connected") : t("未连接","Disconnected"), true)}
            onPress={() => perform('lsposed')}
          />
          {d.lsposed && Number(Platform.Version) >= 34 && (
            <Item
              icon={AppWindow}
              title={t("系统框架副屏","System display")}
              sub={d.systemDisplay
                ? t("可在副屏启动应用，接管后可移到主屏","Launch apps on a separate display and move them to your phone.")
                : d.systemScope
                  ? t("系统模块尚未就绪，启用或更新后请重启设备","Restart after enabling or updating the module.")
                  : t("单独授权系统框架，重启后生效","Approve System Framework separately, then restart.")}
              right={label(d.systemDisplay ? t("已连接","Connected") : d.systemScope ? t("复查","Check") : t("申请","Request"), !!d.systemDisplay)}
              onPress={requestSystem}
              disabled={scopeBusy || d.systemDisplay}
            />
          )}
          {menu.names.length > 0 && (
            <Item
              icon={PanelTop}
              title={t("添加 Kivio 菜单","Add Kivio menu")}
              sub={
                menu.waiting
                  ? t("请在 LSPosed 中确认","Confirm in LSPosed")
                  : menu.names.slice(0,2).join(t('、', ', ')) + (menu.names.length > 2 ? t("等"," and more") : '')
              }
              right={label(menu.waiting ? t("等待确认","Pending") : t('申请 '+menu.names.length+' 项','Request · '+menu.names.length), menu.waiting)}
              onPress={menu.apply}
              disabled={menu.waiting}
            />
          )}
        </Group>
        <Group>
          <Item icon={Settings} title={t("系统应用信息","App info")} onPress={() => perform('permissions')} />
        </Group>
      </PlainList>
    </ScrollView>
  )
}
