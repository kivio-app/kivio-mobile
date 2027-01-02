import { corners } from './corners'
import { MotionPress as Pressable } from './phoneMotion'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { LaunchTarget } from './index'
import { LibraryDialog, PhoneDrawer, type LibraryEditor } from './phoneDrawer'
import { clearPhoneReading, PhoneTimeline } from './phoneTimeline'
import { canReviseReply, displayedPrompt, messageDraft, messageDraftBlock } from './phoneTextActions'
import { draftReason, PhoneTextMenu } from './phoneTextMenu'
import { applyDisplay, displayChange } from './replyState'
import { useAndroidImeTop } from './keyboardView'
import { terminalLayout } from '../development/controls'
import { WindowContext } from '../development/WindowContext'
import { usePhonePane, PhonePane, ReservePaneSwipe } from './phonePane'
import { utf8Bytes } from '../core/libraryRemote'
import { chatChoices, matchingChat, pastedChat, type ChatSource } from './chatReference'
import { usePrompt, FullAccess, PromptContent } from './prompts'
import { PhoneContext, usePhoneSwitch } from './phoneContext'
import {
  ActivityIndicator,
  Animated,
  AppState,
  BackHandler,
  Keyboard,
  PermissionsAndroid,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  AppWindow,
  PanelRight,
  Battery,
  Bluetooth,
  BookOpen,
  Bot,
  Pause,
  Play,
  Square,
  Bell,
  CalendarDays,
  CircleHelp,
  Clock,
  Cloud,
  Cpu,
  FilePlus2,
  FileText,
  FolderOpen,
  Globe,
  Image,
  ImagePlus,
  ListChecks,
  Monitor,
  CloudDownload,
  MessageSquare,
  Mic,
  Volume2,
  X,
  NotebookPen,
  Pencil,
  Pin,
  Plus,
  ScanLine,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  SquarePen,
  Terminal,
  Trash2,
  Wifi,
  Wrench,
} from 'lucide-react-native'
import {
  phone,
  type ArtImage,
  type Document,
  type PhoneView,
  type Progress,
  type Turn,
} from '../../modules/kivio-agent'
import { FlowContext, currentDirectory, useDirectory, type Page as FlowPage, type Target } from './flow'
import { WorkspaceIndex } from './workspaceIndex'
import { ComputerHome, type ComputerActions } from './computerHome'
import { homeFor as tabPages, isPhoneRoot, launchPhone, rootTab } from './phonePlaces'
import { Button, Field, useKit, useWindowMetrics, Toggle, Sheet as ControlSheet } from './kit'
import { progressDelay } from './phoneWork'
import { PhoneAbout } from './phoneAbout'
import { ChatGPTUsage, hasChatGPT } from './phoneChatGPT'
import { ArtAttachment, ArtModelChoices } from './phoneArt'
import {
  artReference, artResultImage, artScope, artTextPreview, callArt, createArtSelection, imageProfile, readArtResponse, referenceIssue,
  type ArtSelection,
} from './phoneArtState'
import { Tabletop } from './tabletop'
import { foldInputPlan, type FoldReader } from './foldInput'
import { Sparkles } from 'lucide-react-native'
import type { PhoneSkill, SkillBook } from '../../modules/kivio-agent'
import { SkillLibrary } from './skillLibrary'
import { enabledSkills, skillDraft } from './phoneSkills'
import { canRetryTask } from './phoneVisual'
import { spokenReply } from './phoneVisualBlock'
import { historyPanel } from './adaptive'
import {
  appendTranscript, phoneSession, pruneDrafts, readDraft, sameComposer, voiceOffset, writeDraft, type PhoneDrafts, type PhoneLanding, type LibraryResume,
} from './phoneDrafts'
import { useLibrary } from './libraryBrowser'
import { useDesktopCopies } from './desktopCopies'
import { BookOpen as LibraryBook } from 'lucide-react-native'
import { PhoneRecall } from './phoneRecall'
import { ThemeGallery } from './phoneWorkspace'
import { Bots } from './bots'
import { phoneCommand, type PhoneCommand } from './phoneShortcuts'
import type { ComposerShortcuts } from './phoneComposerShortcuts'
import { canSwitchChatMode, phoneChatMode, phoneStartRequest } from './phoneChatMode'
import { mobile } from '../core'
import {
  awaitingDirectory,
  decideComputer,
  dispatchComputer,
  dispatchOutcome,
  refreshDestinations,
  remoteBotTarget,
  mayHandoff,
  resolveOpening,
  resolveWorkspace,
  type ReceiptOutcome,
  type ComputerGoal,
  type ComputerOrigin,
  type DesktopTool,
  type Destination,
  type Dispatch,
} from './phoneRemote'
import { Computers, ComputerDestinations } from './phoneComputers'
import { approvalLabels, requiresReview } from './phoneIntent'
import { effortPicker } from './phoneSelection'
import {
  settingsColumn,
  Composer,
  Group,
  Icon,
  Item,
  Start,
  Top,
  row,
  useColors,
} from './phoneKit'
import { ReviewSlot, TaskStage } from './phoneStage'
import { taskSurface } from './phoneTaskTurn'
import { ReturnList, useDiscardChanges } from './phoneForms'
import { FollowUpChoices, GeneralSettings } from './phonePreferences'
import { WebSearchChoices } from './webSearchChoices'
import { webSearchTitle } from './webSearch'
import { PendingMessages, type PendingChoice, type PendingLine } from './phoneFollowUps'
import { PhonePermissions } from './phonePermissions'
import { navOnLeft, type PhonePage } from './phoneSelection'
import { ChatHeader } from './phoneMenus'
import { NavPill } from './phoneDock'
import { DockScene } from './dockTransition'
import { AppPicker, Providers } from './phoneLists'
import { ModelSettings, RolePicker } from './modelRoleList'
import { assignmentValue, phoneModels } from './modelRoles'
import { phoneStarters, phoneTrayHistory, samePhoneStarterView } from './starterPrompts'
import { TaskList } from './phoneSchedules'
import { Browser, Console, Handoff } from './phoneTools'

type Page =
  | 'skills'
  | 'providers'
  | 'tasks'
  | 'computers'
  | 'connections'
  | 'permissions'
  | 'assistantSettings'
  | 'bots'
  | 'themes'
  | 'dock'
  | 'chat'
  | 'settings'
  | 'files'
  | 'draft'
  | 'saved'
  | 'attach'
  | 'terminal'
  | 'browser'
  | 'handoff'
  | 'apps'
  | 'tools'
  | 'about'
  | 'memory'
  | 'rules'
  | 'rename'
type Sheet =
  | 'resources'
  | 'chatModel'
  | 'decision'
  | 'light'
  | 'followUp'
  | 'webSearch'
  | 'imageModel'
  | 'dispatch'
  | 'access'
  | 'confirmAccess'
  | 'deleteChat'
  | 'model'
  | 'mode'
  | 'appearance'
  | 'screen'
  | 'manage'
  | null
type Entry = {
  source?:'computer'
  spoken?: boolean
  text: string
  prompt: string
  ticket?: string
  action?: 'reveal' | 'submit' | 'background' | 'voice' | 'keyboard' | 'dictated' | 'restore' | 'bots' | 'phoneSetup' | 'schedules' | 'computer'
}
const bridge = phone!
function discardReference(id: string) {
  void callArt(bridge, 'discard', { id }).catch(() => {})
}
const pageTitles = (t: import('./kit').Translate): Record<Page, string> => ({
  skills: t('技能与习惯', 'Skills and habits'),
  chat: t('新建聊天', 'New chat'),
  tasks: t('定时任务', 'Schedules'),
  providers: t('模型管理', 'Model manager'),
  computers: t('电脑', 'Computers'),
  connections: t('管理连接','Manage connections'),
  permissions: t('权限管理', 'Permissions'),
  assistantSettings: t('手机助手', 'Phone assistant'),
  bots: t('数字员工', 'Bots'),
  themes: t('外观与主题', 'Appearance'),
  dock: t('工作台', 'Workspace'),
  settings: t('设置', 'Settings'),
  files: t('文件管理', 'Files'),
  draft: t('编辑文件', 'Edit file'),
  saved: t('本机文件', 'Local files'),
  attach: t('核对内容', 'Review content'),
  terminal: t('终端', 'Terminal'),
  browser: t('浏览网页', 'Browser'),
  handoff: t('交给电脑', 'Send to computer'),
  apps: t('打开应用', 'Open app'),
  tools: t('工具列表', 'Tools'),
  about: t('关于 Kivio', 'About Kivio'),
  memory: t('记忆', 'Memory'),
  rules: t('自定义指令', 'Instructions'),
  rename: t('重命名', 'Rename'),
})
const modalTitles = (t: import('./kit').Translate): Partial<Record<NonNullable<Sheet>, string>> => ({
  access: t('操作等级', 'Permissions'),
  dispatch: t('交给电脑', 'Send to computer'),
  resources: t('离线资源', 'Offline resources'),
  chatModel: t('对话模型','Chat model'),
  decision: t('决策模型', 'Planning model'),
  light: t('轻量模型','Lightweight model'),
  followUp: t('任务进行时', 'While a task runs'),
  webSearch: t('网页搜索', 'Web search'),
  imageModel: t('图片生成模型', 'Image generation model'),
  model: t('切换模型', 'Select a model'),
  mode: t('思考强度', 'Reasoning effort'),
  appearance: t('外观', 'Appearance'),
  screen: t('分析当前屏幕', 'Read screen'),
})

type DesktopTarget = Target | { phoneTab: 'Tasks' } | { phonePair: true | 'link' | 'scan' }
function TaskControls({
  state,
  perform,
}: {
  state: PhoneView['device']
  perform: (kind: string, id?: string) => void
}) {
  const c = useColors()
  const { t } = useKit()
  const permission = state.taskPhase === 'permission'
  const paused = state.taskPhase === 'paused'
  const control = (kind: string) => {
    if (state.taskKey) perform(kind, state.taskKey)
  }
  return (
    <View
      style={{
        marginHorizontal: 14,
        marginTop: 8,
        paddingHorizontal: permission ? 14 : 6,
        paddingVertical: permission ? 12 : 2,
        borderRadius: corners.card,
        backgroundColor: c.tint,
      }}
    >
      <View style={row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("查看任务详情","Task details")}
          onPress={() => perform('background')}
          style={[
            row,
            { flex: 1, minHeight: 40, gap: 8, paddingLeft: permission ? 0 : 7, paddingVertical: 5 },
          ]}
        >
          {permission ? (
            <ShieldCheck size={17} color={c.blue} />
          ) : paused ? (
            <Pause size={16} color={c.blue} />
          ) : (
            <ActivityIndicator size="small" color={c.blue} />
          )}
          <Text
            style={{ flex: 1, fontSize: 13, lineHeight: 19, color: c.text }}
            numberOfLines={permission ? undefined : 2}
          >
            {state.background}
          </Text>
        </Pressable>
        {!permission && state.taskKey && (
          <>
            <Icon
              icon={paused ? Play : Pause}
              label={paused ? t("继续手机任务","Resume task") : t("暂停手机任务","Pause task")}
              size={17}
              width={40}
              onPress={() => control(paused ? 'resumeTask' : 'pauseTask')}
            />
            <Icon
              icon={Square}
              label={t("停止手机任务","Stop task")}
              size={15}
              width={40}
              color={c.danger}
              onPress={() => control('stopTask')}
            />
          </>
        )}
      </View>
      {permission && (
        <View style={[row, { gap: 5, justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: 6 }]}>
          <Pressable accessibilityRole="button" onPress={() => control('stopTask')} style={{ padding: 10 }}>
            <Text style={{ color: c.sub, fontSize: 14 }}>{t("停止","Stop")}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => control('rememberTask')} style={{ padding: 10 }}>
            <Text style={{ color: c.text, fontSize: 14 }}>{t("始终允许此模型","Always allow this model")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => control('allowTask')}
            style={{ paddingVertical: 10, paddingHorizontal: 16, borderRadius: corners.field, backgroundColor: c.blue }}
          >
            <Text style={{ color: c.onAccent, fontWeight: '600', fontSize: 14 }}>{t("允许本次","Allow once")}</Text>
          </Pressable>
        </View>
      )}
    </View>
  )
}

function wakeStatus(d: PhoneView['device'], t: import('./kit').Translate) {
  if (!d.voiceActive) return t("请在默认数字助理里重新选择 Kivio","Choose Kivio again as your default assistant")
  if (!d.voiceReady) return t("系统还没有连接助理服务","The assistant service hasn’t connected yet")
  switch (d.voiceWindow) {
    case 'undelivered': return t("上次请求没有送达，点此重试","Last request not received. Tap to try again.")
    case 'missing': return t("上次请求已送达，窗口未显示","The request arrived but the window didn’t appear.")
    case 'rejected': return t("系统未能打开助手，点此重试","The assistant couldn’t open. Tap to retry.")
    case 'recovered': return t("上次唤醒已自动恢复","The last wake request recovered automatically.")
    case 'visible': return t("上次助手窗口已显示","Assistant opened successfully last time.")
    default: return undefined
  }
}

export function PhoneEntry({
  children,
  target,
}: {
  children: (handoff?: LaunchTarget, direct?: boolean) => React.ReactNode
  target?: LaunchTarget
}) {
  const frame = React.useContext(WindowContext)
  const restored = phone && !target && frame.recreated ? frame.mobile : undefined
  const [local, show] = useState(!!phone && !target && !restored)
  useLayoutEffect(() => frame.workspace(!local), [frame, local])
  const [remote, change] = useState<LaunchTarget | undefined>(target ?? restored)
  const [direct, setDirect] = useState(!!restored)
  const protectForm = useRef(false)
  const { notice, settings, preferencesReady, t, zh, change: updatePrefs } = useKit()
  const c = useColors()
  const english = !zh
  useEffect(() => {
    if (!phone || !preferencesReady) return
    const colors = {
      english, language: settings.language, guide:settings.followUp==='guide',
      bg: c.bg,
      ink: c.text,
      faint: c.sub,
      line: c.line,
      blue: c.blue,
      onBlue: c.onAccent,
      soft: c.surface,
      success:c.success,warning:c.warning,card:c.paper,secondary:c.secondary,strong:c.mute,
    }
    void bridge.style(JSON.stringify(colors)).catch(() => {})
  }, [preferencesReady, c.bg, c.text, c.sub, c.line, c.blue, c.onAccent, c.surface, c.success, c.warning, c.paper, c.secondary, c.mute, english, settings.language, settings.followUp])
  const [entry, incoming] = useState<Entry>()
  const [returnPage, returnTo] = useState<PhoneLanding | undefined>(() =>
    frame.recreated && frame.desktop ? 'computers' :
    phoneSession.landing() === 'chat' ? undefined : phoneSession.landing()
  )
  const drafts = useSyncExternalStore(phoneSession.subscribe, phoneSession.snapshot)
  const setDrafts = phoneSession.update
  const [transfer, retain] = useState('')
  useEffect(() => {
    if (phone && target) {
      // A public navigation link must never discard an editor, recording or
      // active confirmation. Don't replay a rejected link on a later switch.
      if ('quick' in target && protectForm.current) {
        notice(t("请先完成当前操作，再打开电脑快捷入口。","Finish the current action before opening a computer shortcut."))
        return
      }
      show(false)
      returnTo('chat')
      setDirect(false)
      change(target)
    }
  }, [target])
  useEffect(() => {
    if (!phone) return
    const check = () =>
      void bridge
        .incoming()
        .then((data) => {
          if (!data) return
          incoming(JSON.parse(data))
          returnTo('chat')
          show(true)
        })
        .catch(() => {})
    const sub = bridge.addListener('onIncoming', check)
    const active = AppState.addEventListener('change', (s) => {
      if (s === 'active') check()
    })
    check()
    return () => {
      sub.remove()
      active.remove()
    }
  }, [])
  // The navigator handles sheets, search, details and its tab history first.
  // Register before its passive back listener so the root returns to mobile.
  useLayoutEffect(() => {
    if (!phone || local) return
    const current = BackHandler.addEventListener('hardwareBackPress', () => {
      show(true)
      return true
    })
    return () => current.remove()
  }, [local])
  if (!phone) return <>{children(target)}</>
  if(!preferencesReady && local)return null
  return (
    <PhoneContext.Provider
      value={(text, target) => {
        if (target) {
          returnTo(tabPages[target])
          if (settings.resume) updatePrefs({ phoneHome: tabPages[target] })
        }
        if (text) returnTo('chat')
        if (text) incoming({ text, prompt:'', source:'computer' })
        show(true)
      }}
    >
      <DockScene visible={local} destination="Home">
        <PhoneScreen
          initialPage={entry?'chat':returnPage??launchPhone(settings.resume, settings.phoneHome)}
          protectForm={protectForm}
          entry={entry}
          clear={() => incoming(undefined)}
          drafts={drafts}
          setDrafts={setDrafts}
          transfer={transfer}
          retain={retain}
          desktop={(next) => {
            returnTo(next && 'phonePair' in next ? 'computers' : phoneSession.landing())
            setDirect(!!next)
            change(next)
            show(false)
          }}
        />
      </DockScene>
      <DockScene visible={!local} destination={returnPage && isPhoneRoot(returnPage) ? rootTab(returnPage) : 'Home'}>
        {children(remote, direct)}
      </DockScene>
    </PhoneContext.Provider>
  )
}

