import { View, computed, context, signal, type JSX } from 'nsh'
import { Button, SplitView, type ColumnVisibility } from 'nsh/base'
import type { AppTab, Host } from '../../src/core/types'
import { useKivioKit } from './context'
import { Glyph, Logo, type GlyphName } from './identity'
import { ConnectionStatusDot, DetailAtRoot, Txt } from './primitives'
import { READING_MAX_WIDTH, radii } from './tokens'

// ─── Responsive Breakpoints & Layout Metrics ──────────────────────────────────

export interface LayoutBreakdown {
  rail: number
  sidebar: number
  wide: boolean
  canSplit: boolean
}

/** Responsive breakpoint calculator mirroring `src/ui/routes.ts` `layoutFor()`. */
export function layoutFor(width: number, fontScale = 1, paired = true): LayoutBreakdown {
  const wide = width >= 680
  const rail = wide ? (fontScale > 1.3 ? 92 : 78) : 0
  const available = paired && wide ? width - rail - 360 : 0
  const sidebarMax = width >= 1180 ? 348 : 316
  const canSplit = wide && available >= 260
  const sidebar = canSplit ? Math.min(available, sidebarMax) : 0
  return { rail, sidebar, wide, canSplit }
}

export interface LayoutMetrics {
  rail: number
  sidebar: number
  wide: boolean
  canSplit: boolean
  sidebarCollapsed: boolean
  toggleSidebar: () => void
  detailWidth: number
}

const defaultLayoutMetrics: LayoutMetrics = {
  rail: 0,
  sidebar: 0,
  wide: false,
  canSplit: false,
  sidebarCollapsed: false,
  toggleSidebar: () => {},
  detailWidth: 390,
}

export const LayoutMetricsContext = context<LayoutMetrics>(defaultLayoutMetrics)

export function useLayoutMetrics(): LayoutMetrics {
  return LayoutMetricsContext()
}

/** Extra horizontal padding beyond `basePad` to center reading panes at `READING_MAX_WIDTH` on wide viewports. */
export function useReadingExtraPad(maxWidth = READING_MAX_WIDTH, basePad = 20): number {
  const metrics = useLayoutMetrics()
  const target = maxWidth + basePad * 2
  return metrics.detailWidth > target ? Math.floor((metrics.detailWidth - target) / 2) : 0
}

// ─── Tab Metadata ─────────────────────────────────────────────────────────────

export interface NavTabSpec {
  id: AppTab
  glyph: GlyphName
  zh: string
  en: string
}

const ALL_TABS: readonly NavTabSpec[] = [
  { id: 'home', glyph: 'home', zh: '首页', en: 'Home' },
  { id: 'bots', glyph: 'bots', zh: 'Bots', en: 'Bots' },
  { id: 'workspace', glyph: 'workspace', zh: '工作区', en: 'Workspace' },
  { id: 'tasks', glyph: 'tasks', zh: '任务', en: 'Tasks' },
  { id: 'settings', glyph: 'settings', zh: '设置', en: 'Settings' },
]

// ─── AdaptiveShell ────────────────────────────────────────────────────────────

export interface AdaptiveShellProps {
  /** Currently active root tab (`home | bots | workspace | tasks | settings`). */
  activeTab: AppTab
  /** Invoked when user selects a tab on the left rail or bottom tab bar. */
  onSelectTab: (tab: AppTab) => void
  /** Badge count rendered on the Home tab (e.g. pending approvals/questions + unread count). */
  pendingCount?: number
  /** Optional connection dot status shown in the wide Sidebar Rail footer. */
  connectionStatus?: Host['status']
  /** Optional Compose / New Conversation trigger shown on the rail & mobile floating action button. */
  onCompose?: () => void
  /** Optional `⌘K` Quick Switcher trigger shown in the wide rail. */
  onQuickSwitcher?: () => void
  /** Hide navigation chrome (e.g. during first-time Welcome/Setup or deep mobile detail view). */
  hideNav?: boolean
  /** On compact screens, set true when displaying the `detail` pane instead of `master`. */
  showDetail?: boolean
  /** Master list pane (shown in the SplitView sidebar on wide screens, or main view on compact screens). */
  master?: JSX.Element
  /** Detail pane (shown beside `master` in SplitView on wide screens, or pushed over `master` on compact screens when `showDetail` is true). */
  detail?: JSX.Element
  /** Single-pane fallback content when `master`/`detail` split is not used. */
  children?: JSX.Element
  /** Preferred width of the master pane in wide SplitView (default `320`). */
  sidebarWidth?: number
  testID?: string
}

