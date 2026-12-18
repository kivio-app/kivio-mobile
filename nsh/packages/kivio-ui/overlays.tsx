import { Scroll, View, signal, type JSX, type SheetDetent } from 'nsh'
import { AlertDialog, Dialog, Sheet } from 'nsh/base'
import { useKivioKit } from './context'
import type { GlyphName } from './identity'
import { IconButton, InsideSheet, Row, SearchBar, Txt } from './primitives'
import { radii, spacing } from './tokens'

// ─── KivioSheet ───────────────────────────────────────────────────────────────

export interface KivioSheetProps {
  open: boolean
  onClose: () => void
  title?: string
  subtitle?: string
  detents?: SheetDetent[]
  defaultDetent?: SheetDetent
  /** Render a scrollable body container (default `true`). Set `false` when embedding a virtualized `<List>`. */
  scrollable?: boolean
  /** Always render as a bottom `Sheet` even on wide screens (default `false`: switches to centered dialog on `>= 680x560`). */
  forceSheet?: boolean
  footer?: JSX.Element
  testID?: string
  children?: JSX.Element
}

/**
 * Adaptive modal sheet built on `nsh/base` `Sheet` (narrow/phone) and `Dialog` (wide tablet/desktop),
 * complete with grabber handle, header with close pill, scrollable content area, and sticky footer.
 */
export function KivioSheet(props: KivioSheetProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const asDialog = () => !props.forceSheet && kit.windowWidth() >= 680 && kit.windowHeight() >= 560
  const scrollable = () => props.scrollable !== false

  const header = () => (
    <If when={Boolean(props.title || props.subtitle)}>
      <View
        class="flex-row items-center justify-between gap-2"
        style={{
          paddingLeft: spacing.pageX,
          paddingRight: 12,
          paddingTop: asDialog() ? 16 : 6,
          paddingBottom: 12,
          borderBottomWidth: 1,
          borderColor: p().border,
        }}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <If when={Boolean(props.title)}>
            <Txt kind="title" role="header" numberOfLines={1}>
              {props.title}
            </Txt>
          </If>
          <If when={Boolean(props.subtitle)}>
            <Txt kind="meta" numberOfLines={1}>
              {props.subtitle}
            </Txt>
          </If>
        </View>
        <IconButton
          testID={props.testID ? `${props.testID}-close` : 'kivio-sheet-close'}
          icon="close"
          label={kit.t('关闭', 'Close')}
          compact
          color={p().secondary}
          onPress={props.onClose}
        />
      </View>
    </If>
  )

  const body = () => (
    <InsideSheet.Provider value={true}>
      {header()}
      <If
        when={scrollable()}
        else={<View style={{ flex: 1 }}>{props.children}</View>}
      >
        <Scroll
          style={{ flex: 1 }}
          contentStyle={{
            paddingHorizontal: spacing.pageX,
            paddingTop: 12,
            paddingBottom: 20,
            gap: 12,
          }}
        >
          {props.children}
        </Scroll>
      </If>
      <If when={Boolean(props.footer)}>
        <View
          style={{
            paddingHorizontal: spacing.pageX,
            paddingTop: 10,
            paddingBottom: asDialog() ? 16 : 'calc(14px + env(safe-area-inset-bottom))',
            borderTopWidth: 1,
            borderColor: p().border,
            backgroundColor: p().elevated,
          }}
        >
          {props.footer}
        </View>
      </If>
    </InsideSheet.Provider>
  )

  return (
    <If
      when={asDialog()}
      else={
        <Sheet
          testID={props.testID}
          open={props.open}
          side="bottom"
          detents={props.detents ?? ['medium', 'large']}
          defaultDetent={props.defaultDetent ?? 'medium'}
          grabber
          closeOnSwipe
          closeOnBackdropPress
          closeOnEscape
          accessibilityLabel={props.title ?? kit.t('面板', 'Sheet')}
          onOpenChange={(e) => {
            if (!e.open) props.onClose()
          }}
          backdropStyle={{
            backgroundColor: p().scrim,
          }}
          grabberStyle={{
            alignItems: 'center',
            justifyContent: 'center',
            paddingTop: 8,
            paddingBottom: 4,
          }}
          grabberContent={
            <View
              style={{
                width: 36,
                height: 4,
                borderRadius: 2,
                backgroundColor: p().strong,
                opacity: 0.4,
              }}
            />
          }
          popupStyle={{
            backgroundColor: p().elevated,
            borderTopLeftRadius: radii.sheet,
            borderTopRightRadius: radii.sheet,
            borderTopWidth: 1,
            borderColor: p().border,
            maxHeight: '92%',
            overflow: 'hidden',
            boxShadow: `0 -10px 30px -12px ${p().shadowStrong}`,
          }}
        >
          {body()}
        </Sheet>
      }
    >
      <Dialog
        testID={props.testID}
        open={props.open}
        animation="fade"
        closeOnBackdropPress
        closeOnEscape
        accessibilityLabel={props.title ?? kit.t('对话框', 'Dialog')}
        onOpenChange={(e) => {
          if (!e.open) props.onClose()
        }}
        backdropStyle={{
          backgroundColor: p().scrim,
        }}
        style={{
          width: '100%',
          height: '100%',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          pointerEvents: 'box-none',
        }}
      >
        <View
          testID={props.testID ? `${props.testID}-card` : 'kivio-sheet-card'}
          style={{
            width: '100%',
            maxWidth: 540,
            maxHeight: '84%',
            borderRadius: radii.dialog,
            backgroundColor: p().elevated,
            borderWidth: 1,
            borderColor: p().border,
            overflow: 'hidden',
            boxShadow: `0 20px 50px -14px ${p().shadowStrong}`,
          }}
        >
          {body()}
        </View>
      </Dialog>
    </If>
  )
}