export function PhoneAgentButton({ connected }: { connected?: boolean }) {
  const back = usePhoneSwitch()
  const { t } = useKit()
  if (!phone || !back) return null
  return (
    <View style={connected && { marginHorizontal: 20, marginVertical: 8 }}>
      <Button
        icon={Smartphone}
        label={t('返回手机对话', 'Back to phone')}
        variant={connected ? 'secondary' : 'primary'}
        onPress={() => back()}
      />
    </View>
  )
}

function PhoneScreen({
  initialPage,
  protectForm,
  entry,
  clear,
  desktop,
  drafts,
  setDrafts,
  transfer,
  retain,
}: {
  initialPage: PhoneLanding
  protectForm: React.MutableRefObject<boolean>
  entry?: Entry
  clear: () => void
  desktop: (target?: DesktopTarget) => void
  drafts: PhoneDrafts
  setDrafts: React.Dispatch<React.SetStateAction<PhoneDrafts>>
  transfer: string
  retain: (v: string) => void
}) {
  const c = useColors()
  const { notice, settings, change, feedback, t, zh } = useKit()
  const english = !zh
  const labels=pageTitles(t), sheetLabels=modalTitles(t)
  const ask = usePrompt()
  const insets = useSafeAreaInsets()
  const [page, setPage] = useState<Page>(initialPage)
  // A botChat response can arrive after navigation, including another visit
  // to the same tab. Only the visit which opened the request may navigate.
  const botVisit = useMemo(() => ({ visible: false }), [page])
  useLayoutEffect(() => {
    botVisit.visible = page === 'bots'
    return () => { botVisit.visible = false }
  }, [botVisit, page])
  const remoteBotsFlow = useMemo(
    () => ({
      open(target: FlowPage) {
        if (!botVisit.visible) return
        const route = remoteBotTarget(target)
        if (route) desktop(route)
        else go('connections')
      },
      replace(target: FlowPage) {
        this.open(target)
      },
      back: () => previousPage(),
      showDraft: (hostId: string, conversationId: string) => desktop({ hostId, conversationId }),
      root: () => go('chat'),
      tab: (name: string) => {
        if (name === 'Tasks') go('tasks')
        else if (name === 'Settings') go('settings')
        else if (name === 'Bots') go('bots')
        else go('connections')
      },
      isVisible: () => botVisit.visible,
    }),
    [desktop, botVisit],
  )
  const [state, setState] = useState<PhoneView>()
  const [skipIn, skipMemoryIn] = useState<string>()
  const memoryScope = state?.id && JSON.stringify([state.id, state.profile, state.bot, state.draftGroup,
    state.turns[state.turns.length - 1]?.recordId])
  const skipRecall = !!skipIn && skipIn === memoryScope
  useEffect(() => { if (skipIn && !skipRecall) skipMemoryIn(undefined) }, [skipIn, skipRecall])
  const chatMode = useSyncExternalStore(phoneChatMode.subscribe, phoneChatMode.snapshot)
  const chatOnly = !!(chatMode.selected && state && sameComposer(chatMode.selected, state))
  const [live, setLive] = useState<Progress>()
  const [scheduleFocus,openSchedule]=useState<string>()
  const computerActions:ComputerActions=useRef(null)
  useLayoutEffect(() => phoneSession.visit(page), [page])
  const [sheet, setSheet] = useState<Sheet>(null)
  type ComputerRequest = Dispatch & { current: () => boolean }
  const [pendingPC, setPC] = useState<ComputerRequest>()
  const handoffEpoch = useRef(0)
  const consumedPicker = useRef(new WeakSet<ComputerRequest>())
  const submitted = useRef('')
  const directTurn = useRef<ComputerOrigin | null>(null)
  const ticket = useRef('')
  const settingsPosition = useRef(0)
  const confirmDiscard = useDiscardChanges()
  const navigation = useRef<Page[]>(initialPage === 'chat' ? [] : ['chat'])
  const marks = useRef(Promise.resolve())
  const skillBack = useRef<() => boolean>(null)
  const memoryBack = useRef<() => boolean>(null)
  const [recipe, prepareSkill] = useState<PhoneSkill>()
  const [manual, useOnce] = useState<{id:string; chat?:string; scope:string}>()
  const book = state?.skills
  const skill = !chatOnly && book && manual && manual.scope === book.scope && manual.chat === state?.id
    ? enabledSkills(book, zh).find(s=>s.id===manual.id) : undefined
  type Preview = Document & {suggested?:string; editing?:boolean; source?:ChatSource & {
    owner:string; before:string; draft:string; display:string
  }}
  const [preview, updatePreview] = useState<Preview>()
  const originalDoc = useRef<Preview | undefined>(undefined)
  const show = (doc?:Preview) => {
    originalDoc.current = doc
    updatePreview(doc)
  }
  const overLimit = React.useMemo(()=>!!preview && utf8Bytes(preview.text)>32768,[preview?.text])
  const [assistantInput, requestInput] = useState<Entry['action']>()
  const composer = useRef<React.ElementRef<typeof TextInput>>(null)
  const reader = useRef<FoldReader | null>(null)
  const draft = readDraft(drafts, state)
  const input = draft?.input ?? ''
  const attachment = draft?.attachment
  const referenceRoute = useRef(0)
  const [references] = useState(() => createArtSelection(discardReference))
  const selectedImage = useSyncExternalStore(references.subscribe, references.snapshot)
  const reference = state && !chatOnly && selectedImage && selectedImage.scope === artScope(state) ? selectedImage : undefined
  useLayoutEffect(() => {
    if (selectedImage && !reference) references.remove(selectedImage)
  }, [selectedImage, reference, references])
  useEffect(() => () => references.replace(), [references])
  const setInput = (value: React.SetStateAction<string>) => {
    if (state) setDrafts((old) => writeDraft(old, state, { input: value }))
  }
  const attach = (value: React.SetStateAction<Document | undefined>) => {
    if (state) setDrafts((old) => writeDraft(old, state, { attachment: value }))
  }
  const [busy, wait] = useState(false)
  const [recording, record] = useState(false)
  const windowSize = useWindowMetrics()
  const imeTop = useAndroidImeTop()
  const [viewport, measure] = useState(0)
  const keyboard = imeTop != null
  const terminalFocus = terminalLayout(imeTop == null ? undefined : imeTop-insets.top,windowSize.fontScale).focus
  const [apps, list] = useState<{ id: string; name: string }[]>([])
  const [item, inspect] = useState<PhoneView['history'][number]>()
  const originalText = useRef('')
  const [edit, modify] = useState('')
  function beginEdit(value:string) {
    originalText.current = value
    modify(value)
  }
  const [failure, fail] = useState('')
  const [dismissedTask, dismissTask] = useState('')
  const runningTask = !!state?.device.background
  const researching = !!state?.researching
  useEffect(() => {
    if (!runningTask && !researching) return
    if (runningTask) dismissTask('')
    let disposed = false
    let reading = false
    const timer = setInterval(async () => {
      if (reading || AppState.currentState !== 'active') return
      reading = true
      try {
        const { background, taskResult, taskPhase, taskKey, taskStage, researching: readingWeb } = JSON.parse(await bridge.taskStatus())
        if (
          !disposed &&
          (!!background !== runningTask ||
            !!readingWeb !== researching ||
            taskKey !== state?.device.taskKey ||
            (taskPhase === 'finished' && state?.device.taskPhase !== 'finished'))
        ) {
          await refresh()
          return
        }
        if (!disposed)
          setState((old) =>
            !old ||
            !old.device.background ||
            (background === old.device.background &&
              taskResult === old.device.taskResult &&
              taskPhase === old.device.taskPhase &&
              taskStage?.revision === old.device.taskStage?.revision)
              ? old
              : { ...old, device: { ...old.device, background, taskResult, taskPhase, taskKey, taskStage } },
          )
      } catch {
      } finally {
        reading = false
      }
    }, runningTask ? 350 : 600)
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, [runningTask, researching, state?.device.taskPhase, state?.device.taskKey])
  const [sent, followSubmission] = useState(0)
  const [speech, play] = useState('')
  const streamId = useRef(0)
  useEffect(() => {
    const done = bridge.addListener('onSpeechEnd', ({ ok }) => {
      play('')
      if (!ok) notice(t("朗读中断，请检查语音服务、密钥和网络。","Read aloud stopped. Check your speech service, key and network."))
    })
    return () => done.remove()
  }, [bridge])
  useEffect(() => {
    if (page === 'chat') return
    streamId.current++
    void bridge.endDictation(true).catch(() => {})
    record(false)
  }, [bridge, page])

  const locked = useRef(false)
  const active = !!state?.active
  const disabled = busy || active
  const offline = state?.endpoint === 'device'
  const endpoint = state?.endpoint?.replace(/\/chat\/completions$/, '')
  const latestView = useRef<PhoneView | undefined>(undefined)
  const refreshId = useRef(0)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      refreshId.current++
    }
  }, [])
  const revealAnswer = useRef(false)
  const refresh = useCallback(async () => {
    if (!mounted.current) return
    const id = ++refreshId.current
    // A focus refresh may race a card interaction. Read after the queued
    // display saves and discard any snapshot that started before another tap.
    let next: PhoneView
    let barrier: Promise<void>
    do {
      barrier = marks.current
      await barrier
      if (id !== refreshId.current) return
      next = JSON.parse(await bridge.view()) as PhoneView
      if (id !== refreshId.current) return
    } while (barrier !== marks.current)
    if (latestView.current && !sameComposer(latestView.current, next)) {
      streamId.current++
      void bridge.endDictation(true).catch(() => {})
      record(false)
      forget()
    }
    // A focus event can overtake the incoming event. Only the winning refresh
    // may scroll, after the current answer and its display state have arrived.
    if (revealAnswer.current) {
      revealAnswer.current = false
      clearPhoneReading(next)
      followSubmission((count) => count + 1)
    }
    if (!next.active || next.queueAnchor !== latestView.current?.queueAnchor) setLive(undefined)
    latestView.current = next
    phoneChatMode.refresh(next)
    setDrafts((old) => pruneDrafts(old, next))
    setState(next)
    fail('')
  }, [])

  useEffect(() => {
    const reload = () => void refresh().catch(() => fail(t("无法载入对话，请点按重试。","Couldn’t load this chat. Tap to retry.")))
    reload()
    const focusSub = AppState.addEventListener('focus', reload)
    const blurSub = AppState.addEventListener('blur', () => {
      directTurn.current = null
      handoffEpoch.current++
    })
    const activeSub = AppState.addEventListener('change', (s) => {
      if (s === 'active') reload()
      else {
        directTurn.current = null
        handoffEpoch.current++
      }
    })
    const off = Keyboard.addListener('keyboardDidHide', () => {
      if (composer.current?.isFocused()) composer.current.blur()
    })
    return () => {
      focusSub.remove()
      blurSub.remove()
      activeSub.remove()
      off.remove()
      void bridge.endDictation(true).catch(() => {})
      void bridge.speak('').catch(() => {})
    }
  }, [refresh])

  const progressRecord = state?.queueAnchor
  useEffect(() => {
    if (!active) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    let previous: string | undefined
    let frame: Progress | undefined
    let idleFrames = 0
    async function tick() {
      try {
        const data = await bridge.progress()
        if (disposed || !latestView.current?.active || latestView.current.queueAnchor !== progressRecord) return
        const hadProgress = !!frame
        const unchanged = data === previous && hadProgress
        if (!unchanged) {
          frame = data ? JSON.parse(data) : undefined
          previous = data
        }
        if (!frame || (frame.record && frame.record !== progressRecord)) {
          // A transient empty frame can also happen while native ownership
          // changes. Never reuse a different record. A refresh clears the
          // preview immediately on commit, cancellation or a new anchor.
          const wrongRecord = !!frame
          idleFrames = hadProgress ? 1 : idleFrames + 1
          frame = undefined
          await refresh()
          if (!disposed && (wrongRecord || idleFrames > 1) && latestView.current?.queueAnchor === progressRecord)
            setLive(undefined)
        } else {
          idleFrames = unchanged ? idleFrames + 1 : 0
          if (!unchanged) setLive(frame)
        }
      } catch {
        frame = undefined
        idleFrames++
        if (!disposed) fail(t("正在重新获取进度…","Refreshing progress…"))
      }
      if (!disposed) timer = setTimeout(tick, progressDelay(frame, AppState.currentState === 'active', idleFrames))
    }
    void tick()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [active, refresh, progressRecord])

  const approvalNames = approvalLabels(t)
  const level = (state?.prefs.approval || 'sensitive') as keyof typeof approvalNames
  function forget() {
    if (!ticket.current) return
    void bridge.forgetScreen(ticket.current).catch(() => {})
    ticket.current = ''
  }
  const switchHint = t('请先结束任务并处理排队消息。', 'Finish the task and clear queued messages first.')
  const toolsHint = t('仅聊天时不会执行操作。请先切换为自动。', 'Switch to Auto to run actions.')
  function sameChatMode() {
    const latest = latestView.current
    return mounted.current && phoneChatMode.snapshot() === chatMode && !!state && !!latest &&
      sameComposer(state, latest) && (!chatMode.selected || chatOnly) &&
      state.profile === latest.profile && state.bot === latest.bot && state.endpoint === latest.endpoint &&
      state.queueScope === latest.queueScope && state.queueAnchor === latest.queueAnchor
  }
  function toggleChatMode() {
    const current = latestView.current
    if (!current || !sameChatMode() || current.readonly) return
    if (locked.current || recording || !canSwitchChatMode(current)) return notice(switchHint)
    if (references.snapshot()) return notice(t('请先移除参考图。', 'Remove the reference image first.'))
    if (!chatOnly) {
      directTurn.current = null
      useOnce(undefined)
      forget()
    }
    phoneChatMode.choose(chatOnly ? undefined : current)
  }
  const [expanded, expandDock] = useState(false)
  const [typingMessage, setTypingMessage] = useState(false)
  const [reviewOwner, setReviewOwner] = useState('')
  function leaveComposer() {
    if (composer.current?.isFocused()) {
      composer.current.blur()
      Keyboard.dismiss()
    }
    if (expanded) expandDock(false)
  }
  const drawerBack = useRef<null | (() => boolean)>(null)
  const [libraryEditor, setLibraryEditor] = useState<LibraryEditor>()
  const [resumeLibrary, setResumeLibrary] = useState<LibraryResume>()
  const { recreated } = React.useContext(WindowContext)
  const restoringLibrary = useRef(recreated)
  const libraryDraft = useRef<LibraryEditor['draft']>(undefined)
  function editLibrary(editor?: LibraryEditor) {
    libraryDraft.current?.discard()
    libraryDraft.current = editor?.draft
    setResumeLibrary(undefined)
    setLibraryEditor(editor)
  }
  function closeLibraryEditor() {
    Keyboard.dismiss()
    editLibrary(undefined)
  }
  const [compact, setCompact] = useState(false)
  const divider = windowSize.divider
  const panelSize = historyPanel(
    windowSize.width - insets.left - insets.right,
    windowSize.height,
    windowSize.fontScale,
    divider,
  )
  const { hosts, ready: directoryReady } = useDirectory()
  const remoteBotCount = hosts.reduce((count, h) => count + h.bots.length, 0)
  const canAddToComputerDraft = useMemo(
    () => hosts.some((host) => host.status === 'online' && host.writable && host.threads.some((thread) => !thread.archived)),
    [hosts],
  )
  const destinations = useMemo(() => pendingPC && sheet === 'dispatch'
    ? refreshDestinations(hosts, pendingPC) : [], [pendingPC, sheet, hosts])
  const workspacesVisible = page === 'computers' && (!!hosts.length || !!divider)
  const pinned = divider || workspacesVisible || (page === 'chat' && !compact) ? panelSize : 0
  const activeTab = isPhoneRoot(page) ? rootTab(page) : undefined
  const pane = usePhonePane(
    page === 'chat' && !sheet && !expanded,
    (side) => {
      if (side === 'right') void refresh().catch(() => {})
    },
    pinned ? pinned + insets.left + (divider?.gap || 0) : 0,
    {
      active: activeTab, select: switchTab,
      enabled: !!state && !sheet && !expanded && !libraryEditor && !keyboard && !recording &&
        !typingMessage && !entry && !(page === 'chat' && !!reviewOwner && reviewOwner === state.id),
    },
  )
  useLayoutEffect(() => {
    if (!state || !restoringLibrary.current) return
    restoringLibrary.current = false
    const resume = phoneSession.library.restore(state, !entry && page === 'chat')
    if (!resume) return
    setResumeLibrary(resume)
    if (!pinned) pane.open('drawer')
  }, [!!state])
  function panel(next: Sheet, dispatched = false) {
    if (sheet === 'dispatch' && next !== sheet && pendingPC && !consumedPicker.current.has(pendingPC)) {
      consumedPicker.current.add(pendingPC)
      if (!dispatched) reportComputer(pendingPC.reportId, 'cancelled')
      setPC(undefined)
    }
    expandDock(false)
    pane.close()
    setSheet(next)
  }
  function open(next: Sheet | 'drawer' | 'right') {
    if (next === 'drawer' && panelSize) {
      panel(null)
      if (!divider) setCompact((v) => !v)
      return
    }
    if (next === 'drawer' || next === 'right') {
      setSheet(null)
      pane.open(next)
      return
    }
    Keyboard.dismiss()
    panel(next)
  }
  function go(next: Page, from: Page = page) {
    const stack = navigation.current
    if (next === 'chat') stack.length = 0
    else if (stack.includes(next)) stack.splice(stack.lastIndexOf(next))
    else if (from !== next) stack.push(from)
    navigate(next)
  }
  function navigate(next: Page) {
    if (next !== page) {
      handoffEpoch.current++
      referenceRoute.current++
    }
    Keyboard.dismiss()
    panel(null)
    setTypingMessage(false)
    if(settings.resume&&isPhoneRoot(next)&&settings.phoneHome!==next)change({phoneHome:next})
    setPage(next)
  }
  function back() {
    if (libraryEditor) {
      closeLibraryEditor()
      return true
    }
    if (expanded) {
      expandDock(false)
      return true
    }
    if ((pane.visible === 'drawer' || (pinned && !workspacesVisible && !pane.visible && !sheet)) && drawerBack.current?.())
      return true
    if (pane.close()) return true
    if (sheet) {
      panel(null)
      return true
    }
    if (page === 'chat') return false
    if (page === 'computers' && computerActions.current?.back())return true
    if (page === 'skills' && skillBack.current?.()) return true
    if (page === 'memory' && memoryBack.current?.()) return true
    if (page === 'rules' || page === 'rename' || page === 'draft' || page === 'attach') {
      if (busy) return true
      const changed = page === 'draft' || page === 'attach'
        ? preview?.name !== originalDoc.current?.name || preview?.text !== originalDoc.current?.text
        : edit !== originalText.current
      if (changed) {
        confirmDiscard(previousPage)
        return true
      }
    }
    previousPage()
    return true
  }
  function previousPage() {
    if (page === 'draft' || page === 'attach' || page === 'saved') show()
    if (page === 'memory' || page === 'rules' || page === 'rename') beginEdit('')
    navigate(navigation.current.pop() ?? 'chat')
  }
  useEffect(() => {
    const listener = BackHandler.addEventListener('hardwareBackPress', back)
    return () => listener.remove()
  })
  useEffect(() => {
    if (!entry || !state || libraryEditor) return
    if(entry.action==='schedules'){
      openSchedule(entry.prompt || undefined)
      if(page!=='tasks')go('tasks')
      clear()
      return
    }
    if (entry.action === 'restore') {
      if (!input.trim() && !attachment && !reference) {
        if (page !== 'chat') go('chat')
        setInput(entry.prompt)
      }
      clear()
      return
    }
    forget()
    ticket.current = entry.ticket || ''
    if (entry.action === 'reveal' || entry.action === 'dictated') {
      revealAnswer.current = true
      void refresh().catch(() => { revealAnswer.current=false; fail(t("无法载入对话，请点按重试。","Couldn’t load this chat. Tap to retry.")) })
    }
    if (entry.action === 'computer') {
      // An assistant handoff is a navigation request, never a composer request.
      // Preserve drafts and don't focus the old phone conversation on the way in.
      requestInput(undefined)
      go('chat')
      if (!state.desktopPending) void refresh().catch(() => fail(t('未能载入电脑任务。', 'Couldn’t load the computer task.')))
    } else if (entry.action === 'phoneSetup') {
      go('permissions', 'chat')
    } else if (entry.action === 'bots') {
      if (entry.prompt && !input.trim()) setInput(entry.prompt)
      go('bots', 'chat')
    } else if (entry.action === 'background') {
      go('chat')
      perform('background')
    } else if (entry.text.trim()) {
      const pc=entry.source==='computer'
      const doc={ name:pc?t('电脑回复','Computer reply'):t('来自其他应用','Shared text'), text:entry.text }
      // Carry an inert attachment. Do not replace a draft, invent a prompt or
      // silently truncate multi-byte text to fit the native document boundary.
      if(pc&&!attachment && !reference && utf8Bytes(doc.text)<=32768){
        attach(doc)
        go('chat')
        feedback('select')
      }else{
        show({...doc,suggested:entry.prompt})
        go('attach')
      }
    } else {
      go('chat')
      if (entry.action === 'submit') submitted.current = entry.prompt
      if (entry.action === 'dictated') {
        if ((input + ' ' + entry.prompt.trim()).trim().length > 8000)
          notice(t('合并后超过 8000 字，已保留原草稿。','Over 8,000 characters. Kept your original draft.'))
        else setDrafts(old => appendTranscript(old, state, input, input, entry.prompt, entry.spoken === true))
      }
      requestInput(entry.action === 'reveal' ? undefined : entry.action)
    }
    clear()
  }, [entry, !!state, !!libraryEditor])
  useEffect(() => {
    if (!assistantInput || !state || page !== 'chat') return
    const run = () => {
      if (AppState.currentState !== 'active') return
      requestInput(undefined)
      if (state.readonly) return notice(t("请先新建对话。","Start a new chat first."))
      if (assistantInput === 'submit') {
        const q = submitted.current
        submitted.current = ''
        if (disabled || !!input.trim() || attachment || references.snapshot()) {
          setInput([input, q].filter(Boolean).join(' ').slice(0, 8000))
          return notice(t("有未完成的内容，已放到输入框。","Unfinished text is in the message box."))
        }
        setInput(q)
        send(q)
      } else if (assistantInput === 'voice') void voice()
      else composer.current?.focus()
    }
    const onActive = AppState.addEventListener('change', (s) => {
      if (s === 'active') run()
    })
    const timer = setTimeout(run, 250)
    return () => {
      clearTimeout(timer)
      onActive.remove()
    }
  }, [assistantInput, page, state?.readonly, state?.id, disabled, input, attachment, chatMode])

  async function act(work: () => Promise<void>, why = t("未能完成，请检查存储空间和连接。","Check storage space and the connection.")) {
    if (locked.current) return
    locked.current = true
    wait(true)
    try {
      await work()
    } catch (e) {
      ask('Kivio', String(e).includes('CHAT_FULL') ? t("对话已满，请新建对话。","This chat is full. Start a new one.") : why)
    } finally {
      locked.current = false
      wait(false)
    }
  }
  const effortSerial = useRef(0)
  const changeEffort = (id: string, level: string) => {
    const request = ++effortSerial.current
    setState((old) => !old || old.profile !== id ? old : {
      ...old, reasoning: { ...old.reasoning, selected: level },
    })
    // Never let a slow native save drop a later release or restore a stale
    // selection on refresh. A provider change still invalidates the write.
    marks.current = marks.current.then(async () => {
      if (request === effortSerial.current) await bridge.effort(id, level)
    }).catch(() => {
      if (request !== effortSerial.current) return
      notice(t("模型已切换或不支持该强度，请重新选择。","The model changed or this level is unavailable. Pick another level."))
      void refresh().catch(() => fail(t("无法载入当前模型设置","Couldn’t load model settings.")))
    })
  }
  const pref = (name: string, value: string) =>
    void act(async () => {
      panel(null)
      await bridge.pref(name, value)
      await refresh()
    })
  function select(id = '') {
    if (disabled) return notice(t("请等待当前任务完成或先停止任务。","Finish or stop the current task first."))
    void act(async () => {
      forget()
      await bridge.select(id)
      if (!id || id !== latestView.current?.id) {
        references.replace()
        phoneChatMode.choose()
      }
      await refresh()
      go('chat')
    })
  }
  function configure(mode: string) {
    if (attachment || reference) return ask(t("请先移除当前附件，再配置模型。","Remove the attachment before setting up a model."))
    if (disabled) return notice(t("当前任务结束后可修改模型。","You can change the model after the current task."))
    panel(null)
    void act(async () => {
      await bridge.settings(mode)
      await refresh()
    }, t("无法打开模型设置。","Couldn’t open model settings."))
  }
  function choose(id: string, stay = false) {
    if (disabled) return notice(t("请先结束当前任务。","Finish the current task first."))
    if (id !== state?.profile && (attachment || reference)) return ask(t("请先移除当前附件，再切换模型。","Remove the attachment before switching models."))
    void act(async () => {
      if (id !== state?.profile) {
        if (state?.queue?.length || state?.device.background) {
          return notice(t('还有任务或排队消息，结束后再切换','Finish the task or clear the queue before switching'))
        }
        const before=state?.profiles.find(p=>p.id===state.profile)
        const next=state?.profiles.find(p=>p.id===id)
        forget()
        await bridge.choose(id)
        if (state?.turns.length && (before?.service||before?.id)!==(next?.service||next?.id)) {
          notice(t('已切换分组，旧消息保留在本机','Switched group. Earlier messages stay on this device.'))
        }
      }
      await refresh()
      if (stay) panel(null)
      else go('chat')
    },t('当前任务结束后可切换对话模型','You can switch chat models when the task ends'))
  }
  function chatOwner(view: PhoneView) {
    const folder = view.id ? view.history.find(row => row.id === view.id)?.folder : view.draftGroup
    if (folder === undefined || (folder && !view.groups.some(g => g.id === folder))) return
    return JSON.stringify([view.id, view.profile, view.bot, folder, view.model])
  }
  function reviewChat(source: ChatSource, draft: string) {
    const unavailable = t('无法引用这段对话。请检查所属分组、内容或对话状态。', 'This chat is unavailable. Check the group, contents or chat status.')
    const view = latestView.current
    const owner = state && chatOwner(state)
    if (!view || !owner || owner !== chatOwner(view) || !bridge.chatExcerpt || !sameChatMode() || page !== 'chat' ||
        view.bot || view.active || view.readonly || recording || locked.current ||
        !matchingChat(view, source.id, source.updated, source.folder)) return notice(unavailable)
    if (attachment || references.snapshot() || ticket.current || skill?.id === 'image-studio')
      return notice(t('请先移除已有附件或结束当前选择。', 'Remove the current attachment or selection first.'))
    const epoch = ++referenceRoute.current
    Keyboard.dismiss()
    void act(async () => {
      const text = await bridge.chatExcerpt!(source.id, source.updated)
      const latest = latestView.current
      const current = readDraft(phoneSession.snapshot(), latest)
      const row = latest && matchingChat(latest, source.id, source.updated, source.folder)
      if (!latest || !row || latest.active || latest.readonly || !sameChatMode() || owner !== chatOwner(latest) ||
          referenceRoute.current !== epoch || AppState.currentState !== 'active' || current?.input !== input ||
          current.attachment || references.snapshot() || ticket.current || !text?.trim()) return notice(unavailable)
      const folder = latest.groups.find(item => item.id === row.folder)
      const display = [folder?.name, row.title].filter(Boolean).join(' · ')
      show({ name: t('对话摘录.txt', 'Chat excerpt.txt'), text, source: {
        id: row.id, updated: row.updated, folder: row.folder, owner, before: input, draft, display,
      } })
      go('attach')
    }, unavailable)
  }
  function pick(image = false, fromShortcut = false) {
    open(null)
    void act(
      async () => {
        const raw = await bridge.document(image ? ':image' : '')
        if (raw) {
          const latest = latestView.current
          if (fromShortcut && (!sameChatMode() || !latest || latest.active || latest.readonly ||
              readDraft(phoneSession.snapshot(), latest)?.attachment || ticket.current || references.snapshot())) {
            return notice(t('对话或附件已变更，请重新选择。', 'The chat or attachment changed. Choose again.'))
          }
          show(JSON.parse(raw))
          go('attach')
        }
      },
      image
        ? t("未识别到文字。请检查 Google Play 服务是否可用，首次使用需联网准备。","No text found. Check Google Play services and go online for the first run.")
        : t("请选择不超过 32 KiB 的 UTF-8 文本文件。","Choose a UTF-8 text file up to 32 KiB."),
    )
  }
  function imageHint(current: PhoneView) {
    if (!bridge.art) return t('请更新应用以使用图片功能。', 'Update the app to use image features.')
    switch (referenceIssue(current)) {
      case 'model': return t('请先在设置中选择图片生成模型。', 'Choose an image generation model in Settings first.')
      case 'skill': return t('图片生成技能已停用，请在技能中启用。', 'Enable image generation in Skills first.')
      case 'offline': return t('请先切换到在线对话模型。', 'Switch to an online chat model first.')
      case 'review': return t('请先处理上一条图片请求。', 'Review the previous image request first.')
      case 'busy': return switchHint
    }
  }
  function attachReference(previous?: ArtImage) {
    const current = latestView.current
    if (!current || !sameChatMode() || chatOnly || page !== 'chat' || locked.current || recording) return
    const issue = imageHint(current)
    if (issue) return notice(issue)
    if (current.device.background || current.queue?.length || current.revising) return notice(switchHint)
    if (attachment || ticket.current || (skill && skill.id !== 'image-studio'))
      return notice(t('请先处理附件、唤醒截图或指定的其他技能。', 'Finish the attachment, wake screenshot or other selected skill first.'))
    // Android's system image picker temporarily backgrounds this Activity.
    // Only navigation or a different composer invalidates its local result.
    const epoch = referenceRoute.current
    const scope = artScope(current)
    const before = references.snapshot()
    const take = (image: ArtImage, staged: boolean) => {
      const latest = latestView.current
      const next = { image, staged, scope }
      if (!latest || !sameChatMode() || epoch !== referenceRoute.current || references.snapshot() !== before ||
          readDraft(phoneSession.snapshot(), latest)?.attachment || ticket.current || !artReference(latest, next)) {
        if (staged) discardReference(image.id)
        if (mounted.current) notice(t('对话或图片已变化，请重新选择。', 'The chat or image changed. Select again.'))
        return
      }
      references.replace(next)
      requestAnimationFrame(() => {
        if (sameChatMode() && references.snapshot() === next && AppState.currentState === 'active')
          composer.current?.focus()
      })
    }
    if (previous) return take(previous, false)
    open(null)
    void act(async () => {
      const result = readArtResponse(await callArt(bridge, 'pick', {}))
      if (result.status === 'cancelled') return
      if (result.image) take(result.image, true)
      else notice(result.status === 'busy' ? switchHint :
        t('无法读取参考图，请选择另一张。', 'Could not read this image. Choose another.'))
    }, t('无法选择参考图，请重试。', 'Could not choose an image. Try again.'))
  }
  const [installing, installState] = useState('')
  useLayoutEffect(() => {
    protectForm.current =
      !!sheet || !!libraryEditor || busy || recording || !!installing || !!entry ||
      !['chat', 'bots', 'settings', 'computers', 'tasks', 'permissions'].includes(page)
    return () => { protectForm.current = false }
  }, [protectForm, sheet, libraryEditor, busy, recording, installing, entry, page])
  function install(download = false) {
    if (disabled || installing) return
    void act(
      async () => {
        let disposed = false
        const timer = setInterval(
          () =>
            void bridge
              .resourceProgress()
              .then((v) => {
                if (!disposed && v) installState(v)
              })
              .catch(() => {}),
          450,
        )
        installState(download ? t("正在下载…","Downloading…") : t("请选取资源文件…","Choose a resource file…"))
        try {
          if (download) await bridge.provision()
          else if (!(await bridge.document(':resource'))) return
          await refresh()
          notice(t("离线资源已就绪","Offline resources are ready."))
        } finally {
          disposed = true
          clearInterval(timer)
          installState('')
        }
      },
      download
        ? t("下载未完成，请检查网络或尝试从本地导入。","Download incomplete. Check your connection or import a local file.")
        : t("无法导入，请检查文件是否完整以及剩余存储空间。","Check the file and available storage before importing again."),
    )
  }
  // A launch belongs to the visible submitter only. A completed request in
  // history (or an answer received while away) must never steal the foreground.
  useEffect(() => {
    if (chatOnly || page !== 'chat' || pane.visible || sheet || libraryEditor || expanded || entry) directTurn.current = null
    const current = directTurn.current
    if (!current || busy || active || !state || state.foregroundTurn !== current.key) return
    directTurn.current = null
    const action = state.turns.at(-1)?.action
    if (
      action &&
      level === current.level &&
      AppState.currentState === 'active' &&
      performance.now() - current.started < 45000 &&
      !state.readonly
    )
      perform(action.kind, action.value, current.key)
  }, [state, active, busy, page, pane.visible, sheet, libraryEditor, expanded, entry, level, chatOnly])

  function perform(kind: string, value = '', auto?: string) {
    if (auto && (!sameChatMode() || chatOnly)) return
    if (kind === 'phoneSetup') return go('permissions')
    if (kind === 'background' && !value && !state?.device.background) {
      go('chat')
      // Use the same conversation composer for suggestions, shortcuts and voice.
      if (!input.trim()) setInput(t("在后台帮我","In the background, please "))
      setTimeout(() => composer.current?.focus(), 220)
      return
    }
    if (kind === 'lsposed') notice('')
    if (kind === 'linux' && !state?.linuxInstalled) return open('resources')
    panel(null)
    void act(async () => {
      try {
        if ((sheet || keyboard) && kind === 'background')
          await new Promise<void>((resolve) => setTimeout(resolve, 205))
        if ((auto || (kind === 'background' && value)) && (!sameChatMode() || chatOnly)) return
        if (auto) {
          await bridge.launchTurn(auto)
          await refresh()
          return
        }
        await bridge.perform(kind, value)
        if (
          [
            'reviewMessage',
            'cancelMessage',
            'pauseTask',
            'resumeTask',
            'stopTask',
            'allowTask',
            'rememberTask',
            'forgetAccess',
            'allowElements',
            'allowImages',
            'visibleText',
            'visibleImage',
            'visibleOff',
          ].includes(kind)
        )
          await refresh()
        if (kind === 'background' && value) {
          dismissTask('')
          // A ready device can return to chat before a focus event reaches React.
          setTimeout(() => void refresh().catch(() => {}), 390)
        }
      } catch (e) {
        if (kind === 'reviewMessage' || kind === 'cancelMessage') {
          await refresh()
          return notice(t("该消息已失效，请查看任务状态。","This request expired. Check its status."))
        }
        if (kind === 'prepareTask' || kind === 'onScreen') {
          await refresh()
          return notice(t("原任务已失效，请从对话重新发送。","This task expired. Send it again from the chat."))
        }
        if (kind === 'alarm' && String(e).includes('ALARM_EXPIRED')) return notice(t("闹钟时间已过，请重新说一次时间。","That time has passed. Give a new alarm time."))
        if (kind === 'lsposed') return notice(t("请从 LSPosed 通知或桌面快捷方式打开管理器","Open LSPosed Manager from its notification or home screen shortcut."))
        if (kind === 'batteryAccess' || kind === 'liveSettings') return await bridge.perform('permissions', '')
        if (kind === 'tts') {
          notice(t("本机没有此快捷入口，请在系统设置中搜索文字转语音","Search for text-to-speech in system settings."))
          return await bridge.perform('system', '')
        }
        if (kind === 'assistant') return await bridge.perform('defaults', '')
        if (kind === 'app') {
          list(JSON.parse(await bridge.applications()))
          go('apps')
          return notice(t("未找到该应用，请选择手机上已有的应用。","Choose an app installed on this phone."))
        }
        throw e
      }
    }, t("设备未提供这项系统功能。","This device does not support that system feature."))
  }
  function rootAccess() {
    void act(async () => {
      const result = await bridge.requestRoot()
      await refresh()
      notice(
        {
          verified: t("Root 验证通过 · UID 0","Root verified · UID 0"),
          timeout: t("验证超时，可稍后重试","Verification timed out. Try again later."),
          missing: t("系统未提供可执行的 su","No usable su command found."),
          unverified: t("本次未能验证 Root，请检查管理器记录","Couldn’t verify Root. Check your manager’s logs."),
        }[result],
      )
    }, t("暂时无法请求 Root。","Can’t request Root right now."))
  }
  function requestAccess(kind: 'microphone' | 'notifications' | 'camera') {
    void act(async () => {
      const manage = () => bridge.perform(kind === 'notifications' ? 'notifications' : 'permissions', '')
      const permission =
        kind === 'camera'
          ? PermissionsAndroid.PERMISSIONS.CAMERA
          : kind === 'microphone'
            ? PermissionsAndroid.PERMISSIONS.RECORD_AUDIO
            : PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      if (
        Platform.OS !== 'android' ||
        (kind === 'notifications' && Platform.Version < 33) ||
        (await PermissionsAndroid.check(permission))
      )
        return manage()
      // When Android suppresses the prompt, open the app's system controls. A dismissal
      // of a visible prompt is a refusal, so stay on this page until the next tap.
      let prompted = false
      const sub = AppState.addEventListener('blur', () => {
        prompted = true
      })
      try {
        const result = await PermissionsAndroid.request(permission)
        if (!prompted && result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) await manage()
      } finally {
        sub.remove()
        await refresh()
      }
    }, t("暂时无法请求权限，请在应用信息中查看。","Check permissions in system app info."))
  }
  function showApps() {
    void act(async () => {
      list(JSON.parse(await bridge.applications()))
      go('apps', page)
    })
  }
  function save(doc: Document) {
    void act(async () => {
      const name = await bridge.save(doc.name, doc.text)
      const text = await bridge.open(name)
      if (text !== doc.text) throw Error('verify')
      show({ name, text })
      await refresh()
      go('saved','saved')
      notice(t("已保存到本机","Saved on this device"))
    }, t("保存失败，请检查内容和存储空间。","Check the content and available storage."))
  }
  function reportComputer(id: string | undefined, outcome: ReceiptOutcome) {
    if (!id) return
    // Recording the result cannot trigger a retry or change the destination.
    void bridge.computerReceipt(id, outcome).then((saved) => {
      if (saved && AppState.currentState === 'active') return refresh()
    }).catch(() => {})
  }
  function dispatch(target: Destination, request: ComputerRequest) {
    if (locked.current || AppState.currentState !== 'active' || consumedPicker.current.has(request)) return
    const { text, tool, reportId } = request
    // A manual tap in the picker establishes fresh focus, never a new
    // source conversation. A background/foreground cycle invalidates a send.
    const epoch = handoffEpoch.current
    const current = () => epoch === handoffEpoch.current && request.current()
    panel(null, true)
    if (!current()) {
      reportComputer(reportId, 'changed')
      return notice(t('原对话已变化或请求已过期，未发送。', 'The chat changed or the request expired. Nothing sent.'))
    }
    if (tool || !text.trim()) {
      const hosts = mobile.snapshot().hosts
      const next = tool ? { route: resolveWorkspace(hosts, target, tool), at: undefined } : resolveOpening(hosts, target)
      if (!next?.route && !next?.at) {
        reportComputer(reportId, 'changed')
        return notice(t("电脑或工作区已变化，请刷新后重试。","The computer or workspace changed. Refresh and retry."))
      }
      if (next.at) {
        change({ workspace: next.at })
        go('computers')
      } else desktop(next.route)
      reportComputer(reportId,'opened')
      return
    }
    void act(async () => {
      let next: Target
      try {
        next = await dispatchComputer(mobile, target, text, current)
      } catch (error) {
        const status = dispatchOutcome(error)
        reportComputer(reportId, status)
        if (!current()) return
        if (status === 'changed') {
          setInput(value => value.trim() ? value : text)
          return notice(t('未发送。请核对电脑连接和目标对话。', 'Not sent. Check the connection and the destination chat.'))
        }
        return notice(status === 'failed'
          ? t('电脑收到消息，但执行失败。请查看电脑会话。', 'The computer received the message but execution failed.')
          : t('未确认电脑是否收到，请先核对会话。', 'Delivery unconfirmed. Check the desktop chat first.'))
      }
      reportComputer(reportId, 'submitted')
      if (!current()) return
      setInput((current) => (current.trim() === text.trim() ? '' : current))
      feedback('confirm')
      desktop(next)
    }, t("请核对电脑的连接、对话和发送记录。为避免重复，没有自动重试。","Check the computer, chat and sent items. No automatic retry to avoid duplicates."))
  }
  // Wait for the first live workspace snapshot before consuming the one-shot
  // ticket. A slow or unavailable peer still gets a recoverable manual picker.
  const canHandoff = !chatOnly && !!state?.desktopPending && !active && !busy && page === 'chat' &&
    !pane.visible && !sheet && !libraryEditor && !expanded && !entry
  const waitingForHost = canHandoff && awaitingDirectory(directoryReady, hosts)
  const [timedOutAnchor, setTimedOutAnchor] = useState<string>()
  const hostAnchor = JSON.stringify([state?.id, state?.queueAnchor])
  const checkingHost = waitingForHost && timedOutAnchor !== hostAnchor
  useEffect(() => {
    if (!waitingForHost) {
      setTimedOutAnchor(undefined)
      return
    }
    const timer = setTimeout(() => setTimedOutAnchor(hostAnchor), 2700)
    return () => clearTimeout(timer)
  }, [waitingForHost, hostAnchor])
  // Only the native model planner can issue a one-shot computer handoff.
  // Resolve the original words locally, without exposing the computer directory.
  useEffect(() => {
    if (!state || !canHandoff || checkingHost || AppState.currentState !== 'active') return
    const started = performance.now()
    const epoch = handoffEpoch.current
    const sourceCurrent = () => {
      const current = latestView.current
      const elapsed = performance.now() - started
      return elapsed >= 0 && elapsed < 300_000 && AppState.currentState === 'active' && sameChatMode() &&
        !chatOnly && !!current && !current.readonly && !current.active &&
        (current.prefs.approval || 'sensitive') === level
    }
    void bridge
      .takeComputer()
      .then((message) => {
        if (!message) return
        const goal = JSON.parse(message) as ComputerGoal
        if (!sourceCurrent() || epoch !== handoffEpoch.current)
          return reportComputer(goal.reportId, 'changed')
        const target = decideComputer(mobile.snapshot().hosts, goal, currentDirectory().hosts, settings.workspace)
        if (!target?.matches.length) {
          reportComputer(goal.reportId, 'missing')
          setInput((current) => (current.trim() ? current : goal.prompt))
          go('computers')
          notice(t("没有找到对应的工作区，原指令保留在对话中。","No matching workspace. Your request is still in the chat."))
          return
        }
        const current = latestView.current
        const visible = AppState.currentState === 'active' && !!current && !current.readonly &&
          current.id === state.id && current.queueAnchor === state.queueAnchor
        const origin = directTurn.current
        directTurn.current = null
        const request = { ...target, reportId: goal.reportId, current: sourceCurrent }
        if (target.direct && mayHandoff(goal, origin, level, visible, performance.now()))
          return dispatch(target.matches[0], request)
        setPC(request)
        open('dispatch')
      })
      .catch(() => notice(t("未交给电脑，请重新核对。","Not sent to the computer. Check the destination.")))
  }, [state, canHandoff, checkingHost, level, settings.workspace])
  function skills(draft?:PhoneSkill) {
    if(!book)return notice(t("请更新应用后重试","Update the app and try again."))
    prepareSkill(draft)
    go('skills')
  }
  function pinSkill(item?:PhoneSkill) {
    if (!state || !book || state.readonly) {
      notice(t("请先新建对话","Start a new chat first"))
      return false
    }
    const hint = item && (!sameChatMode() || chatOnly) ? toolsHint
      : item?.id === 'image-studio' ? imageHint(state)
      : item && reference ? t('请先移除参考图。', 'Remove the reference image first.') : undefined
    if (hint) {
      notice(hint)
      return false
    }
    useOnce(item?{id:item.id,scope:book.scope,chat:state.id}:undefined)
    return true
  }
  function chooseSkill(item?:PhoneSkill){
    if (!pinSkill(item)) return
    if(!input.trim() && item?.starter && item.id !== 'image-studio')setInput(item.starter)
    go('chat')
    requestAnimationFrame(()=>composer.current?.focus())
  }
  async function saveBook(value:SkillBook, operation?: 'merge'|'undo'){
    let saved=false
    await act(async()=>{
      try{
        await bridge.pref('skillbook',JSON.stringify(operation?{...value,[operation]:true}:value))
        saved=true
      }finally{await refresh()}
    },t("技能已更新，请查看最新内容后重试。","The skill changed. Review it before trying again."))
    return saved
  }
  const sameTask = !!state && !!state.device.background && !!state.turns.at(-1)?.task &&
    !state.turns.at(-1)?.reported && (!state.device.taskKey || state.device.taskKey===state.turns.at(-1)?.task)
  const canFollow = !chatOnly && !state?.revising && (active || sameTask)
  const followMode = settings.followUp ?? 'queue'
  function queueAction(op: PendingChoice|'queue'|'guide',item?:PendingLine,approved=false) {
    if (!sameChatMode() || chatOnly) return notice(toolsHint)
    if (!state?.id || busy || locked.current) return
    const fresh = !item
    const text = (item?.text ?? input).trim()
    if (!text) return
    if (op === 'edit' && (input.trim() || attachment || reference))
      return notice(t('请先处理输入框中的草稿','Finish your draft first'))
    if (fresh && (attachment || ticket.current || references.snapshot()))
      return notice(t('附件和唤醒截图只用于当前一条消息，请单独发送','Send attachments or a wake screenshot separately'))
    if (!approved && op!=='remove' && op!=='edit' && requiresReview(level,!offline,false))
      return ask(t('提交给模型？','Ask the model?'),offline ? t('仅在本机处理','Process on this device') : state.model + ' · ' + endpoint, [
        { text:t('取消','Cancel'), style:'cancel' },
        { text:t('确认','Confirm'), onPress:()=>queueAction(op,item,true) },
      ])
    void act(async()=>{
      await marks.current
      if (!sameChatMode() || phoneChatMode.snapshot().selected) return
      const outcome=await bridge.followup(op==='edit'?'remove':op, JSON.stringify({
        chat:state.id,anchor:state.queueAnchor,scope:state.queueScope,id:item?.id,text,skill:fresh?skill?.id:undefined,
      }))
      if(fresh){
        useOnce(undefined)
        setInput(old=>old.trim()===text?'':old)
        Keyboard.dismiss()
      }else if(op==='edit'){
        setInput(text)
        setTimeout(()=>composer.current?.focus(),100)
      }
      if(outcome==='first')notice(t('已排在下一条','Will send next'))
      if(outcome==='guided' || outcome==='replanning')notice(t('已收到引导','Guidance received'))
      if(outcome==='held')notice(t('已保留，点发送继续','Saved. Tap Send to continue.'))
      feedback(op==='remove'?'select':'confirm')
      await refresh()
    },t('任务或模型发生了变化，消息仍保留在这里。','The task or model changed. Your message is still here.'))
  }
  function openShortcut(cmd: PhoneCommand | 'dock') {
    const shortcut = {
      dock: () => go('dock'),
      skills: () => skills(),
      bot: () => go('bots'),
      linux: () => perform('linux'),
      background: () => perform('background'),
      click: () => perform('automation'),
      new: () => select(),
      theme: () => go('themes'),
      tools: () => go('tools'),
    }
    setInput('')
    Keyboard.dismiss()
    shortcut[cmd]()
  }
  function send(message = input, deviceOnly = false, approved = false, selected?: ArtSelection) {
    if (!message.trim() || disabled || !state) return
    if (!sameChatMode()) return notice(t('对话已变化，请重新发送。', 'The chat changed. Send again.'))
    if (chatOnly && deviceOnly) return notice(toolsHint)
    const link = !deviceOnly && pastedChat(message)
    if (link) {
      if (link.multiple) return notice(t('一次只能引用一段对话。', 'Include one chat at a time.'))
      const source = matchingChat(state, link.id)
      if (!source || message !== input || page !== 'chat') return notice(t('找不到可用的本机对话。', 'Local chat not available.'))
      return reviewChat(source, message.slice(0, link.start) + message.slice(link.end))
    }
    // Only an explicit composer submission can carry a reference. A shortcut,
    // notification, retry or late confirmation cannot adopt the selected image.
    if (references.snapshot() !== selected) return notice(t('请先核对输入框中的参考图。', 'Check the reference in the composer first.'))
    if (selected) {
      const hint = imageHint(state)
      if (hint) return notice(hint)
      if (chatOnly || deviceOnly || attachment || ticket.current || (skill && skill.id !== 'image-studio'))
        return notice(t('参考图需和修改要求单独发送。', 'Send the reference with its own instructions.'))
    }
    const cmd = !chatOnly && !deviceOnly && !attachment && !selected && phoneCommand(message)
    if (cmd) return openShortcut(cmd)
    const doc = deviceOnly ? undefined : attachment
    if (!approved && requiresReview(level, !offline && !deviceOnly, !!doc)) {
      return ask(
        offline || deviceOnly ? t('在本机处理？','Process on this device?') : t('提交给模型？','Ask the model?'),
        (offline || deviceOnly ? t('仅在本机处理','Process on this device') : state.model + ' · ' + endpoint) +
          (doc ? t('，包含「' + doc.name + '」的内容',' with “'+doc.name+'”') : '') +
          t('。','.') +
          (selected ? t('参考图留在本机，确认图片请求后才会上传。', ' The image stays on this device until you confirm the image request.') : ''),
        [
          { text: t('取消','Cancel'), style: 'cancel' },
          { text: t('继续','Continue'), onPress: () => send(message, deviceOnly, true, selected) },
        ],
      )
    }
    if (!deviceOnly && runningTask) return notice(t("后台任务仍在运行，指令已留在输入框。","A background task is still running. Your request is in the message box."))
    if (offline && !state.modelInstalled && !deviceOnly)
      return state.profiles.some((p) => p.endpoint !== 'device') ? open('model') : go('providers')
    if (offline && doc && doc.text.length > 2700) return ask(t('请将附件精简到 2700 字以内，或使用在线模型。','Shorten the attachment to 2,700 characters or choose an online model.'))
    void act(async () => {
      go('chat')
      followSubmission((count) => count + 1)
      const clientTurn = chatOnly || deviceOnly || doc || selected ? undefined : String(Date.now()) + '-' + String(performance.now())
      await marks.current
      if (!sameChatMode()) return notice(t('对话已变化，请重新发送。', 'The chat changed. Send again.'))
      const current = latestView.current
      const draftNow = selected && readDraft(phoneSession.snapshot(), state)
      const image = selected && current && artReference(current, selected)
      if (references.snapshot() !== selected || (selected && (!image || ticket.current ||
          AppState.currentState !== 'active' || draftNow?.input !== message || draftNow.attachment)))
        return notice(t('输入或参考图已变化，请重新核对。', 'The text or image changed. Review it again.'))
      directTurn.current = clientTurn ? { key: clientTurn, started: performance.now(), level } : null
      if (chatOnly) forget()
      const request = phoneStartRequest(chatOnly, message, state.endpoint, doc, {
        ...(skipRecall && !deviceOnly ? { skipRecall: true } : {}),
        clientTurn,
        voiceFrom: clientTurn && !skill ? voiceOffset(phoneSession.snapshot(), state, message) : undefined,
        skill: deviceOnly ? undefined : skill?.id,
        deviceOnly,
        ticket: !deviceOnly && !doc && !selected ? ticket.current : undefined,
        artReference: image,
      })
      const settle = selected && references.begin(selected)
      if (selected && !settle) return
      const cancelBinding = phoneChatMode.starting(state)
      try {
        await bridge.start(JSON.stringify(request))
      } catch (error) {
        settle?.(false)
        cancelBinding()
        directTurn.current = null
        throw error
      }
      settle?.(true)
      if (!deviceOnly) {
        if (skipRecall) skipMemoryIn(undefined)
        useOnce(undefined)
        ticket.current = ''
        setInput((current) => (current.trim() === message.trim() ? '' : current))
        attach((current) => (current === doc ? undefined : current))
      }
      feedback('confirm')
      if (!selected) return refresh()
      await refresh().catch(() => notice(t('请求已交给对话，请刷新核对状态。', 'Request submitted. Refresh the chat to check its status.')))
    }, selected ? t('未能开始，请核对图片生成模型或重新选择参考图。', 'Check the image generation model or select the reference again.')
      : t("任务未能启动，请确认模型和存储空间。","Couldn’t start. Check the model and available storage."))
  }
  const configureSpeech = (out: boolean) =>
    void act(async () => {
      await bridge.speechSettings(out)
      await refresh()
    }, t("暂时无法打开语音设置。","Couldn’t open voice settings."))
  async function voice() {
    if (!state) return
    const remote = !!state?.device.cloudSpeech
    if (recording) {
      await bridge.endDictation(false).catch(() => record(false))
      return
    }
    const id = ++streamId.current
    let sub: { remove(): void } | undefined
    record(true)
    try {
      if (!(await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO))) {
        const grant = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO)
        if (grant !== PermissionsAndroid.RESULTS.GRANTED || id !== streamId.current) return
        await refresh()
      }
      let expected = input
      const append = (text: string, final = false) => {
        if (id !== streamId.current || !text.trim()) return
        const next = (input + ' ' + text.trim()).trim()
        if (next.length > 8000) {
          if (final) {
            const partial = expected
            setInput(current => current === partial ? input : current)
            notice(t('听写超过 8000 字，已保留原草稿。','Dictation exceeds 8,000 characters. Kept your original draft.'))
          }
          return
        }
        const prior = expected
        setDrafts(old => appendTranscript(old, state, input, prior, text, final))
        expected = next
      }
      play('')
      sub = bridge.addListener('onTranscript', ({ text }) => append(text))
      const words = await bridge.streamDictation()
      if (words?.trim()) append(words, true)
    } catch {
      notice(remote ? t("请检查语音服务、密钥、网络和麦克风权限。","Check your voice service, key, network and microphone access.") : t("听写不可用，可在手机助手里配置语音识别。","Set up speech recognition in Phone assistant."))
    } finally {
      sub?.remove()
      if (id === streamId.current) record(false)
    }
  }
  function revise(turn:Turn,op:'branch'|'deleteTurn'|'regenerate') {
    if(disabled || runningTask || !state?.id || !turn.recordId)
      return notice(t('请等当前任务完成','Wait for the current task to finish'))
    if(state.queue?.length)return notice(t('请先发送或移除排队消息','Send or remove queued messages first'))
    const record=turn.recordId
    const target=state.turns.find(v=>v.recordId===record)
    if (!target || displayedPrompt(target) !== displayedPrompt(turn) || target.text !== turn.text)
      return notice(t('对话已更改，请重新选择','The conversation changed. Choose the reply again.'))
    if(op==='regenerate'){
      if(state.readonly)return notice(t('这段历史只供查看，请新建对话。','This conversation is read-only. Start a new chat.'))
      if(offline&&!state.modelInstalled)return open('model')
      const question = displayedPrompt(target).trim()
      if (!question || question.length > 8000)
        return notice(t('请编辑问题，再发送','Edit the question before sending'))
    }
    const evidence=!!(target.task||target.action||target.privateResult||target.receipt||target.device||target.draft||target.file||target.activity?.length)
    const regenerate=op==='regenerate'
    const deleting=op==='deleteTurn'
    const approval=regenerate && (level==='always' || evidence)
    const run=()=>void act(async()=>{
      await marks.current
      const current = latestView.current
      if (!current || current.readonly || !canReviseReply(current) || current.id !== state.id ||
        current.queueAnchor !== state.queueAnchor || current.queueScope !== state.queueScope ||
        readDraft(phoneSession.snapshot(), current) || ticket.current)
        throw Error()
      const nextId=await bridge.library(op,JSON.stringify({
        chat:state.id,record,anchor:state.queueAnchor,scope:state.queueScope,english,
        endpoint:state.endpoint,model:state.model,approved:approval,includeResult:regenerate&&evidence,
      }))
      if(deleting){
        if(speech){play('');void bridge.speak('').catch(()=>{})}
        feedback('select')
      }else{
        leaveComposer()
        followSubmission(n=>n+1)
        feedback('confirm')
      }
      await refresh()
      if(deleting)notice(t('已删除这一轮','Turn deleted'))
      else if(nextId!==state.id)notice(regenerate?t('在新分支中重新生成，原对话已保留','Regenerating in a new branch'):t('已从这条回复创建分支','Branched from this reply'))
    },t('对话或模型状态已变化，请重新选择。','Conversation or model changed. Select the reply again.'))
    if(deleting)return ask(
      t('删除这轮对话？','Delete this turn?'),
      state.turns.length===1
        ?t('这会移除本机的最后一组问答和这条对话记录。','This removes the last question and reply, and this local chat.')
        :t('只删除这一问一答，后面的消息保留。','Only this question and reply will be removed. Later messages will stay.'),
      [{text:t('取消','Cancel'),style:'cancel'},{text:t('删除','Delete'),style:'destructive',onPress:run}])
    if(approval)return ask(t('重新生成回答？','Regenerate reply?'),
      evidence
        ?t('用原问题和已有回答在新分支中重新组织文字。不会重做操作或重新读取附件。','Use the question and existing answer in a new branch. No actions or attachments will be replayed.')+
          (offline?'':t('\n发送至 ','\nSend to ')+endpoint)
        :offline?t('使用本机模型','Use the on-device model'):t('发送至 ','Send to ')+endpoint,
      [{text:t('取消','Cancel'),style:'cancel'},{text:t('重新生成','Regenerate'),onPress:run}])
    run()
  }
  function editBlock(source: 'chat' | 'tasks' = 'chat') {
    const current = latestView.current
    return messageDraftBlock(
      !state || !current || !sameComposer(state, current) || state.readonly || current.readonly || page !== source,
      !!(disabled || locked.current || recording || runningTask || current?.device.background || current?.active || current?.revising || cardShown),
      readDraft(phoneSession.snapshot(), state),
      !!(ticket.current || skill || references.snapshot()),
    )
  }
  function click(turn: Turn, key: string, text: string) {
    if (key === 'manageRecall' || key === 'skipRecall') {
      if (!state?.id || state.readonly || state.active || !memoryScope || !sameChatMode() ||
          !turn.recordId || !state.turns.some(row => row.recordId === turn.recordId && row.memoryUse)) return
      if (key === 'manageRecall') go('memory', 'chat')
      else skipMemoryIn(memoryScope)
      return
    }
    if (key === 'artEdit') {
      if (!state?.id || !sameChatMode() || chatOnly) return
      const image = artResultImage(turn.art, text)
      if (image) attachReference(image)
      return
    }
    if (key === 'artText') {
      if (chatOnly || !sameChatMode() || !state?.id || state.readonly || state.active ||
          !artResultImage(turn.art, text)) return
      const epoch = handoffEpoch.current
      const chat = state.id
      void act(async () => {
        if (!bridge.art) return notice(t('请更新应用以使用图片功能。', 'Update the app to use image features.'))
        const raw = await callArt(bridge, 'read', { chat, id: text })
        if (epoch !== handoffEpoch.current || !sameChatMode() || AppState.currentState !== 'active' ||
            !latestView.current?.turns.some(row => row.recordId === turn.recordId &&
              artResultImage(row.art, text))) return
        const preview = artTextPreview(raw, t('图片文字', 'Image text'))
        if (!preview) return notice(t('未识别到可用文字。', 'No readable text found.'))
        if (preview.text.length >= 7999) notice(t('请核对内容，最多保留前 8000 个字符。', 'Check the text. Only the first 8,000 characters are kept.'))
        show(preview)
        go('attach')
      }, t('无法读取这张图片。', 'Unable to read this image.'))
      return
    }
    if ((chatOnly || !sameChatMode()) && ['execute', 'retryTask', 'skill', 'handoff'].includes(key)) return notice(toolsHint)
    if (key === 'branch' || key === 'deleteTurn' || key === 'regenerate') {
      const reason = editBlock()
      if (reason) return notice(draftReason(t, reason))
      return revise(turn, key)
    }
    if ((key === 'replyView' || key === 'mark') && turn.recordId && state?.id) {
      const patch = displayChange(key, text)
      if (!patch) return
      const chat = state.id
      const record = turn.recordId
      const changes = key === 'mark' ? { items: patch.marked } : patch
      setState((current) => applyDisplay(current, chat, record, patch))
      marks.current = marks.current
        .then(() => bridge.pref(key === 'mark' ? 'checklist' : key, JSON.stringify({ ...changes, chat, record })))
        .catch(() => {
          notice(key === 'mark' ? t("这次勾选未保存","Couldn’t save the selection.") : t("查看位置未保存","Couldn’t save the reading position."))
          void refresh().catch(() => fail(t("无法载入对话，请点按重试。","Couldn’t load this chat. Tap to retry.")))
        })
      return
    }
    if (key==='skill' && turn.completed && turn.procedure) return skills(skillDraft(turn.procedure,book))
    if (key === 'save' || key === 'handoff' || key === 'share' || key === 'speak') {
      const reason = editBlock()
      if (reason && reason !== 'draft') return notice(draftReason(t, reason))
      if (key === 'handoff' && !canAddToComputerDraft) return notice(t('没有可用的电脑会话', 'No computer chats available'))
    }
    if (key === 'save') {
      show(turn.draft?.text === text ? turn.draft : { name: 'Kivio', text })
      go('draft')
      return
    }
    if (key === 'cancelMessage' && turn.action?.kind === 'reviewMessage')
      return perform('cancelMessage', turn.action.value)
    if (key === 'execute' && turn.action) {
      if (
        turn.action.kind === 'background' &&
        state?.device.background &&
        state.device.taskPhase !== 'finished'
      ) {
        notice(t("已有后台任务，先查看当前进度。","A task is running. Check its progress first."))
        perform('background')
      } else perform(turn.action.kind, turn.action.value)
    }
    if (key === 'copy') {
      void Clipboard.setStringAsync(text)
        .catch(() => false)
        .then((ok) => notice(ok ? t('已复制', 'Copied') : t('复制失败', 'Could not copy')))
      return
    }
    if (key === 'retryTask') {
      const current = latestView.current
      const last = current?.turns.at(-1)
      if (!state || !current || !sameComposer(current, state) || current.readonly || !last ||
          !turn.recordId || turn.recordId !== last.recordId || !canRetryTask(turn) || !canRetryTask(last)) return
      if (input.trim() || attachment || skill || ticket.current || references.snapshot()) return notice(t("请先处理输入框中的内容","Finish your current draft first."))
      if (disabled || runningTask) return
      send(last.prompt)
      return
    }
    if (key === 'repeat' || key === 'quote') {
      // The composer, recording or chat can change while a menu is closing.
      if (!state || !composer.current) return
      const next = messageDraft(key, text, editBlock())
      if (next.error) return notice(draftReason(t, next.error))
      setInput(next.input)
      requestAnimationFrame(() => {
        const current = latestView.current
        if (current && sameComposer(current, state) && readDraft(phoneSession.snapshot(), state)?.input === next.input)
          composer.current?.focus()
      })
      return
    }
    if (key === 'share') void Share.share({ message: text }).catch(() => {})
    if (key === 'handoff') {
      retain(text)
      go('handoff')
    }
    if (key === 'speak')
      void act(async () => {
        const value = speech === text ? '' : text
        const words = spokenReply(value)
        if (value && !words.trim()) return notice(t('这条回复没有可朗读的正文。', 'There is no readable text in this reply.'))
        await bridge.speak(words)
        play(value)
      }, t("请先在系统设置中安装可用的语音合成引擎。","Install a text-to-speech engine in system settings first."))
  }
  function checkMemoryUsage() {
    if (chatOnly || !sameChatMode()) return notice(toolsHint)
    send(t('查看内存压力','Check memory usage'), true)
  }
  function manage(target?: PhoneView['history'][number]) {
    if (!target) return
    inspect(target)
    open('manage')
  }
  const copies = useDesktopCopies({
    busy:disabled,
    write: async body => JSON.parse(await bridge.library("importDesktop",JSON.stringify(body))),
    changed: refresh,
    openChat: select,
    connect:()=>go('computers'),
  })
  const resources=useLibrary({
    connect:()=>desktop({phonePair:true}),
    attach:(name,text)=>{
      if(disabled||attachment)return notice(t("请结束当前任务或先移除已有附件","Finish the current task or remove the attachment."))
      show({name,text})
      go('attach')
    },
    memory:state?.prefs.memory||'',
    writeMemory:async(previous,next)=>{
      if(disabled)return false
      await bridge.pref('mergeMemory',JSON.stringify({previous,next}))
      await refresh()
      return true
    }
  })
  const openLibrary=()=>{panel(null);resources.open()}
  // Re-evaluate the local clock and the age of topics while a new chat is
  // visible. A clock tick alone never creates a new model request key.
  const watchStarters=page==='chat' && !!state && !state.id && !state.turns.length &&
    state.prefs.homeSuggestions!=='0' && !input && !reference && !sheet && !pane.visible && !keyboard
  const [,refreshTime]=useState(0)
  useEffect(()=>{
    if(!watchStarters)return
    const tick=()=>{ if(AppState.currentState==='active')refreshTime(n=>n+1) }
    const timer=setInterval(tick,60000)
    const resume=AppState.addEventListener('change',s=>{if(s==='active')tick()})
    return ()=>{ clearInterval(timer); resume.remove() }
  },[watchStarters])
  const navSide = state?.prefs.navSide
  useEffect(() => {
    if (navSide && navOnLeft(settings.navSide) !== navOnLeft(navSide)) change({navSide: navOnLeft(navSide) ? 'left' : 'right'})
  }, [navSide, settings.navSide, change])
  const foldInput = page === 'chat' && !state?.readonly
    ? foldInputPlan(windowSize.tray,windowSize.height,windowSize.width-insets.left-insets.right,imeTop,insets.top)
    : undefined
  const wrap = {
    flex: 1,
    backgroundColor: c.bg,
    paddingTop: insets.top,
    // Edge-to-edge Android can keep the full window even with adjustResize.
    // Only compensate for the part of this view actually behind the IME.
    paddingBottom: foldInput?.bottom ?? (imeTop != null ? Math.max(0, viewport - imeTop) : insets.bottom),
    paddingLeft: pinned ? 0 : insets.left,
    paddingRight: insets.right,
  }
  if (!state)
    return (
      <View style={[wrap, { justifyContent: 'center', alignItems: 'center' }]}>
        {failure ? (
          <Text onPress={() => void refresh()} style={{ color: c.sub }}>
            {failure}
          </Text>
        ) : (
          <ActivityIndicator color={c.blue} />
        )}
      </View>
    )
  const anchored =
    page === 'chat' && (sheet === 'mode' || sheet === 'model' || sheet === 'access') ? sheet : null
  const online = state.profiles
    .filter((p) => p.endpoint !== 'device')
    .sort((a, b) => Number(b.id === state.profile) - Number(a.id === state.profile))
  const cardShown=!chatOnly && !!reviewOwner && reviewOwner===state.id
  const surface = taskSurface(state.device, state.turns, cardShown, state.device.taskStage?.key)
  const inlineTask = surface === 'inline'
    ? <TaskStage key={state.device.taskKey} state={state.device} perform={perform}/> : undefined
  const effort = state.reasoning
  const hiddenNav =
    !!libraryEditor || keyboard || (page === 'chat' && (cardShown || (typingMessage && !state.readonly))) || (!!sheet && !anchored)
  function switchTab(name: PhonePage) {
    expandDock(false)
    if (name === activeTab) return
    navigation.current = name === 'Home' ? [] : ['chat']
    navigate(tabPages[name])
  }
  const createChat = () => {
    expandDock(false)
    select()
  }
  const imageModel = imageProfile(state)
  const referenceTool = !chatOnly && bridge.art && imageModel ? {
    icon: ImagePlus,
    label: reference ? t('替换参考图', 'Replace reference image') : t('添加参考图', 'Add reference image'),
    run: () => attachReference(),
  } : undefined
  const shortcuts: ComposerShortcuts | undefined = cardShown || disabled || state.readonly || page !== 'chat' ? undefined : {
    owner: JSON.stringify([state.id, state.profile, state.draftGroup, book?.scope, book?.revision, chatOnly]),
    zh,
    book: !chatOnly && !reference ? book : undefined,
    allowImageSkill: !!referenceTool && !attachment && !ticket.current && !imageHint(state),
    commands: !chatOnly && !attachment && !reference && !ticket.current,
    references: !attachment && !reference && !ticket.current && skill?.id !== 'image-studio',
    chats: bridge.chatExcerpt && !state.bot ? query => chatChoices(state, query, zh) : undefined,
    linked: bridge.chatExcerpt && !state.bot ? id => matchingChat(state, id) : undefined,
    reviewChat,
    current: () => {
      const latest = latestView.current
      return sameChatMode() && !locked.current && !!latest && !latest.active && !latest.readonly &&
        latest.skills?.revision === book?.revision && latest.skills?.scope === book?.scope &&
        readDraft(phoneSession.snapshot(), latest)?.input === input && references.snapshot() === reference
    },
    choose: pinSkill,
    open: openShortcut,
    review: resources.showItem,
    attach: kind => {
      if (kind === 'library' || kind === 'project') resources.open(undefined, kind === 'project' ? 'file' : undefined)
      else pick(kind === 'image', true)
    },
  }
  const current = state.history.find((h) => h.id === state.id)
  const draftGroup = state.groups.find((g) => g.id === state.draftGroup)
  const showSuggestions = state.prefs.homeSuggestions !== '0'
  const supplement = state.prefs.onlineSuggestions === '1'
  // Keep the same card through focus, typing and keyboard dismissal.
  const maySuggest = showSuggestions && page === 'chat' && !disabled && !state.readonly && !sheet &&
    !attachment && !reference && !recording && !skill && !libraryEditor && !entry && !runningTask
  const starterTyping = !!input || typingMessage || keyboard || (!!windowSize.tray && !foldInput?.dock)
  const starterCovered = !!pane.visible || expanded
  const starters = maySuggest && !state.turns.length ? phoneStarters(state, zh, chatOnly) : undefined
  const canUseStarter = () => {
    const latest = latestView.current
    return maySuggest && !starterTyping && !starterCovered && sameChatMode() && !references.snapshot() && !locked.current && AppState.currentState === 'active' &&
      latest && !latest.active && !latest.readonly && !latest.turns.length && samePhoneStarterView(state, latest) &&
      !readDraft(phoneSession.snapshot(), state)
  }
  const fillStarter = (text: string) => {
    if (!canUseStarter()) return
    setInput((current) => current || text)
    requestAnimationFrame(() => {
      if (sameChatMode() && AppState.currentState === 'active') composer.current?.focus()
    })
  }
  const actionColor = c.blue
  const green = c.blue
  const red = c.danger
  const paper = { paddingHorizontal: 16, paddingBottom: 18 }
  const openFile = (name: string) =>
    void act(async () => {
      show({ name, text: await bridge.open(name) })
      go('saved')
    })
  const newDoc = () => {
    show({ name: t("新笔记","New note"), text: '' })
    go('draft', page)
  }
  const manageEdit = (key: 'rules' | 'memory') => {
    if (key === 'rules') beginEdit(state.prefs.instructions || '')
    go(key, 'settings')
  }
  const assistant = () => perform('assistant')
  function voiceOption(key: 'wakeVoice' | 'wakeSend' | 'wakeLive' | 'voiceSystem', title: string, sub?: string) {
    const enabled = key === 'wakeVoice' || key === 'wakeSend' ? state?.prefs[key] !== '0'
      : state?.prefs[key] === '1' && (key !== 'wakeLive' || state?.prefs.wakeVoice !== '0')
    const update = () => pref(key, enabled ? '0' : '1')
    return (
      <Item
        title={title}
        sub={sub}
        onPress={update}
        right={<Toggle value={enabled} accessibilityLabel={title} onValueChange={update} />}
      />
    )
  }
  const acceptDoc = (doc: Document) => {
    show({...doc,editing:doc===attachment})
    go('attach')
  }

  const speechGroup = (
    <Group title={t('语音','Voice')}>
      <Item
        icon={Mic}
        title={t('语音识别','Speech recognition')}
        sub={
          state.device.cloudSpeech ||
          (state.device.systemSpeech && state.prefs.voiceSystem === '1'
            ? t("系统服务","System service")
            : state.device.speech
              ? t("本机识别","On-device recognition")
              : t("选择识别服务","Choose a service"))
        }
        value={t('中英自动','Auto · EN/ZH')}
        onPress={() => configureSpeech(false)}
      />
      <Item
        icon={Volume2}
        title={t('语音朗读','Read aloud')}
        sub={state.device.cloudRead || t("系统朗读","System voice")}
        value={t('模型与音色','Model and voice')}
        onPress={() => configureSpeech(true)}
      />
    </Group>
  )
  const programs = (
    <>
      <Item icon={AppWindow} color={green} title={t('打开应用','Open app')} onPress={showApps} />
      <Item
        icon={Clock}
        title={t('设置计时器','Set timer')}
        onPress={() => {
          setInput(t("设置15分钟倒计时","Set a timer for 15 minutes"))
          go('chat')
        }}
      />
      <Item icon={CalendarDays} title={t('新建日程','Add event')} color={red} onPress={() => perform('calendar', input)} />
      <Item icon={Wifi} title={t('无线网络','Wi-Fi')} onPress={() => perform('wifi')} />
      <Item icon={Bluetooth} title={t('蓝牙设备','Bluetooth')} onPress={() => perform('bluetooth')} />
      <Item icon={Battery} title={t('电池设置','Battery')} color={green} onPress={() => perform('battery')} />
    </>
  )
  const history = (
    <PhoneDrawer
      edit={editLibrary}
      resume={resumeLibrary}
      importCopy={copies.open}
      state={state}
      go={go}
      desktop={desktop}
      workspace={at=>{change({workspace:at});go('computers')}}
      select={select}
      refresh={refresh}
      disabled={disabled}
      back={drawerBack}
      drafts={drafts}
      onNew={() => {
        references.replace()
        phoneChatMode.choose()
        forget()
        go('chat')
      }}
      onDelete={forget}
    />
  )
  const recent = windowSize.tray ? phoneTrayHistory(state, chatOnly) : []
  const effortMenu = effortPicker(effort, (v) => changeEffort(state.profile, v), zh)
  const primary = (
    <View style={{ flex: 1, minWidth: 0, overflow: 'hidden' }} {...pane.handlers}>
      <Animated.View
        importantForAccessibility={pane.visible ? 'no-hide-descendants' : 'auto'}
        pointerEvents={pane.visible ? 'none' : 'auto'}
        accessibilityElementsHidden={!!pane.visible}
        style={[wrap, { transform: [{ translateX: pane.positions.chat }] }]}
      >
        <View
          style={{
            width: '100%',
            maxWidth: 760,
            alignSelf: 'center',
            flex: 1,
            paddingBottom: !keyboard && state.readonly && page === 'chat' ? 71 : 0,
          }}
        >
          <ReservePaneSwipe.Provider value={pane.reserveSwipe}>
          <Animated.View style={[{ flex: 1, zIndex: anchored ? 26 : 0 }, pane.positions.page]}>
          {/* Keep the bounded list and its reading position across tab changes. */}
          <DockScene visible={page === 'chat'} keepMounted raised={!!anchored}>
              {!(cardShown && imeTop!=null && imeTop-insets.top<240) && <ChatHeader
                  onTouch={leaveComposer}
                  title={state.title || draftGroup?.name || t("新对话","New chat")}
                  manage={current ? () => manage(current) : undefined}
                  sidebar={divider ? undefined : () => open('drawer')}
                  pinned={!!pinned}
                  more={[
                    {icon:SquarePen,label:t('新建对话','New chat'),run:createChat},
                    surface === 'review' && {icon:Smartphone,label:t('查看副屏','View virtual display'),run:()=>perform('background')},
                    !!current&&{icon:Pencil,label:t('管理当前对话','Chat options'),run:()=>manage(current)},
                    {icon:PanelRight,label:t('工作台','Workspace'),run:()=>open('right')},
                    {icon:FolderOpen,label:t('文件管理','Files'),divider:true,run:()=>go('files')},
                    !chatOnly && {icon:Terminal,label:t('终端','Terminal'),run:()=>perform('linux')},
                    {icon:Monitor,label:t('电脑','Computer'),run:()=>go(!chatOnly && transfer?'handoff':'computers')},
                    !chatOnly && {icon:ListChecks,label:t('工具列表','Tools'),run:()=>go('tools')},
                    {icon:ShieldCheck,label:t('权限管理','Permissions'),divider:true,run:()=>go('permissions')},
                    {icon:Settings,label:t('设置','Settings'),run:()=>go('settings')},
                  ]}
                  menu={anchored}
                  setMenu={open}
                  room={Math.min(viewport,windowSize.height) - insets.top - insets.bottom}
                  titles={{
                    model: offline && !state.modelInstalled ? t("本机工具","On-device tools") : state.model || t("选择模型","Select a model"),
                    mode: effortMenu.title,
                    access: approvalNames[level],
                  }}
                  choices={{
                    model: [
                      ...online.map((p) => ({
                        key: p.id,
                        title: p.model,
                        icon: Cloud,
                        detail: p.name || (p.chatgptAccount ? 'ChatGPT' : p.endpoint.replace(/^https:\/\//, '').split('/')[0]),
                        checked: p.id === state.profile,
                        run: () => choose(p.id),
                      })),
                      { key:'add', title:t('模型管理','Manage models'), icon:Plus, run:()=>go('providers') },
                    ],
                    mode: effortMenu.rows,
                    access: (Object.keys(approvalNames) as (keyof typeof approvalNames)[]).map((k) => ({
                      key: k,
                      title: approvalNames[k],
                      checked: level === k,
                      icon: ShieldCheck,
                      detail: {
                        always: t("提交前和执行工具前确认","Confirm before sending and using tools"),
                        sensitive: t("计时、日程和外发附件先确认","Ask before timers, calendar edits or sharing attachments"),
                        full: t("直接执行，外发附件仍需确认","Only ask before sharing attachments"),
                      }[k],
                      run: () => {
                        if (k === 'full' && level !== k) open('confirmAccess')
                        else pref('approval', k)
                      },
                    })),
                  }}
                />}
              <View style={{ flex: 1 }} onTouchStart={leaveComposer} importantForAccessibility={anchored?'no-hide-descendants':'auto'}>
                {!!state.chatgpt?.active && hasChatGPT(state) &&
                  <ChatGPTUsage id={state.chatgpt.active} limited={state.chatgpt.limited} active />}
                {state.device.background ? (
                  surface === 'toolbar' && <TaskControls state={state.device} perform={perform} />
                ) : state.device.taskResult &&
                  dismissedTask !== state.device.taskResult &&
                  !state.turns.some((t) => t.task && t.reported && t.text === state.device.taskResult) ? (
                  <View
                    style={[
                      row,
                      {
                        marginHorizontal: 14,
                        marginTop: 8,
                        paddingLeft: 12,
                        gap: 6,
                        backgroundColor: c.tint,
                        borderRadius: corners.card,
                      },
                    ]}
                  >
                    <Pressable
                      style={{ flex: 1, paddingVertical: 9 }}
                      onPress={() => ask(t("手机任务","Phone task"), state.device.taskResult)}
                    >
                      <Text style={{ color: c.text, fontSize: 13 }} numberOfLines={2}>
                        {state.device.taskResult}
                      </Text>
                    </Pressable>
                    <Icon
                      icon={X}
                      label={t('收起结果','Hide result')}
                      onPress={() => dismissTask(state.device.taskResult || '')}
                    />
                  </View>
                ) : null}
                {checkingHost && (
                  <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, paddingVertical: 6 }}>
                    <ActivityIndicator size="small" color={c.blue} />
                    <Text style={{ fontSize: 13, color: c.sub }}>{t('正在连接电脑…', 'Connecting to computer…')}</Text>
                  </View>
                )}
                {!!(failure || state.problem) && (
                  <Text style={{ textAlign: 'center', color: c.sub }}>{failure || state.problem}</Text>
                )}
                {!state.turns.length ? (
                  <Start visible={page==='chat' && !disabled && !sheet && !pane.visible} keyboard={starterTyping} covered={starterCovered}
                    starters={starters ? { seed:starters, fill:fillStarter } : undefined}
                    project={starters?.project ? {
                      seed:starters.project,
                      resume:id=>{
                        const latest = latestView.current
                        if (latest && canUseStarter() && phoneStarters(latest,zh,chatOnly)?.project?.links?.some((r) => r.id === id))
                          select(id)
                      },
                      fill:fillStarter,
                    }:undefined}
                  />
                ) : (
                  <PhoneTextMenu key={state.id} block={editBlock()} canHandoff={!chatOnly && canAddToComputerDraft} canRevise={canReviseReply(state)}>
                    <PhoneTimeline refresh={refresh} chatOnly={chatOnly || !!state.readonly} reviewing={cardShown} reader={foldInput ? reader : undefined} stage={inlineTask} state={state} live={live} busy={busy} click={click} sent={sent} />
                  </PhoneTextMenu>
                )}
              </View>
              {state.readonly ? (
                <View style={paper}>
                  <Text style={{ padding: 15, color: c.sub }}>{state.bot ? t("本机 Bot 已停用，这段对话只供查看。","Local Bots are retired. This conversation is read-only.") : t("原模型未启用，这段对话只供查看。","The original model is disabled. This conversation is read-only.")}</Text>
                  <Button label={t('新建对话','New chat')} onPress={() => select()} />
                </View>
              ) : (
                <>
                  {!chatOnly && page==='chat' && !sheet && !pane.visible && !!state.id && <ReviewSlot key={'review-'+state.id} owner={state.id} show={setReviewOwner} display={inlineTask ? state.device.taskKey ?? '' : ''} changed={()=>void refresh()}/>}
                  {!cardShown && <>
                  {!chatOnly && <PendingMessages key={state.id} lines={state.queue} running={canFollow} locked={busy}
                    guiding={state.guiding} onPress={queueAction} />}
                  {skipRecall && !canFollow && (
                    <Pressable accessibilityRole="button" onPress={() => skipMemoryIn(undefined)}
                      style={[row, { paddingHorizontal: 18, minHeight: 44, gap: 10 }]}>
                      <Text style={{ flex: 1, color: c.secondary, fontSize: 14 }}>
                        {t('下次提问跳过长期记忆，保留当前对话', 'Next prompt skips saved memory. Chat context stays on.')}
                      </Text>
                      <Text style={{ color: c.blue, fontSize: 14 }}>{t('撤销', 'Undo')}</Text>
                    </Pressable>
                  )}
                  <Composer
                    shortcuts={shortcuts}
                    fold={foldInput && {plan:foldInput,chat:state.id,reader:state.turns.length?reader:undefined,
                      tools:[
                        {icon:FileText,label:t('文件','File'),run:()=>pick()},
                        {icon:Image,label:t('图片识字','Image text'),run:()=>pick(true)},
                        ...(referenceTool ? [referenceTool] : []),
                        chatOnly ? {icon:MessageSquare,label:t('切换为自动','Switch to Auto'),run:toggleChatMode}
                          : {icon:Sparkles,label:t('技能','Skills'),run:()=>skills()},
                      ]}}
                    keyboard={keyboard}
                    inputRef={composer}
                    clearChatOnly={chatOnly ? toggleChatMode : undefined}
                    skill={skill?.name}
                    clearSkill={()=>useOnce(undefined)}
                    changeSkill={()=>skills()}
                    state={{ active: active || (sameTask && !!state.device.taskKey), prefs: state.prefs }}
                    input={input}
                    set={(value) => {
                      if (recording) {
                        streamId.current++
                        void bridge.endDictation(true).catch(() => {})
                        record(false)
                      }
                      setInput(value)
                    }}
                    doc={attachment}
                    imageAttachment={reference && <ArtAttachment key={reference.image.id} image={reference.image}
                      locked={busy} remove={() => references.remove(reference)} />}
                    remove={() => attach(undefined)}
                    edit={() => attachment && acceptDoc(attachment)}
                    add={[
                      {
                        icon: chatOnly ? Sparkles : MessageSquare,
                        label: chatOnly ? t('切换为自动', 'Switch to Auto') : t('仅聊天', 'Chat only'),
                        detail: !canSwitchChatMode(state) ? switchHint : chatOnly
                          ? t('按需使用工具', 'Use tools when needed')
                          : t('只回答问题，不调用工具', 'Reply without using tools'),
                        disabled: disabled || recording || !canSwitchChatMode(state),
                        run: toggleChatMode,
                      },
                      !chatOnly && {icon:Sparkles,label:t('技能','Skills'),detail:skill?.name,run:()=>skills()},
                      {icon:LibraryBook,label:t('本机资料','Library'),run:openLibrary},
                      {icon:FileText,label:t('选择文件','Choose file'),detail:t('文本、Markdown','Text, Markdown'),run:()=>pick()},
                      {icon:Image,label:t('从图片提取文字','Read text from image'),run:()=>pick(true)},
                      referenceTool,
                      {icon:NotebookPen,label:t('写笔记','Write a note'),run:newDoc},
                      !chatOnly && {icon:Globe,label:t('浏览网页','Browser'),divider:true,run:()=>go('browser')},
                      !chatOnly && {icon:Wrench,label:t('手机工具','Device tools'),run:()=>go('tools')},
                      !chatOnly && {icon:Monitor,label:t('交给电脑','Send to computer'),run:()=>{retain(input||transfer);go('handoff')}},
                    ]}
                    focusChanged={(value) => {
                      setTypingMessage(value)
                      if (value) {
                        expandDock(false)
                        if (anchored) setSheet(null)
                      }
                    }}
                    followUp={canFollow ? followMode : undefined}
                    send={() => canFollow ? queueAction(followMode) : send(input, false, false, reference)}
                    alternate={canFollow ? () => queueAction(followMode==='queue'?'guide':'queue') : undefined}
                    voice={() => void voice()}
                    recording={recording}
                    locked={busy}
                    stop={() => {
                      if (sameTask && state.device.taskKey) return perform('stopTask', state.device.taskKey)
                      void bridge.stopCurrent(state.queueAnchor || '').catch(() => notice(t('无法停止任务','Could not stop task')))
                    }}
                  />
                  </>}
                </>
              )}
          </DockScene>
          {page === 'chat' || page === 'memory' || page === 'computers' || page === 'bots' || (page==='terminal' && terminalFocus) ? null : activeTab ? (
            <View style={[row, { paddingRight: 12 }]}>
              <Text
                accessibilityRole="header"
                style={{
                  color: c.text,
                  fontSize: 22,
                  flex: 1,
                  fontWeight: '600',
                  paddingHorizontal: 20,
                  paddingTop: 14,
                  paddingBottom: 12,
                }}
              >
                {labels[page]}
              </Text>
            </View>
          ) : (
            <Top
              title={labels[page]}
              back={back}
              right={
                page === 'files' ? (
                  <Icon icon={FilePlus2} label={t('新文件','New file')} circle onPress={newDoc} />
                ) : undefined
              }
            />
          )}

          {page === 'skills' && book && <SkillLibrary
            key={book.scope} book={book} active={skill?.id} back={skillBack}
            context={Array.from(new Set(['Kivio',state.groups.find(g=>g.id===(
              state.history.find(h=>h.id===state.id)?.folder || state.draftGroup))?.name].filter(Boolean))).join(' · ')}
            initial={recipe} save={saveBook} choose={chooseSkill}
            online={!!assignmentValue(phoneModels(state),'light').item}
            review={body=>bridge.reviewSkill(JSON.stringify({...body,scope:book.scope,revision:book.revision}))}/>}
          {page === 'computers' && <ComputerHome indexed={!!pinned} go={desktop} manage={()=>go('connections')} actions={computerActions}/>}
          {page === 'connections' && <Computers go={desktop}/>}
          {page === 'bots' && (
            <FlowContext.Provider value={remoteBotsFlow}>
              <Bots embedded onConnect={() => go('connections')} />
            </FlowContext.Provider>
          )}
          {page === 'themes' && <ThemeGallery />}
          {page === 'dock' && (
            <ScrollView contentContainerStyle={paper}>
              <Group title={t('本机工作区','On this device')}>
                <Item
                  icon={FolderOpen}
                  title={t('文件','Files')}
                  value={String(state.files.length)}
                  onPress={() => go('files')}
                />
                <Item icon={Terminal} title={t('Linux 终端','Linux terminal')} value="/linux" onPress={() => perform('linux')} />
                <Item icon={Terminal} title={t('Android 终端','Android terminal')} onPress={() => go('terminal', 'dock')} />
                <Item icon={Globe} title={t('浏览网页','Browser')} onPress={() => go('browser')} />
              </Group>
              <Group title={t('手机','Phone')}>
                <Item icon={ShieldCheck} title={t('权限管理','Permissions')} onPress={() => go('permissions')} />
                <Item icon={Wrench} title={t('工具列表','Tools')} value="/tools" onPress={() => go('tools', 'dock')} />
              </Group>
              <Group title={t('连接','Devices')}>
                <Item icon={Monitor} title={t('电脑','Computers')} onPress={() => go('computers')} />
                <Item icon={Bot} title={t('数字员工','Bots')} value="/bot" onPress={() => go('bots', 'dock')} />
                <Item icon={Settings} title={t('设置','Settings')} onPress={() => go('settings')} />
              </Group>
            </ScrollView>
          )}
          {page === 'permissions' && (
            <PhonePermissions
              state={state}
              perform={perform}
              request={requestAccess}
              reload={refresh}
              root={rootAccess}
              pref={pref}
              notice={notice}
            />
          )}
          {page === 'assistantSettings' && (
            <ScrollView contentContainerStyle={paper}>
              <Group title={t('呼出 Kivio','Launch Kivio')}>
                <Item
                  icon={Mic}
                  title={state.assistant ? t("测试系统唤醒","Test system wake") : t("试用助手","Try assistant")}
                  sub={state.assistant ? wakeStatus(state.device,t) : undefined}
                  value={t('立即唤起','Try now')}
                  onPress={() => perform(state.assistant ? 'testVoice' : 'tryAssistant')}
                />
                <Item
                  icon={Bot}
                  title={t('默认数字助理','Default assistant')}
                  value={
                    state.assistant
                      ? state.device.voiceReady && state.device.voiceActive
                        ? t("已连接","Connected")
                        : t("重新连接","Reconnect")
                      : t("去设置","Set up")
                  }
                  onPress={() => perform(state.assistant && state.device.voiceActive && !state.device.voiceReady ? 'testVoice' : 'assistant')}
                />
                <Item
                  icon={Smartphone}
                  title={t('长按电源键','Hold power button')}
                  sub={t('先将 Kivio 设为默认数字助理，再在系统中选择长按唤起助理。部分机型不支持。','Set Kivio as the default assistant, then choose the assistant in power button settings if supported.')}
                  onPress={() => perform('powerGesture')}
                />
                <Item
                  icon={AppWindow}
                  title={t('底部手势与主屏键','Navigation gestures')}
                  sub={t('按当前导航方式设置唤醒手势','Choose a gesture or the Home button')}
                  onPress={() => perform('navigationGesture')}
                />
              </Group>
              <Group title={t('语音唤起','Voice input')}>
                {voiceOption('wakeLive', t("系统助手唤起时直接连续对话","Start live conversation on system wake"),
                  t("开启时也会开启唤起听写。回答自动朗读，轻点声波可打断，长按可收成小球。","Also enables listening on wake. Replies are read aloud. Tap the waveform to interrupt or hold to shrink the bubble."))}
                {voiceOption('wakeVoice', t("唤起时自动听写","Listen on wake"))}
                {voiceOption('wakeSend', t("停顿后自动发送","Send after a pause"), t("连续对话约 1 秒，普通听写约 2.5 秒。关闭后可在面板修改并手动发送。","About 1 second in live conversation or 2.5 seconds in dictation. Turn off to edit and send manually."))}
                <Item
                  icon={Mic}
                  title={t('麦克风','Microphone')}
                  value={state.device.microphone ? t("已授权","Granted") : t("授权","Grant")}
                  onPress={() => requestAccess('microphone')}
                />
              </Group>
              {speechGroup}
              <Group title={t('朗读','Playback')}>
                <Item
                  icon={Volume2}
                  title={t('试听朗读','Preview voice')}
                  onPress={() =>
                    void act(() => bridge.speak(t("你好，我是 Kivio。","Hi, I’m Kivio.")), t("当前系统没有可用的朗读引擎。","No text-to-speech engine available."))
                  }
                />
                {!state.device.cloudRead && (
                  <Item icon={Settings} title={t('系统朗读引擎与语速','System voice and speech rate')} onPress={() => perform('tts')} />
                )}
              </Group>
            </ScrollView>
          )}
          {page === 'providers' && (
            <Providers
              state={state}
              configure={configure}
              offline={() => install(true)}
              progress={installing}
              choose={choose}
              busy={busy} attached={!!(attachment || reference)}
              act={act} refresh={refresh} forget={forget}
            />
          )}
          {page === 'tasks' && (
            <TaskList
              focus={scheduleFocus} consumed={openSchedule}
              state={state}
              notifications={()=>requestAccess('notifications')}
              review={text=>{
                const reason = editBlock('tasks')
                if (reason) return notice(draftReason(t, reason))
                go('chat')
                setInput(text)
                requestAnimationFrame(()=>composer.current?.focus())
              }}
              configure={()=>go('providers')}
              select={select}
              background={() => perform('background')}
              computers={() =>
                desktop(mobile.snapshot().hosts.length ? { phoneTab: 'Tasks' } : { phonePair: true })
              }
            />
          )}
          {page === 'settings' && (
            <ReturnList position={settingsPosition} contentContainerStyle={{ ...settingsColumn, paddingBottom: 94 }}>
                <GeneralSettings left={navOnLeft(state.prefs.navSide)} choose={side=>pref('navSide',side)}
                  appearance={()=>go('themes','settings')}/>
                <ModelSettings choices={phoneModels(state)} sources={state.services??[]}
                  manage={()=>go('providers')} open={role=>open(role==='chat'?'chatModel':role)}/>
                <Group title={t('电脑','Computer')}>
                  <Item icon={Monitor} title={t('管理连接','Manage connections')} onPress={()=>go('connections')}/>
                  <Item icon={ListChecks} title={t('电脑任务','Desktop tasks')} onPress={()=>mobile.snapshot().hosts.length?desktop({phoneTab:'Tasks'}):go('computers')}/>
                  <Item icon={CloudDownload} title={t('导入对话与项目','Import chats & projects')} onPress={()=>copies.open()}/>
                  <Item icon={LibraryBook} title={t('本机资料与同步','Library and sync')} onPress={openLibrary}/>
                </Group>
                <Group title={t('手机','Phone')}>
                  <Item icon={ShieldCheck} title={t('权限管理','Permissions')} onPress={() => go('permissions')} />
                  <Item
                    icon={Bot}
                    title={t('手机助手','Phone assistant')}
                    onPress={() => go('assistantSettings')}
                  />
                </Group>
                {speechGroup}
                <Group title="Agent">
                  <Item icon={Image} title={t('图片生成模型','Image generation model')}
                    value={imageModel?.model || t('未启用','Off')} onPress={() => open('imageModel')} />
                  <Item icon={Globe} title={t('网页搜索','Web search')} sub={webSearchTitle(state,t)}
                    onPress={()=>open('webSearch')}/>
                  <Item icon={ListChecks} title={t('任务进行时','While a task runs')}
                    value={followMode==='guide'?t('引导','Guide'):t('排队','Queue')}
                    onPress={()=>open('followUp')} />
                  <Item icon={MessageSquare} title={t('首页推荐','Home suggestions')}
                    sub={t('优先使用当前项目、近期已完成的对话和记忆标题。线索不够时显示功能示例。','Uses the current project, recent completed chats and memory titles on this device. Shows examples when needed.')}
                    onPress={()=>pref('homeSuggestions',showSuggestions?'0':'1')}
                    right={<Toggle accessibilityLabel={t('首页推荐','Home suggestions')} value={showSuggestions}
                      onValueChange={v=>pref('homeSuggestions',v?'1':'0')}/>}/>
                  {showSuggestions && state.prefs.lightProfile!=='off' && state.endpoint!=='device' &&
                    state.prefs.approval!=='always' && state.recall?.enabled && (
                    <Item icon={Sparkles} title={t('轻量模型补充推荐','Light model suggestions')}
                      sub={t('按任务类型自动补充，最多每 10 分钟一次。项目需另行开启，手动刷新另计。','Automatic suggestions use task types at most once every 10 minutes. Projects require separate approval. Manual refreshes are extra.')}
                      onPress={()=>pref('onlineSuggestions',supplement?'0':'1')}
                      right={<Toggle accessibilityLabel={t('轻量模型补充推荐','Light model suggestions')} value={supplement}
                        onValueChange={v=>pref('onlineSuggestions',v?'1':'0')}/>}/>
                  )}
                  <Item icon={Sparkles} title={t('技能与习惯','Skills and habits')} onPress={()=>skills()} />
                  <Item
                    icon={Bot}
                    title={t('数字员工','Bots')}
                    value={remoteBotCount ? String(remoteBotCount) : undefined}
                    onPress={() => go('bots', 'settings')}
                  />
                  <Item icon={SlidersHorizontal} title={t('自定义指令','Instructions')} onPress={() => manageEdit('rules')} />
                  <Item
                    icon={BookOpen}
                    title={t('记忆','Memory')}
                    value={state.recall?.enabled ? t("自动","Auto") : state.prefs.memory ? t("已填写","Set") : t("未设置","Not set")}
                    onPress={() => manageEdit('memory')}
                  />
                  <Item icon={Terminal} title={t('Linux 终端','Linux terminal')} value="Alpine" onPress={() => perform('linux')} />
                </Group>
                <Group title={t('数据','Data')}>
                  <Item
                    icon={Cpu}
                    title={t('离线资源','Offline resources')}
                    value={installing || undefined}
                    onPress={() => open('resources')}
                  />
                  <Item
                    icon={FolderOpen}
                    title={t('本机文件','Local files')}
                    value={String(state.files.length)}
                    onPress={() => go('files')}
                  />
                </Group>
                <Group>
                  <Item icon={CircleHelp} title={t('关于 Kivio','About Kivio')} onPress={() => go('about', 'settings')} />
                </Group>
            </ReturnList>
          )}
          {page === 'tools' && (
            <ScrollView contentContainerStyle={paper}>
              <Group title={t('手机操作','Phone controls')}>{programs}</Group>
              <Group title={t('本机工具','Device tools')}>
                <Item icon={Monitor} color={green} title={t('查看内存压力','Memory usage')} onPress={checkMemoryUsage} />
                <Item icon={ScanLine} title={t('分析当前屏幕','Read screen')} onPress={() => open('screen')} />
                <Item icon={NotebookPen} title={t('新建笔记','New note')} color={actionColor} onPress={newDoc} />
                <Item icon={Terminal} title={t('Linux 终端','Linux terminal')} onPress={() => perform('linux')} />
              </Group>
            </ScrollView>
          )}
          {page === 'apps' && <AppPicker apps={apps} choose={id => perform('app',id)} />}
          {page === 'files' && (
            <ScrollView contentContainerStyle={paper}>
              <Group title={t('本机工作区','On this device')}>
                {!state.files.length && (
                  <Item
                    title={t('新建笔记','New note')}
                    sub={t('保存在这台手机，卸载前请导出','Stored on this phone. Export before uninstalling.')}
                    icon={FilePlus2}
                    onPress={newDoc}
                  />
                )}
                {state.files.map((name) => (
                  <Item icon={FileText} title={name} key={name} onPress={() => openFile(name)} />
                ))}
              </Group>
              <Button label={t('导入文本','Import text')} variant="secondary" onPress={() => pick()} />
            </ScrollView>
          )}
          {page === 'about' && (
            <PhoneAbout
              buildLabel={state.buildLabel}
              installed={state.modelInstalled}
              models={() => go('providers')}
              resources={() => open('resources')}
              check={() => void act(async () => ask(t('本机状态', 'Device status'), await bridge.checkRuntime()))}
            />
          )}
          {page === 'terminal' && <Console />}
          {page === 'browser' && <Browser usePage={acceptDoc} />}
          {page === 'handoff' && (
            <Handoff
              initial={transfer}
              go={(t) => {
                if (t) retain('')
                desktop(t)
              }}
            />
          )}
          {page==='memory' && <PhoneRecall state={state} back={memoryBack} exit={back} reload={refresh}
            review={(body)=>bridge.reviewMemory(body)}
            save={async(key,body)=>{await bridge.pref(key,body);await refresh()}}/>}
          {['rules', 'rename'].includes(page) && (
            <ScrollView style={{flex:1}} contentContainerStyle={[paper, { paddingTop:14, gap: 12 }]} keyboardShouldPersistTaps="handled">
              <Text style={{ color: c.sub, lineHeight: 21 }}>
                {page === 'rename'
                  ? t("修改对话标题","Rename chat")
                  : t("输入希望每次对话都遵守的要求。所有模型都会收到。","Instructions for every conversation. These are shared with all models.")}
              </Text>
              <Field
                multiline={page !== 'rename'}
                value={edit}
                onChangeText={modify}
                maxLength={page === 'rename' ? 60 : 500}
                placeholderTextColor={c.mute}
                placeholder={t("输入内容","Enter text")}
                textAlignVertical="top"
                style={{minHeight:page==='rename'?48:138,maxHeight:240}}
                autoFocus
              />
              <Button
                label={t('保存','Save')}
                disabled={page === 'rename' && !edit.trim()}
                onPress={() =>
                  void act(async () => {
                    if (page === 'rename' && item) await bridge.rename(item.id, edit)
                    else await bridge.pref('instructions', edit.trim())
                    await refresh()
                    previousPage()
                  })
                }
              />
            </ScrollView>
          )}
          {preview && ['draft', 'attach', 'saved'].includes(page) && (
            <View style={[paper, { flex: 1, gap: 12,paddingTop:16 }]}>
              {page === 'draft' ? (
                <Field
                  accessibilityLabel={t('文件名','File name')}
                  maxLength={64}
                  value={preview.name}
                  onChangeText={(name) => updatePreview({ ...preview, name })}
                />
              ) : (
                <Text numberOfLines={2} style={{ color: c.text, fontSize: 17, fontWeight: '600' }}>{preview.source?.display || preview.name}</Text>
              )}
              {preview.source && <Text style={{ color: c.secondary, fontSize: 13, lineHeight: 19 }}>
                {t('仅引用下方摘录，可先删减。点击发送后，内容会随本次提问交给所选模型。',
                  'Review or edit this excerpt. Only the text below goes to the selected model when you send.')}
              </Text>}
              {page === 'saved' ? (
                <ScrollView style={{ flex: 1 }}>
                  <Text selectable style={{ fontSize: 16, color: c.text, lineHeight: 24 }}>
                    {preview.text}
                  </Text>
                </ScrollView>
              ) : (
                <Field fillHeight
                  multiline
                  textAlignVertical="top"
                  accessibilityLabel={preview.name||t('文件内容','File contents')}
                  value={preview.text}
                  onChangeText={(text) => updatePreview({ ...preview, text })}
                  style={{lineHeight:23}}
                />
              )}
              {page === 'attach' ? (
                <>
                  <Text style={{ color:overLimit?c.danger:c.sub, fontSize: 13 }}>
                    {overLimit?t('内容超过 32 KiB，请删减后再加入','Over 32 KiB. Shorten the text before attaching.'):
                      t(preview.text.length+' 字 · 可直接编辑',preview.text.length+' characters · Editable')}
                  </Text>
                  <Button
                    label={attachment && !preview.editing?t('替换原附件','Replace attachment'):
                      preview.editing?t('完成','Done'):t('加入对话','Add to chat')}
                    disabled={!preview.text.trim() || overLimit}
                    onPress={() => {
                      if (references.snapshot()) return notice(t('请先移除参考图。', 'Remove the reference image first.'))
                      const origin = preview.source
                      if (origin) {
                        const latest = latestView.current
                        if (!latest || origin.owner !== chatOwner(latest) || input !== origin.before || attachment || latest.active ||
                            !matchingChat(latest, origin.id, origin.updated, origin.folder) || !sameChatMode() || ticket.current)
                          return notice(t('对话已更改，请返回重新选择。', 'Chat changed. Go back and select again.'))
                        setInput(origin.draft)
                      }
                      attach({name:preview.name,text:preview.text})
                      if (!input.trim()&&preview.suggested)setInput(preview.suggested)
                      show(undefined)
                      go('chat')
                    }}
                  />
                </>
              ) : page === 'draft' ? (
                <Button
                  label={t('保存新副本','Save a copy')}
                  disabled={!preview.text.trim()}
                  busy={busy}
                  onPress={() => save(preview)}
                />
              ) : (
                <>
                  <Button
                    label={t('导出到…','Export to…')}
                    variant="secondary"
                    onPress={() =>
                      void act(async () => {
                        if (await bridge.document(preview.name)) notice(t("已导出","Exported"))
                      })
                    }
                  />
                  <Button label={t('返回对话','Back to chat')} onPress={() => go('chat')} />
                </>
              )}
            </View>
          )}
          </Animated.View>
          {activeTab && (
            <NavPill
              active={activeTab}
              left={navOnLeft(state.prefs.navSide)}
              compose={activeTab==='Workspace'?()=>computerActions.current?.compose():createChat}
              hidden={hiddenNav}
              open={expanded}
              expand={(v) => {
                if (v && anchored) setSheet(null)
                expandDock(v)
              }}
              select={switchTab}
            />
          )}
          </ReservePaneSwipe.Provider>
        </View>
      </Animated.View>

      {pane.visible === 'right' && (
        <PhonePane pane={pane} keyboard={foldInput ? Math.max(foldInput.bottom,windowSize.tray!.height) : wrap.paddingBottom}>
          <View style={[row, { paddingHorizontal: 18, marginBottom: 6 }]}>
            <Text style={{ flex: 1, fontSize: 21, fontWeight: '600', color: c.text }}>{t("工作台","Workspace")}</Text>
            <Icon icon={X} label={t('收起工作台','Hide workspace')} onPress={() => panel(null)} />
          </View>
          <ScrollView contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 28 }}>
            {(!chatOnly || active) && <Group title={t('当前任务','Current task')}>
              {!chatOnly && <Item
                icon={AppWindow}
                title={t('手机操控','App controls')}
                sub={state.device.background || t("说出想做的事","What do you need?")}
                onPress={() => perform('background')}
              />}
              {active && (
                <Item
                  icon={Bot}
                  title={t('对话进行中','In progress')}
                  sub={live?.stage || state.title}
                  onPress={() => panel(null)}
                />
              )}
            </Group>}
            <Group title={t('工作空间','Workspace')}>
              <Item
                icon={Bot}
                title={t('数字员工','Bots')}
                value={remoteBotCount ? String(remoteBotCount) : undefined}
                onPress={() => go('bots')}
              />
              <Item icon={Monitor} title={t('电脑','Computers')} onPress={() => go('computers')} />
              {!chatOnly && !!transfer && (
                <Item icon={FileText} title={t('把当前对话交给电脑','Continue on computer')} onPress={() => go('handoff')} />
              )}
              <Item
                icon={FolderOpen}
                title={t('本机文件','Local files')}
                value={String(state.files.length)}
                onPress={() => go('files')}
              />
              {!chatOnly && <Item icon={Terminal} title={t('Linux 终端','Linux terminal')} onPress={() => perform('linux')} />}
              {!chatOnly && <Item icon={Wrench} title={t('全部工具','All tools')} onPress={() => go('dock')} />}
            </Group>
            <Group title={t('手机','Phone')}>
              <Item icon={Bot} title={t('手机助手','Phone assistant')} onPress={() => go('assistantSettings')} />
              <Item icon={ShieldCheck} title={t('权限管理','Permissions')} onPress={() => go('permissions')} />
              <Item icon={Settings} title={t('设置','Settings')} onPress={() => go('settings')} />
            </Group>
          </ScrollView>
        </PhonePane>
      )}
      {!pinned && pane.visible === 'drawer' && (
        <PhonePane pane={pane} keyboard={foldInput ? Math.max(foldInput.bottom,windowSize.tray!.height) : wrap.paddingBottom} intercept={() => !!drawerBack.current?.()}>
          {history}
        </PhonePane>
      )}
    </View>
  )
  const workspace = (
    <View
      style={{ flex: 1, flexDirection: 'row', overflow: 'hidden', backgroundColor: c.surface }}
      importantForAccessibility={libraryEditor ? 'no-hide-descendants' : 'auto'}
      accessibilityElementsHidden={!!libraryEditor}
      pointerEvents={libraryEditor ? 'none' : 'auto'}
      onLayout={(e) => measure(e.nativeEvent.layout.height)}
    >
      {!!pinned && (
        <View
          style={{
            width: pinned + insets.left,
            paddingLeft: insets.left,
            marginRight: divider?.gap || 0,
            paddingTop: insets.top + 7,
            paddingBottom: Math.max(insets.bottom, wrap.paddingBottom) + 8,
            borderRightWidth: StyleSheet.hairlineWidth,
            borderRightColor: c.line,
          }}
        >
          {workspacesVisible ? <WorkspaceIndex manage={()=>go('connections')}/> : history}
        </View>
      )}
      {primary}
      {sheet==='chatModel'||sheet==='decision'||sheet==='light' ? <RolePicker
        key={sheet} role={sheet==='chatModel'?'chat':sheet} choices={phoneModels(state)}
        close={()=>panel(null)} manage={()=>go('providers')}
        select={id=>sheet==='chatModel'?choose(id,true):pref(sheet==='light'?'lightProfile':'decisionProfile',id)}
      /> : sheet && !anchored && (
        <ControlSheet pageKey={sheet}
          close={() => panel(sheet === 'confirmAccess' ? 'access' : sheet === 'deleteChat' ? 'manage' : null)}
          title={(sheet === 'dispatch' && pendingPC?.tool
            ? {terminal:t("电脑终端","Computer terminal"), files:t("项目文件","Project files"), diff:t("项目改动","Changes")}[pendingPC.tool]
            : sheet === 'manage' ? item?.title : sheet === 'dispatch' && !pendingPC?.text ? t("打开电脑工作区","Open workspace") : sheetLabels[sheet]) || t('操作','Actions')}
        >
          <View style={{ paddingHorizontal: 16 }}>
            {sheet === 'webSearch' && <WebSearchChoices view={state}
              choose={value=>pref('webSearch',value)} manage={()=>go('providers')}/>}
            {sheet === 'imageModel' && <ArtModelChoices state={state} chatOnly={chatOnly}
              choose={id => pref('imageProfile', id)} manage={() => go('providers')} />}
            {sheet === 'followUp' && <FollowUpChoices close={()=>panel(null)} />}
            {sheet === 'dispatch' && pendingPC && (
              <ComputerDestinations
                request={pendingPC}
                destinations={destinations}
                disabled={disabled}
                choose={(dest) => dispatch(dest, pendingPC)}
                manage={() => go('connections')}
              />
            )}
            {sheet === 'confirmAccess' && (
              <FullAccess cancel={() => panel('access')} enable={() => pref('approval', 'full')} />
            )}
            {sheet === 'deleteChat' && item && (
              <PromptContent
                title={t('删除这段对话？','Delete this chat?')}
                message={t("已保存的文件仍会保留。","Saved files will be kept.")}
                choices={[
                  { text: t("取消","Cancel"), style: 'cancel', onPress: () => panel('manage') },
                  {
                    text: t("删除","Delete"),
                    style: 'destructive',
                    onPress: () =>
                      void act(async () => {
                        panel(null)
                        await bridge.deleteChat(item.id)
                        await refresh()
                      }),
                  },
                ]}
                choose={(choice) => choice.onPress?.()}
              />
            )}
            {sheet === 'resources' && (
              <>
                <Group>
                  <Item
                    icon={Cpu}
                    title={t('本地模型','On-device model')}
                    sub={t('Qwen2.5 · 0.5B · 约 468 MB','Qwen2.5 · 0.5B · approx. 468 MB')}
                    value={installing || (state.modelInstalled ? t("已安装","Installed") : t("下载","Download"))}
                    disabled={disabled || !!installing}
                    onPress={() => (state.modelInstalled ? go('providers') : install(true))}
                  />
                  <Item
                    icon={Terminal}
                    title="Alpine Linux"
                    sub={state.linuxInstalled ? t("点击打开终端","Open terminal") : t("从 Linux 资源包导入 · 57 MB","Import Linux package · 57 MB")}
                    onPress={() => (state.linuxInstalled ? perform('linux') : install())}
                    value={state.linuxInstalled ? t("已安装","Installed") : t("导入","Import")}
                    disabled={disabled}
                  />
                </Group>
                <Group>
                  <Item
                    icon={FolderOpen}
                    title={installing || t("从手机导入","Import from phone")}
                    sub={t('支持完整 APK、Linux ZIP 或指定版本的 GGUF','Use a full APK, a Linux ZIP or a compatible GGUF')}
                    onPress={() => install()}
                    disabled={disabled}
                  />
                </Group>
              </>
            )}
            {sheet === 'appearance' && (
              <Group>
                {(['system', 'light', 'dark'] as const).map((key) => (
                  <Item
                    key={key}
                    title={{ system: t("跟随系统","System"), light: t("浅色","Light"), dark: t("深色","Dark") }[key]}
                    selected={settings.theme === key}
                    onPress={() => {
                      change({ theme: key })
                      panel(null)
                    }}
                  />
                ))}
              </Group>
            )}
            {sheet === 'screen' && (
              <Group>
                <Item
                  icon={Bot}
                  title={t('从当前应用唤起助理','Open the assistant from the current app')}
                  sub={
                    state.assistant
                      ? t("唤起助手后直接问「这个页面讲了什么」","Wake the assistant and ask about the current screen.")
                      : t("将 Kivio 设为默认数字助理，在其他应用中唤起","Set Kivio as the default assistant and call it from another app.")
                  }
                  onPress={assistant}
                />
                <Item
                  icon={Image}
                  title={t('选择截图','Choose screenshot')}
                  sub={t('提取截图文字，核对后加入对话','Review the text before adding it to the chat')}
                  onPress={() => pick(true)}
                />
              </Group>
            )}
            {sheet === 'manage' && item && (
              <Group>
                <Item
                  title={t('重命名','Rename')}
                  icon={Pencil}
                  onPress={() => {
                    beginEdit(item.title)
                    go('rename')
                  }}
                />
                <Item
                  title={item.pinned ? t("取消置顶","Unpin") : t("置顶","Pin")}
                  icon={Pin}
                  onPress={() => pref('pin-' + item.id, item.pinned ? '0' : '1')}
                />
                <Item
                  title={t('删除对话','Delete chat')}
                  icon={Trash2}
                  color={red}
                  disabled={disabled}
                  onPress={() => {
                    open('deleteChat')
                  }}
                />
              </Group>
            )}
          </View>
        </ControlSheet>
      )}
    </View>
  )
  return (
    <>
      {workspace}
      {resources.panel}
      {copies.panel}
      {windowSize.tray && !foldInput && (
        <Tabletop
          blocked={
            !!sheet ||
            !!libraryEditor ||
            !!pane.visible ||
            !['chat', 'bots', 'tasks', 'settings', 'computers', 'terminal', 'files', 'dock'].includes(page)
          }
          primary={{
            title: t('常用','Favorites'),
            rows: [
              { label: t('新建对话','New chat'), icon: SquarePen, onPress: createChat },
              { label: t('电脑','Computers'), icon: Monitor, onPress: () => go('computers') },
              { label: t('定时任务','Schedules'), icon: Clock, onPress: () => go('tasks') },
              { label: t('文件管理','Files'), icon: FolderOpen, onPress: () => go('files') },
            ],
          }}
          secondary={
            recent.length
              ? {
                  title: t('最近对话','Recent chats'),
                  rows: recent.map((h) => ({
                    id: h.id,
                    label: h.title || t("未命名对话","Untitled chat"),
                    detail: h.model,
                    icon: MessageSquare,
                    onPress: () => {
                      const latest = latestView.current
                      if (latest && sameChatMode() && samePhoneStarterView(state, latest) &&
                          phoneTrayHistory(latest, chatOnly).some(row => row.id === h.id)) select(h.id)
                    },
                  })),
                }
              : {
                  title: t('工作台','Workspace'),
                  rows: [
                    { label: t('数字员工','Bots'), icon: Bot, onPress: () => go('bots') },
                    { label: t('手机助手','Phone assistant'), icon: Mic, onPress: () => go('assistantSettings') },
                    { label: t('Android 终端','Android terminal'), icon: Terminal, onPress: () => go('terminal', 'dock') },
                    { label: t('设置','Settings'), icon: Settings, onPress: () => go('settings') },
                  ],
                }
          }
        />
      )}
      <LibraryDialog editor={libraryEditor} close={closeLibraryEditor} blocked={disabled}
        pane={divider?.panel} insets={{ top: insets.top, left: insets.left, right: insets.right,
          bottom: Math.max(insets.bottom, wrap.paddingBottom, windowSize.tray?.height ?? 0) }} />
    </>
  )
}