function PendingBadgePill(props: { count: number }) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const label = () => (props.count > 99 ? '99+' : String(props.count))

  return (
    <If when={props.count > 0}>
      <View
        testID="kivio-pending-badge"
        style={{
          position: 'absolute',
          top: -3,
          right: -6,
          minWidth: 17,
          height: 17,
          borderRadius: 8.5,
          paddingHorizontal: 4,
          backgroundColor: p().danger,
          alignItems: 'center',
          justifyContent: 'center',
          borderWidth: 1.5,
          borderColor: p().bg,
        }}
      >
        <Txt kind="meta" color="#ffffff" weight="700" style={{ fontSize: 10, lineHeight: 12 }}>
          {label()}
        </Txt>
      </View>
    </If>
  )
}

/**
 * Responsive Kivio application shell powered by `horizontalSizeClass()`, `windowSize()`, and `nsh/base` `SplitView`.
 * - Wide (`>= 680pt`): Sleek Left Sidebar Rail (5 tabs + pending badge + Compose + ⌘K + connection/theme footer) + Master/Detail `SplitView`.
 * - Compact (`< 680pt`): Stack pane + safe-area Bottom Tab Bar with pending badge & floating Compose button.
 */
export function AdaptiveShell(props: AdaptiveShellProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const sidebarCollapsed = signal(false)

  const wide = computed(() => !kit.compactMode() && kit.windowWidth() >= 680)
  const breakdown = computed(() => layoutFor(kit.windowWidth(), 1, !props.hideNav))
  const hasSplit = () => Boolean(props.master && props.detail)
  const columnVisibility = (): ColumnVisibility => (sidebarCollapsed() ? 'detailOnly' : 'all')

  const toggleSidebar = () => {
    kit.feedback('select')
    sidebarCollapsed.update((v) => !v)
  }

  const metrics = computed<LayoutMetrics>(() => {
    const b = breakdown()
    const collapsed = sidebarCollapsed()
    const activeSidebar = b.canSplit && hasSplit() && !collapsed ? (props.sidebarWidth ?? b.sidebar) : 0
    return {
      rail: props.hideNav ? 0 : b.rail,
      sidebar: activeSidebar,
      wide: b.wide,
      canSplit: b.canSplit && hasSplit(),
      sidebarCollapsed: collapsed,
      toggleSidebar,
      detailWidth: Math.max(320, kit.windowWidth() - (props.hideNav ? 0 : b.rail) - activeSidebar),
    }
  })

  const toggleTheme = () => {
    kit.feedback('select')
    kit.setThemeMode(kit.dark() ? 'light' : 'dark')
  }

  const badgeCount = () => Math.max(0, props.pendingCount ?? 0)

  const renderRail = () => (
    <View
      testID="kivio-rail"
      style={{
        width: 78,
        backgroundColor: kit.dark() ? p().card : p().surface,
        borderRightWidth: 1,
        borderColor: p().border,
        paddingTop: 14,
        paddingBottom: 14,
        alignItems: 'center',
        justifyContent: 'space-between',
        flexShrink: 0,
      }}
    >
      {/* Top: Brand Mark + Primary Navigation Tabs */}
      <View style={{ alignItems: 'center', gap: 6, width: '100%' }}>
        <View style={{ paddingVertical: 6, marginBottom: 4 }}>
          <Logo size={26} />
        </View>

        <If when={Boolean(props.onCompose)}>
          <Button
            testID="kivio-compose-btn"
            accessibilityLabel={kit.t('新建对话', 'New conversation')}
            onPress={() => {
              kit.feedback('select')
              props.onCompose?.()
            }}
            style={{
              width: 44,
              height: 44,
              borderRadius: 14,
              backgroundColor: p().prominent,
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: 8,
            }}
            activeStyle={{ opacity: 0.85 }}
          >
            <Glyph name="compose" size={19} color={p().onProminent} strokeWidth={1.9} />
          </Button>
        </If>

        <Each of={ALL_TABS} key={(tab) => tab.id}>
          {(tab) => {
            const active = () => props.activeTab === tab().id
            const label = () => kit.t(tab().zh, tab().en)
            return (
              <Button
                testID={`tab-${tab().id}`}
                accessibilityLabel={label()}
                selected={active()}
                onPress={() => {
                  kit.feedback('select')
                  props.onSelectTab(tab().id)
                }}
                style={{
                  width: 62,
                  paddingVertical: 7,
                  borderRadius: 12,
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 3,
                  backgroundColor: active() ? p().soft : 'transparent',
                }}
                hoverStyle={{ backgroundColor: active() ? p().soft : p().hover }}
                activeStyle={{ opacity: 0.78 }}
              >
                <View style={{ position: 'relative' }}>
                  <Glyph
                    name={tab().glyph}
                    size={20}
                    color={active() ? p().accent : p().muted}
                    strokeWidth={active() ? 2.0 : 1.75}
                  />
                  <If when={tab().id === 'home'}>
                    <PendingBadgePill count={badgeCount()} />
                  </If>
                </View>
                <Txt
                  kind="meta"
                  color={active() ? p().accent : p().muted}
                  weight={active() ? '600' : '500'}
                  numberOfLines={1}
                  style={{ fontSize: 10.5, lineHeight: 13 }}
                >
                  {label()}
                </Txt>
              </Button>
            )
          }}
        </Each>
      </View>

      {/* Bottom: Quick Switcher, Sidebar Collapse, Connection Dot & Theme Toggle */}
      <View style={{ alignItems: 'center', gap: 8 }}>
        <If when={Boolean(props.onQuickSwitcher)}>
          <Button
            testID="kivio-quick-switcher-btn"
            accessibilityLabel={kit.t('快速跳转', 'Quick switcher')}
            onPress={() => {
              kit.feedback('select')
              props.onQuickSwitcher?.()
            }}
            style={{
              width: 40,
              height: 36,
              borderRadius: 11,
              backgroundColor: p().card,
              borderWidth: 1,
              borderColor: p().border,
              alignItems: 'center',
              justifyContent: 'center',
            }}
            hoverStyle={{ backgroundColor: p().hover }}
          >
            <Glyph name="command" size={16} color={p().secondary} strokeWidth={1.85} />
          </Button>
        </If>

        <If when={hasSplit()}>
          <Button
            testID="kivio-sidebar-toggle"
            accessibilityLabel={
              sidebarCollapsed() ? kit.t('展开列表', 'Show sidebar') : kit.t('收起列表', 'Hide sidebar')
            }
            onPress={toggleSidebar}
            style={{
              width: 40,
              height: 36,
              borderRadius: 11,
              alignItems: 'center',
              justifyContent: 'center',
            }}
            hoverStyle={{ backgroundColor: p().hover }}
          >
            <Glyph
              name={sidebarCollapsed() ? 'sidebarOpen' : 'sidebarClose'}
              size={17}
              color={p().secondary}
              strokeWidth={1.8}
            />
          </Button>
        </If>

        <View style={{ alignItems: 'center', gap: 10, paddingTop: 2 }}>
          <If when={Boolean(props.connectionStatus)}>
            <ConnectionStatusDot status={props.connectionStatus!} size={8} testID="kivio-rail-status-dot" />
          </If>
          <Button
            testID="kivio-theme-toggle"
            accessibilityLabel={kit.dark() ? kit.t('切换浅色', 'Switch to light theme') : kit.t('切换深色', 'Switch to dark theme')}
            onPress={toggleTheme}
            style={{
              width: 34,
              height: 34,
              borderRadius: 17,
              backgroundColor: p().card,
              borderWidth: 1,
              borderColor: p().border,
              alignItems: 'center',
              justifyContent: 'center',
            }}
            hoverStyle={{ backgroundColor: p().hover }}
          >
            <Glyph name={kit.dark() ? 'sun' : 'moon'} size={15} color={p().secondary} strokeWidth={1.85} />
          </Button>
        </View>
      </View>
    </View>
  )

  const renderCompactTabBar = () => (
    <View
      testID="kivio-tabbar"
      style={{
        backgroundColor: p().glass,
        borderTopWidth: 1,
        borderColor: p().border,
        paddingTop: 6,
        paddingBottom: 'calc(6px + env(safe-area-inset-bottom))',
        paddingHorizontal: 8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-around',
      }}
    >
      <Each of={ALL_TABS} key={(tab) => tab.id}>
        {(tab) => {
          const active = () => props.activeTab === tab().id
          const label = () => kit.t(tab().zh, tab().en)
          return (
            <Button
              testID={`tab-${tab().id}`}
              accessibilityLabel={label()}
              selected={active()}
              onPress={() => {
                kit.feedback('select')
                props.onSelectTab(tab().id)
              }}
              style={{
                flex: 1,
                alignItems: 'center',
                justifyContent: 'center',
                paddingVertical: 5,
                borderRadius: 12,
                gap: 3,
                backgroundColor: active() ? p().soft : 'transparent',
              }}
              activeStyle={{ opacity: 0.72 }}
            >
              <View style={{ position: 'relative' }}>
                <Glyph
                  name={tab().glyph}
                  size={20}
                  color={active() ? p().accent : p().muted}
                  strokeWidth={active() ? 2.0 : 1.75}
                />
                <If when={tab().id === 'home'}>
                  <PendingBadgePill count={badgeCount()} />
                </If>
              </View>
              <Txt
                kind="meta"
                color={active() ? p().accent : p().muted}
                weight={active() ? '600' : '500'}
                numberOfLines={1}
                style={{ fontSize: 10.5, lineHeight: 13 }}
              >
                {label()}
              </Txt>
            </Button>
          )
        }}
      </Each>
    </View>
  )

  return (
    <LayoutMetricsContext.Provider value={metrics()}>
      <If
        when={wide()}
        else={
          <View
            testID={props.testID ?? 'kivio-shell-compact'}
            style={{
              flex: 1,
              backgroundColor: p().bg,
            }}
          >
            <View style={{ flex: 1, position: 'relative' }}>
              <If
                when={hasSplit()}
                else={props.master ?? props.children}
              >
                <If when={Boolean(props.showDetail)} else={props.master}>
                  {props.detail}
                </If>
              </If>

              <If when={Boolean(props.onCompose && !props.hideNav && !props.showDetail)}>
                <Button
                  testID="kivio-compose-fab"
                  accessibilityLabel={kit.t('新建对话', 'New conversation')}
                  onPress={() => {
                    kit.feedback('select')
                    props.onCompose?.()
                  }}
                  style={{
                    position: 'absolute',
                    right: 18,
                    bottom: 16,
                    width: 50,
                    height: 50,
                    borderRadius: radii.pill,
                    backgroundColor: p().prominent,
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: `0 8px 20px -6px ${p().shadowStrong}`,
                  }}
                  activeStyle={{ opacity: 0.86 }}
                >
                  <Glyph name="compose" size={20} color={p().onProminent} strokeWidth={1.9} />
                </Button>
              </If>
            </View>

            <If when={!props.hideNav && !props.showDetail}>{renderCompactTabBar()}</If>
          </View>
        }
      >
        <View
          testID={props.testID ?? 'kivio-shell-wide'}
          style={{
            flex: 1,
            flexDirection: 'row',
            backgroundColor: p().bg,
          }}
        >
          <If when={!props.hideNav}>{renderRail()}</If>
          <View style={{ flex: 1 }}>
            <If
              when={hasSplit()}
              else={props.master ?? props.children}
            >
              <SplitView
                testID="kivio-split-view"
                columnVisibility={columnVisibility()}
                sidebarWidth={{ ideal: props.sidebarWidth ?? 320, min: 260, max: 400 }}
                onColumnVisibilityChange={(e) => {
                  sidebarCollapsed.set(e.columnVisibility === 'detailOnly')
                }}
                style={{ flex: 1 }}
                sidebar={
                  <View
                    testID="kivio-master-pane"
                    style={{
                      flex: 1,
                      backgroundColor: p().bg,
                      borderRightWidth: 1,
                      borderColor: p().border,
                    }}
                  >
                    {props.master}
                  </View>
                }
                detail={
                  <DetailAtRoot.Provider value={true}>
                    <View
                      testID="kivio-detail-pane"
                      style={{
                        flex: 1,
                        backgroundColor: p().bg,
                      }}
                    >
                      {props.detail}
                    </View>
                  </DetailAtRoot.Provider>
                }
              />
            </If>
          </View>
        </View>
      </If>
    </LayoutMetricsContext.Provider>
  )
}
