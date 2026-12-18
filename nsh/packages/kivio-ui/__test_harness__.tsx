import { Scroll, View, mount, signal } from 'nsh'
import type { AppTab } from '../../src/core/types'
import {
  AdaptiveShell,
  Badge,
  BotFace,
  ConnectionStatus,
  DeviceColorDot,
  DeviceEmblem,
  EmptyState,
  Field,
  FilterPill,
  Header,
  HeaderActionPill,
  IconButton,
  KivioButton,
  KivioProvider,
  KivioSheet,
  Logo,
  ProjectBadge,
  Row,
  RunStatusBadge,
  SearchBar,
  Section,
  Segments,
  SurfaceCard,
  ToggleRow,
  TopSyncBar,
  Txt,
  useKivioKit,
} from './index'

function ShowcaseContent() {
  const kit = useKivioKit()
  const activeTab = signal<AppTab>('home')
  const segmentIdx = signal(0)
  const pressedRow = signal('none')
  const sheetOpen = signal(false)
  const query = signal('')
  const fieldText = signal('')
  const toggleOn = signal(true)
  const showDetail = signal(false)

  const master = (
    <View style={{ flex: 1 }}>
      <Header
        title={kit.t('首页', 'Home')}
        subtitle={kit.dark() ? 'dark-active' : 'light-active'}
        subtitleDot={kit.palette().success}
        leading={<Logo size={22} />}
        right={
          <HeaderActionPill>
            <IconButton
              testID="btn-toggle-theme"
              icon={kit.dark() ? 'sun' : 'moon'}
              label="Toggle Theme"
              compact
              onPress={() => kit.setThemeMode(kit.dark() ? 'light' : 'dark')}
            />
            <IconButton
              testID="btn-toggle-locale"
              icon="globe"
              label="Toggle Locale"
              compact
              onPress={() => kit.setLocale(kit.locale() === 'zh' ? 'en' : 'zh')}
            />
          </HeaderActionPill>
        }
      />
      <TopSyncBar active={false} />
      <Scroll style={{ flex: 1 }} contentStyle={{ paddingBottom: 24, gap: 8 }}>
        <View style={{ paddingHorizontal: 20, paddingTop: 4, gap: 6 }}>
          <Txt testID="state-theme" kind="meta">
            {`theme:${kit.dark() ? 'dark' : 'light'}:${kit.palette().bg}`}
          </Txt>
          <Txt testID="state-locale" kind="meta">
            {`locale:${kit.locale()}:${kit.t('中文标题', 'English Title')}`}
          </Txt>
          <Txt testID="state-tab" kind="meta">
            {`tab:${activeTab()}`}
          </Txt>
          <Txt testID="state-segment" kind="meta">
            {`segment:${segmentIdx()}`}
          </Txt>
          <Txt testID="state-row" kind="meta">
            {`row:${pressedRow()}`}
          </Txt>
        </View>

        <Segments
          testID="demo-segments"
          variant="pill"
          items={[kit.t('最近', 'Recent'), kit.t('项目', 'Projects'), kit.t('集合', 'Sets')]}
          index={segmentIdx()}
          onChange={(idx) => segmentIdx.set(idx)}
        />

        <SearchBar
          testID="demo-search"
          value={query()}
          onChange={(v) => query.set(v)}
          placeholder={kit.t('搜索对话', 'Search threads')}
        />

        <View class="flex-row items-center gap-2" style={{ paddingHorizontal: 20 }}>
          <FilterPill
            testID="demo-filter"
            label={kit.t('全部电脑', 'All computers')}
            count={2}
            active
            chevron
            onPress={() => kit.notice(kit.t('已打开筛选', 'Filter opened'), 'info')}
          />
          <ConnectionStatus status="online" />
          <RunStatusBadge status="running" elapsed="12s" />
        </View>

        <Section
          title={kit.t('设备与对话', 'Devices & Threads')}
          count={2}
          actionLabel={kit.t('打开面板', 'Open Sheet')}
          onAction={() => sheetOpen.set(true)}
        />

        <SurfaceCard style={{ marginHorizontal: 16 }}>
          <Row
            testID="row-active"
            title="MacBook Pro"
            preview="Streaming refactor summary"
            subtitle="Online"
            unread
            selected={pressedRow() === 'active'}
            leading={<DeviceEmblem environmentId="env-macbook-pro" online size={26} />}
            right={<Badge label="Live" tone="success" dot />}
            onPress={() => pressedRow.set('active')}
          />
          <Row
            testID="row-disabled"
            title="Disabled Host"
            subtitle="Offline"
            disabled
            leading={<DeviceColorDot environmentId="env-linux-gpu" online={false} />}
            onPress={() => pressedRow.set('disabled')}
          />
          <Row
            testID="row-bot"
            title="Momo Assistant"
            subtitle="Bot · Ready"
            leading={<BotFace id="momo-1" name="Momo" size={32} />}
            hideBorder
            onPress={() => pressedRow.set('bot')}
          />
        </SurfaceCard>

        <View style={{ paddingHorizontal: 20, gap: 10, paddingTop: 6 }}>
          <View class="flex-row items-center gap-2">
            <ProjectBadge name="Kivio Mobile" size={24} />
            <ProjectBadge name="中文项目" size={24} faded />
          </View>

          <Field
            testID="demo-field"
            label={kit.t('工作区地址', 'Workspace URL')}
            value={fieldText()}
            onChange={(v) => fieldText.set(v)}
            placeholder="https://example.kivio.app"
          />

          <SurfaceCard>
            <ToggleRow
              testID="demo-toggle"
              title={kit.t('触觉反馈', 'Haptics')}
              checked={toggleOn()}
              onChange={(v) => toggleOn.set(v)}
              hideBorder
            />
          </SurfaceCard>

          <View class="flex-row items-center gap-2">
            <KivioButton
              testID="btn-open-sheet"
              label={kit.t('打开弹窗', 'Open Sheet')}
              variant="primary"
              onPress={() => sheetOpen.set(true)}
            />
            <KivioButton
              testID="btn-toast"
              label={kit.t('发通知', 'Notify')}
              variant="secondary"
              onPress={() => kit.notice('Saved successfully', 'success')}
            />
          </View>
        </View>
      </Scroll>

      <KivioSheet
        testID="demo-sheet"
        open={sheetOpen()}
        onClose={() => sheetOpen.set(false)}
        title={kit.t('选项面板', 'Options Sheet')}
        subtitle="Kivio Paper-Warmth"
      >
        <Txt testID="sheet-body-text" kind="body">
          Sheet Body Content
        </Txt>
        <KivioButton
          testID="sheet-done-btn"
          label={kit.t('完成', 'Done')}
          onPress={() => sheetOpen.set(false)}
        />
      </KivioSheet>
    </View>
  )

  const detail = (
    <View testID="demo-detail-content" style={{ flex: 1 }}>
      <Header title="Detail Workspace" subtitle="Connected" onBack={() => showDetail.set(false)} />
      <EmptyState
        icon="spark"
        title="Ready to Build"
        body="Select a thread on the left to inspect streaming tool calls."
      />
    </View>
  )

  return (
    <AdaptiveShell
      activeTab={activeTab()}
      onSelectTab={(tab) => activeTab.set(tab)}
      pendingCount={3}
      connectionStatus="online"
      showDetail={showDetail()}
      onCompose={() => kit.notice('Compose tapped', 'info')}
      onQuickSwitcher={() => kit.notice('Quick switcher', 'info')}
      master={master}
      detail={detail}
    />
  )
}

function HarnessApp() {
  return (
    <KivioProvider initialThemeMode="light" initialLocale="en" disableStorage>
      <ShowcaseContent />
    </KivioProvider>
  )
}

mount(() => <HarnessApp />)