// ─── KivioDialog ──────────────────────────────────────────────────────────────

export interface KivioDialogProps {
  open: boolean
  onClose: () => void
  title?: string
  description?: string
  footer?: JSX.Element
  maxWidth?: number
  role?: 'dialog' | 'alertdialog'
  closeOnBackdropPress?: boolean
  testID?: string
  children?: JSX.Element
}

/** Centered modal dialog wrapper over `nsh/base` `Dialog` with Paper-Warmth surface elevation. */
export function KivioDialog(props: KivioDialogProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()

  return (
    <Dialog
      testID={props.testID}
      open={props.open}
      animation="fade"
      role={props.role ?? 'dialog'}
      closeOnBackdropPress={props.closeOnBackdropPress ?? true}
      closeOnEscape
      accessibilityLabel={props.title ?? kit.t('对话框', 'Dialog')}
      accessibilityDescription={props.description}
      onOpenChange={(e) => {
        if (!e.open) props.onClose()
      }}
      backdropStyle={{
        backgroundColor: p().scrim,
      }}
      style={{
        width: '100%',
        height: '100%',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
        pointerEvents: 'box-none',
      }}
    >
      <View
        testID={props.testID ? `${props.testID}-card` : 'kivio-dialog-card'}
        style={{
          width: '100%',
          maxWidth: props.maxWidth ?? 460,
          maxHeight: '84%',
          borderRadius: radii.dialog,
          backgroundColor: p().elevated,
          borderWidth: 1,
          borderColor: p().border,
          overflow: 'hidden',
          boxShadow: `0 20px 50px -14px ${p().shadowStrong}`,
        }}
      >
        <InsideSheet.Provider value={true}>
          <If when={Boolean(props.title || props.description)}>
            <View
              class="flex-row items-start justify-between gap-2"
              style={{
                paddingLeft: spacing.pageX,
                paddingRight: 12,
                paddingTop: 18,
                paddingBottom: 12,
                borderBottomWidth: 1,
                borderColor: p().border,
              }}
            >
              <View style={{ flex: 1, gap: 4 }}>
                <If when={Boolean(props.title)}>
                  <Txt kind="title" role="header">
                    {props.title}
                  </Txt>
                </If>
                <If when={Boolean(props.description)}>
                  <Txt kind="meta" color={p().secondary}>
                    {props.description}
                  </Txt>
                </If>
              </View>
              <IconButton
                testID={props.testID ? `${props.testID}-close` : 'kivio-dialog-close'}
                icon="close"
                label={kit.t('关闭', 'Close')}
                compact
                color={p().secondary}
                onPress={props.onClose}
              />
            </View>
          </If>

          <View style={{ padding: spacing.pageX, gap: 12, flexShrink: 1 }}>{props.children}</View>

          <If when={Boolean(props.footer)}>
            <View
              class="flex-row items-center justify-end gap-2"
              style={{
                paddingHorizontal: spacing.pageX,
                paddingVertical: 12,
                borderTopWidth: 1,
                borderColor: p().border,
                backgroundColor: p().surface,
              }}
            >
              {props.footer}
            </View>
          </If>
        </InsideSheet.Provider>
      </View>
    </Dialog>
  )
}

// ─── AlertDialog Imperative Helpers ───────────────────────────────────────────

export interface ConfirmDestructiveOptions {
  title: string
  description?: string
  confirmLabel?: string
  cancelLabel?: string
  destructive?: boolean
}

/** Shows a native `AlertDialog` confirmation prompt; resolves `true` if confirmed, `false` otherwise. */
export async function confirmDestructive(options: ConfirmDestructiveOptions): Promise<boolean> {
  const result = await AlertDialog.show({
    title: options.title,
    description: options.description,
    presentation: 'alert',
    closeOnEscape: true,
    closeOnBackdropPress: false,
    actions: [
      { id: 'cancel', label: options.cancelLabel ?? 'Cancel', role: 'cancel' },
      {
        id: 'confirm',
        label: options.confirmLabel ?? 'Delete',
        role: options.destructive === false ? 'default' : 'destructive',
      },
    ],
  })
  return result.action === 'confirm'
}

export interface PromptInputOptions {
  title: string
  description?: string
  placeholder?: string
  defaultValue?: string
  confirmLabel?: string
  cancelLabel?: string
}

/** Shows a native `AlertDialog` with a single text input; resolves to the submitted string or `null` on cancel. */
export async function promptInput(options: PromptInputOptions): Promise<string | null> {
  const result = await AlertDialog.show({
    title: options.title,
    description: options.description,
    presentation: 'alert',
    closeOnEscape: true,
    input: {
      defaultValue: options.defaultValue ?? '',
      placeholder: options.placeholder ?? '',
    },
    actions: [
      { id: 'cancel', label: options.cancelLabel ?? 'Cancel', role: 'cancel' },
      { id: 'submit', label: options.confirmLabel ?? 'Save', role: 'default' },
    ],
  })
  if (result.action !== 'submit') return null
  return result.value ?? ''
}

// ─── QuickSwitcherDialog (⌘K Command Palette) ────────────────────────────────

export interface QuickSwitcherItem {
  id: string
  title: string
  subtitle?: string
  group?: string
  icon?: GlyphName
  leading?: JSX.Element
  keywords?: string
}

export interface QuickSwitcherDialogProps {
  open: boolean
  onClose: () => void
  items: readonly QuickSwitcherItem[]
  onSelect: (item: QuickSwitcherItem) => void
  placeholder?: string
  testID?: string
}

/** Searchable `⌘K` Quick Switcher dialog for jumping across threads, bots, projects, tasks, and pages. */
export function QuickSwitcherDialog(props: QuickSwitcherDialogProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const query = signal('')

  const filtered = () => {
    const q = query().trim().toLowerCase()
    if (!q) return props.items
    return props.items.filter((item) => {
      const hay = `${item.title} ${item.subtitle ?? ''} ${item.group ?? ''} ${item.keywords ?? ''}`.toLowerCase()
      return hay.includes(q)
    })
  }

  return (
    <KivioDialog
      open={props.open}
      onClose={() => {
        query.set('')
        props.onClose()
      }}
      title={kit.t('快速跳转', 'Quick Switcher')}
      maxWidth={560}
      testID={props.testID ?? 'quick-switcher-dialog'}
    >
      <SearchBar
        value={query()}
        onChange={(v) => query.set(v)}
        placeholder={props.placeholder ?? kit.t('搜索对话、Bot、项目或任务…', 'Jump to threads, bots, projects, tasks…')}
        autoFocus
        noMargin
        testID="quick-switcher-search"
      />
      <Scroll style={{ maxHeight: 360 }} contentStyle={{ paddingVertical: 4 }}>
        <If
          when={filtered().length > 0}
          else={
            <View style={{ paddingVertical: 28, alignItems: 'center' }}>
              <Txt kind="meta" color={p().muted}>
                {kit.t('没有找到匹配项', 'No matching results')}
              </Txt>
            </View>
          }
        >
          <Each of={filtered()} key={(item) => item.id}>
            {(item) => (
              <Row
                title={item().title}
                subtitle={item().subtitle ?? item().group}
                icon={item().leading ? undefined : item().icon ?? 'spark'}
                leading={item().leading}
                inset={false}
                onPress={() => {
                  const chosen = item()
                  query.set('')
                  props.onClose()
                  props.onSelect(chosen)
                }}
              />
            )}
          </Each>
        </If>
      </Scroll>
    </KivioDialog>
  )
}
