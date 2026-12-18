import {
  Animated,
  Canvas,
  Easing,
  Keyboard,
  Text,
  View,
  cleanup,
  context,
  createAnimatedValue,
  effect,
  signal,
  type InputRef,
  type JSX,
  type KeyboardType,
  type ReturnKeyType,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'nsh'
import { Button, Input, Switch, Tab, Tabs } from 'nsh/base'
import type { Host } from '../../src/core/types'
import { useKivioKit } from './context'
import { Glyph, type GlyphName } from './identity'
import { radii, spacing, typography, type TextKind } from './tokens'

/** Context indicating a component is rendered inside a Sheet or Dialog (skips top safe-area inset in Header). */
export const InsideSheet = context<boolean>(false)

/** Context indicating a detail screen sits at the root of a wide SplitView (suppresses redundant Back chevron). */
export const DetailAtRoot = context<boolean>(false)

// ─── Typography ───────────────────────────────────────────────────────────────

export interface TxtProps {
  kind?: TextKind
  color?: string
  align?: TextStyle['textAlign']
  weight?: TextStyle['fontWeight']
  numberOfLines?: number
  selectable?: boolean
  role?: 'header' | 'text'
  accessibilityLabel?: string
  testID?: string
  class?: string
  style?: StyleProp<TextStyle>
  children?: JSX.Element
}

/** Semantic typography primitive covering all 6 Kivio Paper-Warmth × T3 text styles. */
export function Txt(props: TxtProps) {
  const kit = useKivioKit()
  const kind = () => props.kind ?? 'body'
  const base = () => typography[kind()]
  const defaultColor = () => (kind() === 'meta' ? kit.palette().muted : kit.palette().text)

  return (
    <Text
      testID={props.testID}
      role={props.role}
      accessibilityLabel={props.accessibilityLabel}
      class={props.class}
      style={[
        base(),
        {
          color: props.color ?? defaultColor(),
          textAlign: props.align,
          fontWeight: props.weight ?? base().fontWeight,
          numberOfLines: props.numberOfLines,
          textOverflow: props.numberOfLines ? 'ellipsis' : undefined,
          userSelect: props.selectable ? 'text' : undefined,
        },
        props.style,
      ]}
    >
      {props.children}
    </Text>
  )
}

// ─── Surface & Section Containers ─────────────────────────────────────────────

export interface SurfaceCardProps {
  padded?: boolean
  elevated?: boolean
  testID?: string
  class?: string
  style?: StyleProp<ViewStyle>
  children?: JSX.Element
}

/** Warm squircle-rounded card (`r=20`) with hairline border and subtle elevation. */
export function SurfaceCard(props: SurfaceCardProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()

  return (
    <View
      testID={props.testID}
      class={props.class}
      style={[
        {
          borderRadius: radii.card,
          backgroundColor: props.elevated ? p().elevated : p().card,
          borderWidth: 1,
          borderColor: p().border,
          overflow: 'hidden',
          padding: props.padded ? 16 : 0,
          boxShadow: kit.dark() ? undefined : `0 1px 4px ${p().shadow}`,
        },
        props.style,
      ]}
    >
      {props.children}
    </View>
  )
}

export interface SectionAction {
  label: string
  onPress: () => void
  disabled?: boolean
  busy?: boolean
}

export interface SectionProps {
  title: string
  count?: number
  highlight?: boolean
  collapsed?: boolean
  onToggle?: () => void
  actionLabel?: string
  onAction?: () => void
  action?: SectionAction
  uppercase?: boolean
  testID?: string
}

/** Crisp muted or highlighted section header with optional count, collapsible chevron, and trailing action. */
export function Section(props: SectionProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const resolvedAction = (): SectionAction | undefined =>
    props.action ?? (props.actionLabel && props.onAction ? { label: props.actionLabel, onPress: props.onAction } : undefined)

  const titleInk = () => (props.highlight ? p().warning : p().muted)

  const heading = () => (
    <View class="flex-row items-center gap-1.5 flex-1" style={{ paddingVertical: 5 }}>
      <Txt
        kind="meta"
        color={titleInk()}
        weight="600"
        style={{
          fontSize: 12.5,
          letterSpacing: props.uppercase ? 0.5 : 0.1,
          textTransform: props.uppercase ? 'uppercase' : 'none',
          flexShrink: 1,
        }}
      >
        {props.title}
      </Txt>
      <If when={props.count !== undefined}>
        <Txt
          kind="meta"
          color={titleInk()}
          weight="500"
          style={{ opacity: props.highlight ? 0.95 : 0.78 }}
        >
          {String(props.count)}
        </Txt>
      </If>
      <If when={props.onToggle !== undefined}>
        <Glyph
          name={props.collapsed ? 'chevronRight' : 'chevronDown'}
          size={13}
          color={p().muted}
          strokeWidth={1.8}
        />
      </If>
    </View>
  )

  return (
    <View
      testID={props.testID}
      class="flex-row items-center"
      style={{
        paddingLeft: spacing.pageX,
        paddingRight: 12,
        marginTop: 14,
        minHeight: 34,
      }}
    >
      <If when={props.onToggle !== undefined} else={heading()}>
        <Button
          accessibilityLabel={props.title}
          expanded={!props.collapsed}
          onPress={() => {
            kit.feedback('select')
            props.onToggle?.()
          }}
          style={{ flex: 1, flexDirection: 'row', alignItems: 'center' }}
          activeStyle={{ opacity: 0.6 }}
        >
          {heading()}
        </Button>
      </If>
      <If when={resolvedAction()}>
        {(act) => (
          <Button
            accessibilityLabel={act().label}
            disabled={act().disabled || act().busy}
            onPress={() => {
              kit.feedback('select')
              act().onPress()
            }}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 3,
              minHeight: 34,
              paddingHorizontal: 8,
              borderRadius: 10,
            }}
            activeStyle={{ opacity: 0.55 }}
          >
            <Txt kind="meta" color={p().accent} weight="500">
              {act().label}
            </Txt>
            <Glyph name="chevronRight" size={13} color={p().accent} strokeWidth={1.85} />
          </Button>
        )}
      </If>
    </View>
  )
}

// ─── Buttons & Controls ───────────────────────────────────────────────────────

export type ButtonVariant = 'primary' | 'secondary' | 'plain' | 'danger'
export type ButtonSize = 'sm' | 'md'

export interface KivioButtonProps {
  label: string
  onPress: () => void
  variant?: ButtonVariant
  size?: ButtonSize
  busy?: boolean
  disabled?: boolean
  selected?: boolean
  icon?: GlyphName | JSX.Element
  fullWidth?: boolean
  accessibilityLabel?: string
  testID?: string
  style?: StyleProp<ViewStyle>
}

/** Pill CTA button built on `nsh/base` `Button` with Kivio primary/secondary/plain/danger styling. */
export function KivioButton(props: KivioButtonProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const variant = () => props.variant ?? 'primary'
  const size = () => props.size ?? 'md'
  const isDisabled = () => Boolean(props.disabled || props.busy)

  const fg = () => {
    if (props.disabled) return p().muted
    const v = variant()
    if (v === 'primary') return p().onProminent
    if (v === 'danger') return p().danger
    if (v === 'plain') return p().accent
    return p().text
  }

  const bg = () => {
    if (props.disabled) return p().hover
    const v = variant()
    if (v === 'primary') return p().prominent
    if (v === 'danger') return p().dangerSoft
    if (v === 'plain') return 'transparent'
    return props.selected ? p().soft : p().surface
  }

  const borderColor = () => {
    if (props.disabled) return 'transparent'
    const v = variant()
    if (v === 'secondary') return props.selected ? p().softLine : p().border
    if (v === 'danger') return 'transparent'
    return 'transparent'
  }

  const renderIcon = () => {
    const ic = props.icon
    if (!ic) return null
    if (typeof ic === 'string') {
      return <Glyph name={ic as GlyphName} size={size() === 'sm' ? 14 : 16} color={fg()} strokeWidth={1.85} />
    }
    return ic
  }

  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      disabled={isDisabled()}
      busy={props.busy}
      selected={props.selected}
      onPress={() => {
        if (isDisabled()) return
        kit.feedback('select')
        props.onPress()
      }}
      style={[
        {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: size() === 'sm' ? 6 : 8,
          minHeight: size() === 'sm' ? 34 : spacing.touch,
          paddingHorizontal: variant() === 'plain' ? 12 : size() === 'sm' ? 14 : 18,
          paddingVertical: size() === 'sm' ? 6 : 10,
          borderRadius: radii.pill,
          backgroundColor: bg(),
          borderWidth: 1,
          borderColor: borderColor(),
          width: props.fullWidth ? '100%' : undefined,
        },
        props.style,
      ]}
      activeStyle={{
        opacity: 0.84,
        backgroundColor: variant() === 'plain' ? p().surface : bg(),
      }}
      hoverStyle={{
        opacity: 0.94,
      }}
      disabledStyle={{
        opacity: 0.6,
      }}
    >
      <If when={props.busy} else={renderIcon()}>
        <Spinner size={size() === 'sm' ? 13 : 15} color={fg()} />
      </If>
      <Txt
        kind={size() === 'sm' ? 'meta' : 'label'}
        color={fg()}
        weight={variant() === 'primary' ? '600' : '500'}
        align="center"
        numberOfLines={1}
        style={{ flexShrink: 1 }}
      >
        {props.label}
      </Txt>
    </Button>
  )
}

export interface IconButtonProps {
  icon: GlyphName | JSX.Element
  label: string
  onPress: () => void
  disabled?: boolean
  busy?: boolean
  color?: string
  fill?: string
  size?: number
  compact?: boolean
  testID?: string
  style?: StyleProp<ViewStyle>
}

/** Compact circular/squircle hit-target icon button built on `nsh/base` `Button`. */
export function IconButton(props: IconButtonProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const hit = () => (props.compact ? spacing.compactTouch : 38)
  const iconSize = () => props.size ?? (props.compact ? 16 : 18)
  const isDisabled = () => Boolean(props.disabled || props.busy)
  const ink = () => (props.disabled ? p().muted : props.color ?? p().text)

  const renderGlyph = () => {
    const ic = props.icon
    if (typeof ic === 'string') {
      return <Glyph name={ic as GlyphName} size={iconSize()} color={ink()} strokeWidth={props.fill ? 2.0 : 1.8} />
    }
    return ic
  }

  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.label}
      disabled={isDisabled()}
      busy={props.busy}
      hitSlop={props.compact ? 6 : 4}
      onPress={() => {
        if (isDisabled()) return
        kit.feedback('select')
        props.onPress()
      }}
      style={[
        {
          width: hit(),
          height: hit(),
          borderRadius: hit() / 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: props.disabled && props.fill ? p().hover : props.fill ?? 'transparent',
          flexShrink: 0,
        },
        props.style,
      ]}
      activeStyle={{
        backgroundColor: props.fill ? props.fill : p().hover,
        opacity: props.fill ? 0.86 : 1,
      }}
      hoverStyle={{
        backgroundColor: props.fill ? props.fill : p().hover,
      }}
    >
      <If when={props.busy} else={renderGlyph()}>
        <Spinner size={15} color={p().accent} />
      </If>
    </Button>
  )
}

// ─── Header ───────────────────────────────────────────────────────────────────

export interface HeaderSearchConfig {
  value: string | null
  onChange: (value: string | null) => void
  placeholder: string
  autoFocus?: boolean
  onSubmit?: () => void
}

export interface HeaderActionPillProps {
  children?: JSX.Element
  testID?: string
}

/** Crisp pill group container for top-right header action icons. */
export function HeaderActionPill(props: HeaderActionPillProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  return (
    <View
      testID={props.testID}
      class="flex-row items-center justify-center"
      style={{
        minWidth: 36,
        height: 36,
        borderRadius: 18,
        paddingHorizontal: 3,
        gap: 2,
        backgroundColor: kit.dark() ? p().surface : p().card,
        borderWidth: 1,
        borderColor: p().border,
        boxShadow: kit.dark() ? undefined : `0 1px 3px ${p().shadow}`,
      }}
    >
      {props.children}
    </View>
  )
}

export interface HeaderProps {
  title: string
  subtitle?: string
  subtitleDot?: string
  leading?: JSX.Element
  left?: JSX.Element
  right?: JSX.Element
  onBack?: () => void
  onTitle?: () => void
  compact?: boolean
  borderless?: boolean
  search?: HeaderSearchConfig
  testID?: string
}

/** Top navigation header with root & detail modes, back pill, leading emblem, status subtitle, and inline search mode. */
export function Header(props: HeaderProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const inSheet = InsideSheet()
  const splitRoot = DetailAtRoot()
  const showBack = () => Boolean(props.onBack) && !splitRoot
  const isDetail = () => Boolean(props.onBack || props.compact)
  const searching = () => props.search != null && props.search.value !== null

  const titleContent = () => (
    <View class="flex-row items-center gap-2.5 flex-1" style={{ flexShrink: 1 }}>
      <If when={props.leading}>
        <View style={{ flexShrink: 0 }}>{props.leading}</View>
      </If>
      <View style={{ flexShrink: 1, gap: 1 }}>
        <View class="flex-row items-center gap-1">
          <Txt
            role="header"
            kind={isDetail() ? 'title' : 'headline'}
            numberOfLines={1}
            style={{
              flexShrink: 1,
              fontSize: isDetail() ? 15.5 : 23,
              lineHeight: isDetail() ? 20 : 30,
            }}
          >
            {props.title}
          </Txt>
          <If when={props.onTitle !== undefined}>
            <Glyph name="chevronRight" size={14} color={p().muted} strokeWidth={2} />
          </If>
        </View>
        <If when={Boolean(props.subtitle)}>
          <View class="flex-row items-center gap-1.5">
            <If when={Boolean(props.subtitleDot)}>
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: props.subtitleDot,
                  flexShrink: 0,
                }}
              />
            </If>
            <Txt kind="meta" numberOfLines={1} weight="500" style={{ fontSize: 12, lineHeight: 16, flexShrink: 1 }}>
              {props.subtitle}
            </Txt>
          </View>
        </If>
      </View>
    </View>
  )

  return (
    <View
      testID={props.testID}
      style={{
        paddingTop: inSheet ? 8 : 'env(safe-area-inset-top)',
        backgroundColor: p().bg,
        borderBottomWidth: isDetail() && !props.borderless ? 1 : 0,
        borderColor: p().border,
      }}
    >
      <If
        when={searching()}
        else={
          <View
            class="flex-row items-center"
            style={{
              gap: isDetail() ? 10 : 6,
              paddingLeft: showBack() ? 12 : spacing.pageX,
              paddingRight: isDetail() ? 12 : 14,
              minHeight: isDetail() ? 52 : 56,
              paddingVertical: 6,
            }}
          >
            <If when={showBack()}>
              <Button
                testID="header-back-btn"
                accessibilityLabel={kit.t('返回', 'Back')}
                hitSlop={6}
                onPress={() => {
                  kit.feedback('select')
                  props.onBack?.()
                }}
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 18,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: kit.dark() ? p().surface : p().card,
                  borderWidth: 1,
                  borderColor: p().border,
                  flexShrink: 0,
                }}
                activeStyle={{ backgroundColor: p().hover }}
              >
                <Glyph name="back" size={18} color={p().text} strokeWidth={2} />
              </Button>
            </If>
            {props.left}
            <If when={props.onTitle !== undefined} else={<View style={{ flex: 1 }}>{titleContent()}</View>}>
              <Button
                accessibilityLabel={props.title}
                onPress={() => {
                  kit.feedback('select')
                  props.onTitle?.()
                }}
                style={{ flex: 1, minHeight: 40, justifyContent: 'center' }}
                activeStyle={{ opacity: 0.65 }}
              >
                {titleContent()}
              </Button>
            </If>
            <If when={props.right}>
              <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                {props.right}
              </View>
            </If>
          </View>
        }
      >
        <View
          class="flex-row items-center gap-2"
          style={{
            paddingLeft: 16,
            paddingRight: 12,
            minHeight: isDetail() ? 52 : 56,
            paddingVertical: 6,
          }}
        >
          <View style={{ flex: 1 }}>
            <SearchBar
              value={props.search?.value ?? ''}
              onChange={(v) => props.search?.onChange(v)}
              placeholder={props.search?.placeholder ?? kit.t('搜索', 'Search')}
              autoFocus={props.search?.autoFocus ?? true}
              onSubmit={props.search?.onSubmit}
              noMargin
              testID="header-search-input"
            />
          </View>
          <Button
            testID="header-search-cancel"
            accessibilityLabel={kit.t('取消搜索', 'Cancel search')}
            onPress={() => {
              kit.feedback('select')
              try {
                Keyboard.dismiss()
              } catch {
                // ignore
              }
              props.search?.onChange(null)
            }}
            style={{ minHeight: 38, paddingHorizontal: 8, justifyContent: 'center' }}
            activeStyle={{ opacity: 0.6 }}
          >
            <Txt kind="label" color={p().accent} weight="500">
              {kit.t('取消', 'Cancel')}
            </Txt>
          </Button>
        </View>
      </If>
    </View>
  )
}

// ─── Row ──────────────────────────────────────────────────────────────────────

export interface RowProps {
  title: string
  titleLines?: number
  preview?: string
  previewLines?: number
  subtitle?: string
  context?: string
  leading?: JSX.Element
  leadingWidth?: number
  icon?: GlyphName
  iconColor?: string
  right?: JSX.Element
  secondary?: JSX.Element
  unread?: boolean
  selected?: boolean
  chevron?: boolean
  disabled?: boolean
  inset?: boolean
  hideBorder?: boolean
  onPress?: () => void
  onLongPress?: () => void
  accessibilityLabel?: string
  testID?: string
}

/** Versatile list row with leading emblem/icon, unread bolding, selected tint, aligned hairline divider & chevron. */
export function Row(props: RowProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const inset = () => props.inset !== false
  const padH = () => (inset() ? 20 : 14)
  const outerInset = () => (inset() ? 8 : 4)
  const innerPadH = () => padH() - outerInset()
  const dividerStart = () =>
    props.leading
      ? padH() + (props.leadingWidth ?? 28) + 10
      : props.icon
        ? padH() + 20 + 10
        : padH()
  const metaText = () =>
    props.subtitle && props.context
      ? `${props.subtitle} · ${props.context}`
      : props.subtitle || props.context || ''
  const hasDetail = () => Boolean(metaText() || props.preview)
  const showChevron = () => (props.chevron ?? (!props.right && !props.secondary)) && Boolean(props.onPress)
  const interactive = () => !props.disabled && Boolean(props.onPress || props.onLongPress)

  return (
    <View style={{ position: 'relative' }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          marginVertical: 1,
          marginHorizontal: outerInset(),
          borderRadius: inset() ? radii.row : radii.rowCompact,
          backgroundColor: props.selected ? p().soft : 'transparent',
          borderWidth: props.selected ? 1 : 0,
          borderColor: props.selected ? p().softLine : 'transparent',
          overflow: 'hidden',
        }}
      >
        <View
          testID={props.testID}
          accessible
          role={props.onPress ? 'button' : undefined}
          accessibilityLabel={props.accessibilityLabel ?? props.title}
          accessibilityState={{ disabled: props.disabled, selected: props.selected }}
          onPress={
            interactive() && props.onPress
              ? () => {
                  kit.feedback('select')
                  props.onPress?.()
                }
              : undefined
          }
          onLongPress={
            interactive() && props.onLongPress
              ? () => {
                  kit.feedback('select')
                  props.onLongPress?.()
                }
              : undefined
          }
          style={{
            flex: 1,
            flexDirection: 'row',
            alignItems: hasDetail() ? 'flex-start' : 'center',
            gap: 10,
            minHeight: hasDetail() ? 58 : spacing.touch,
            paddingLeft: innerPadH(),
            paddingRight: props.secondary ? 4 : innerPadH(),
            paddingVertical: hasDetail() ? 11 : 9,
            borderRadius: inset() ? radii.row : radii.rowCompact,
            opacity: props.disabled ? 0.56 : 1,
          }}
          activeStyle={
            interactive()
              ? { backgroundColor: props.selected ? p().softDeep : p().hover }
              : undefined
          }
          hoverStyle={
            interactive()
              ? { backgroundColor: props.selected ? p().softDeep : p().hover }
              : undefined
          }
        >
          <If when={props.leading}>
            <View style={{ marginTop: hasDetail() ? 2 : 0, flexShrink: 0 }}>{props.leading}</View>
          </If>
          <If when={!props.leading && props.icon}>
            <View style={{ marginTop: hasDetail() ? 2 : 0, flexShrink: 0 }}>
              <Glyph
                name={props.icon!}
                size={19}
                color={props.iconColor ?? (props.selected ? p().accent : p().muted)}
                strokeWidth={1.8}
              />
            </View>
          </If>

          <View style={{ flex: 1, gap: 3 }}>
            <View class="flex-row items-center gap-2">
              <If when={props.unread}>
                <View
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 3.5,
                    backgroundColor: p().accent,
                    flexShrink: 0,
                  }}
                />
              </If>
              <Txt
                kind="body"
                numberOfLines={props.titleLines ?? 1}
                color={props.disabled ? p().muted : p().text}
                weight={props.selected || props.unread ? '600' : '500'}
                style={{ flex: 1, fontSize: 15, lineHeight: 22 }}
              >
                {props.title}
              </Txt>
              <If when={props.right}>
                <View style={{ alignItems: 'flex-end', justifyContent: 'center', flexShrink: 0 }}>
                  {props.right}
                </View>
              </If>
            </View>

            <If when={Boolean(props.preview)}>
              <Txt
                kind="body"
                numberOfLines={props.previewLines ?? 2}
                color={p().secondary}
                style={{ fontSize: 13.5, lineHeight: 20 }}
              >
                {props.preview}
              </Txt>
            </If>

            <If when={Boolean(metaText())}>
              <Txt kind="meta" numberOfLines={2} style={{ flexShrink: 1 }}>
                {metaText()}
              </Txt>
            </If>
          </View>

          <If when={showChevron()}>
            <View style={{ marginTop: hasDetail() ? 3 : 0, opacity: 0.52, flexShrink: 0 }}>
              <Glyph name="chevronRight" size={15} color={p().muted} strokeWidth={1.85} />
            </View>
          </If>
        </View>

        <If when={props.secondary}>
          <View style={{ paddingRight: 6, flexShrink: 0 }}>{props.secondary}</View>
        </If>
      </View>

      <If when={!props.hideBorder && !props.selected}>
        <View
          style={{
            position: 'absolute',
            left: dividerStart(),
            right: padH(),
            bottom: 0,
            height: 1,
            backgroundColor: p().border,
            opacity: 0.72,
            pointerEvents: 'none',
          }}
        />
      </If>
    </View>
  )
}

// ─── Segments (Tabs / Pill Switcher) ──────────────────────────────────────────

export interface SegmentItem {
  label: string
  count?: number
  testID?: string
}

export interface SegmentsProps {
  items: readonly (string | SegmentItem)[]
  index: number
  onChange: (index: number) => void
  variant?: 'pill' | 'tabs'
  noMargin?: boolean
  testID?: string
}

/** Segmented pill or underline tab switcher built on `nsh/base` `Tabs` / `Tab`. */
export function Segments(props: SegmentsProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const variant = () => props.variant ?? 'pill'

  const normalize = (entry: string | SegmentItem): SegmentItem =>
    typeof entry === 'string' ? { label: entry } : entry

  const select = (i: number) => {
    if (i === props.index || i < 0 || i >= props.items.length) return
    kit.feedback('select')
    props.onChange(i)
  }

  return (
    <If
      when={variant() === 'pill'}
      else={
        <Tabs
          testID={props.testID}
          orientation="horizontal"
          indicatorStyle={{
            bottom: 0,
            height: 2.5,
            borderRadius: 2,
            backgroundColor: p().prominent,
            marginHorizontal: 10,
          }}
          style={{
            flexDirection: 'row',
            paddingHorizontal: props.noMargin ? 0 : 14,
            marginBottom: 4,
            gap: 8,
            borderBottomWidth: 1,
            borderColor: p().border,
          }}
        >
          <Each of={props.items} key={(item, idx) => `${typeof item === 'string' ? item : item.label}-${idx}`}>
            {(item, i) => {
              const info = () => normalize(item())
              const active = () => props.index === i()
              return (
                <Tab
                  testID={info().testID ?? (props.testID ? `${props.testID}-tab-${i()}` : undefined)}
                  selected={active()}
                  accessibilityLabel={info().label}
                  onPress={() => select(i())}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 5,
                    minHeight: 40,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    borderRadius: 10,
                  }}
                  hoverStyle={{ backgroundColor: p().hover }}
                >
                  <Txt
                    kind="label"
                    color={active() ? p().text : p().muted}
                    weight={active() ? '600' : '500'}
                  >
                    {info().label}
                  </Txt>
                  <If when={info().count !== undefined && info().count! > 0}>
                    <Txt kind="meta" color={active() ? p().accent : p().muted} weight="600">
                      {String(info().count)}
                    </Txt>
                  </If>
                </Tab>
              )
            }}
          </Each>
        </Tabs>
      }
    >
      <Tabs
        testID={props.testID}
        orientation="horizontal"
        indicatorStyle={{
          top: 3,
          bottom: 3,
          borderRadius: 11,
          backgroundColor: kit.dark() ? '#2a2a34' : p().card,
          borderWidth: 1,
          borderColor: kit.dark() ? 'rgba(255, 255, 255, 0.12)' : p().border,
          boxShadow: `0 1px 3px ${p().shadow}`,
        }}
        style={{
          flexDirection: 'row',
          marginHorizontal: props.noMargin ? 0 : spacing.pageX,
          marginVertical: 4,
          padding: 3,
          borderRadius: 14,
          backgroundColor: p().surface,
          borderWidth: 1,
          borderColor: p().border,
        }}
      >
        <Each of={props.items} key={(item, idx) => `${typeof item === 'string' ? item : item.label}-${idx}`}>
          {(item, i) => {
            const info = () => normalize(item())
            const active = () => props.index === i()
            return (
              <Tab
                testID={info().testID ?? (props.testID ? `${props.testID}-tab-${i()}` : undefined)}
                selected={active()}
                accessibilityLabel={info().label}
                onPress={() => select(i())}
                style={{
                  flex: 1,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                  minHeight: 34,
                  paddingHorizontal: 8,
                  paddingVertical: 6,
                  borderRadius: 11,
                }}
                activeStyle={{ opacity: 0.72 }}
              >
                <Txt
                  kind="label"
                  color={active() ? p().text : p().muted}
                  weight={active() ? '600' : '500'}
                  numberOfLines={1}
                  style={{ fontSize: 13.5 }}
                >
                  {info().label}
                </Txt>
                <If when={info().count !== undefined && info().count! > 0}>
                  <Txt kind="meta" color={active() ? p().accent : p().muted} weight="600">
                    {String(info().count)}
                  </Txt>
                </If>
              </Tab>
            )
          }}
        </Each>
      </Tabs>
    </If>
  )
}

// ─── FilterPill ───────────────────────────────────────────────────────────────

export interface FilterPillProps {
  label: string
  icon?: GlyphName
  count?: number
  active?: boolean
  chevron?: boolean
  onPress: () => void
  testID?: string
}

/** Quiet selectable filter chip with optional icon, count badge, and dropdown chevron. */
export function FilterPill(props: FilterPillProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const fg = () => (props.active ? p().accent : p().secondary)

  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.label}
      selected={props.active}
      hitSlop={4}
      onPress={() => {
        kit.feedback('select')
        props.onPress()
      }}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        minHeight: 32,
        paddingHorizontal: 11,
        paddingVertical: 5,
        borderRadius: radii.pill,
        backgroundColor: props.active ? p().soft : p().surface,
        borderWidth: 1,
        borderColor: props.active ? p().softLine : p().border,
        flexShrink: 0,
      }}
      activeStyle={{
        backgroundColor: props.active ? p().softDeep : p().hover,
      }}
      hoverStyle={{
        backgroundColor: props.active ? p().softDeep : p().hover,
      }}
    >
      <If when={props.icon}>
        {(ic) => <Glyph name={ic()} size={13} color={fg()} strokeWidth={1.8} />}
      </If>
      <Txt kind="meta" color={fg()} weight="500" numberOfLines={1}>
        {props.label}
      </Txt>
      <If when={props.count !== undefined && props.count > 0}>
        <View
          style={{
            minWidth: 18,
            height: 18,
            borderRadius: 9,
            paddingHorizontal: 5,
            backgroundColor: props.active ? p().accent : p().hover,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Txt
            kind="meta"
            color={props.active ? p().onAccent : p().secondary}
            weight="600"
            style={{ fontSize: 11, lineHeight: 14 }}
          >
            {String(props.count)}
          </Txt>
        </View>
      </If>
      <If when={props.chevron}>
        <Glyph name="chevronDown" size={12} color={fg()} strokeWidth={1.85} />
      </If>
    </Button>
  )
}

// ─── SearchBar & Field ────────────────────────────────────────────────────────

export interface SearchBarProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  autoFocus?: boolean
  onSubmit?: () => void
  noMargin?: boolean
  testID?: string
}

/** Styled search bar built on `nsh/base` `Input` with focus ring, search icon, and clear button. */
export function SearchBar(props: SearchBarProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const focused = signal(false)
  let inputRef: InputRef | null = null

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        marginHorizontal: props.noMargin ? 0 : spacing.pageX,
        marginBottom: props.noMargin ? 0 : 8,
        paddingLeft: 12,
        paddingRight: 6,
        height: 40,
        borderRadius: radii.field,
        backgroundColor: focused() ? p().card : p().surface,
        borderWidth: 1,
        borderColor: focused() ? p().accent : p().border,
        boxShadow: focused() ? `0 0 0 3px ${p().soft}` : undefined,
      }}
    >
      <Glyph name="search" size={16} color={focused() ? p().accent : p().muted} strokeWidth={1.85} />
      <Input
        ref={(node) => {
          inputRef = node
        }}
        testID={props.testID}
        value={props.value}
        placeholder={props.placeholder ?? kit.t('搜索', 'Search')}
        autoFocus={props.autoFocus}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        accessibilityLabel={props.placeholder ?? kit.t('搜索', 'Search')}
        onChange={(e) => props.onChange(e.value)}
        onFocus={() => focused.set(true)}
        onBlur={() => focused.set(false)}
        onSubmit={() => {
          if (props.onSubmit) {
            props.onSubmit()
          } else {
            try {
              Keyboard.dismiss()
            } catch {
              // ignore
            }
          }
        }}
        style={{
          flex: 1,
          fontSize: 15,
          lineHeight: 20,
          color: p().text,
          placeholderColor: p().muted,
          caretColor: p().accent,
          backgroundColor: 'transparent',
          paddingVertical: 0,
        }}
      />
      <If when={props.value.length > 0}>
        <Button
          testID={props.testID ? `${props.testID}-clear` : 'search-clear-btn'}
          accessibilityLabel={kit.t('清空搜索', 'Clear search')}
          hitSlop={8}
          onPress={() => {
            kit.feedback('select')
            props.onChange('')
            inputRef?.focus()
          }}
          style={{
            width: 20,
            height: 20,
            borderRadius: 10,
            backgroundColor: p().muted,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: 0.78,
          }}
          activeStyle={{ opacity: 1 }}
        >
          <Glyph name="close" size={11} color={p().bg} strokeWidth={2.4} />
        </Button>
      </If>
    </View>
  )
}

export interface FieldProps {
  label?: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  helper?: string
  error?: string
  masked?: boolean
  multiline?: boolean
  readonly?: boolean
  disabled?: boolean
  autoFocus?: boolean
  keyboardType?: KeyboardType
  returnKeyType?: ReturnKeyType
  onSubmit?: () => void
  testID?: string
  style?: StyleProp<ViewStyle>
}

/** Labeled text or password input built on `nsh/base` `Input` with focus halo and helper/error messaging. */
export function Field(props: FieldProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const focused = signal(false)

  const borderColor = () => {
    if (props.error) return p().danger
    if (focused()) return p().accent
    return p().border
  }

  return (
    <View style={[{ gap: 6 }, props.style]}>
      <If when={Boolean(props.label)}>
        <Txt kind="label" color={p().text}>
          {props.label}
        </Txt>
      </If>
      <View
        style={{
          minHeight: props.multiline ? 92 : spacing.touch,
          paddingVertical: 10,
          paddingHorizontal: 14,
          borderRadius: radii.field,
          backgroundColor: focused() ? p().card : p().surface,
          borderWidth: 1,
          borderColor: borderColor(),
          boxShadow: focused()
            ? `0 0 0 3px ${props.error ? p().dangerSoft : p().soft}`
            : undefined,
          opacity: props.disabled ? 0.56 : 1,
          justifyContent: props.multiline ? 'flex-start' : 'center',
        }}
      >
        <Input
          testID={props.testID}
          value={props.value}
          placeholder={props.placeholder}
          masked={props.masked}
          multiline={props.multiline}
          readonly={props.readonly || props.disabled}
          autoFocus={props.autoFocus}
          keyboardType={props.keyboardType}
          returnKeyType={props.returnKeyType}
          accessibilityLabel={props.label ?? props.placeholder}
          onChange={(e) => {
            if (!props.disabled) props.onChange(e.value)
          }}
          onFocus={() => focused.set(true)}
          onBlur={() => focused.set(false)}
          onSubmit={props.onSubmit ? () => props.onSubmit?.() : undefined}
          style={{
            flex: 1,
            fontSize: 15.5,
            lineHeight: 22,
            color: p().text,
            placeholderColor: p().muted,
            caretColor: p().accent,
            backgroundColor: 'transparent',
            paddingVertical: 0,
          }}
        />
      </View>
      <If when={Boolean(props.error)}>
        <Txt kind="meta" color={p().danger}>
          {props.error}
        </Txt>
      </If>
      <If when={!props.error && Boolean(props.helper)}>
        <Txt kind="meta" color={p().muted}>
          {props.helper}
        </Txt>
      </If>
    </View>
  )
}

// ─── Toggle & ToggleRow ───────────────────────────────────────────────────────

export interface ToggleProps {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  accessibilityLabel?: string
  testID?: string
}

/** Styled switch control built on `nsh/base` `Switch`. */
export function Toggle(props: ToggleProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const trackOff = () => (kit.dark() ? '#32323b' : '#dbd9d3')

  return (
    <Switch
      testID={props.testID}
      checked={props.checked}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      onChange={(e) => {
        kit.feedback('select')
        props.onChange(e.checked)
      }}
      trackStyle={{
        width: 46,
        height: 26,
        borderRadius: 13,
        padding: 2,
        backgroundColor: props.checked ? p().accent : trackOff(),
        justifyContent: 'center',
        opacity: props.disabled ? 0.5 : 1,
      }}
      thumbStyle={{
        width: 22,
        height: 22,
        borderRadius: 11,
        backgroundColor: '#ffffff',
        transform: [{ translateX: props.checked ? 20 : 0 }],
        boxShadow: `0 1px 3px ${p().shadowStrong}`,
      }}
    />
  )
}

export interface ToggleRowProps {
  title: string
  subtitle?: string
  leading?: JSX.Element
  icon?: GlyphName
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  inset?: boolean
  hideBorder?: boolean
  testID?: string
}

/** `Row` paired with a Kivio-styled `nsh/base` `Switch`. */
export function ToggleRow(props: ToggleRowProps) {
  return (
    <Row
      title={props.title}
      subtitle={props.subtitle}
      leading={props.leading}
      icon={props.icon}
      disabled={props.disabled}
      inset={props.inset}
      hideBorder={props.hideBorder}
      chevron={false}
      onPress={props.disabled ? undefined : () => props.onChange(!props.checked)}
      right={
        <Toggle
          testID={props.testID}
          checked={props.checked}
          disabled={props.disabled}
          accessibilityLabel={props.title}
          onChange={props.onChange}
        />
      }
    />
  )
}

// ─── Badges & Semantic Status Pills ──────────────────────────────────────────

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'sky' | 'indigo'

export interface BadgeProps {
  label: string
  tone?: BadgeTone
  dot?: boolean
  icon?: GlyphName
  testID?: string
}

function resolveToneColors(tone: BadgeTone, kit: ReturnType<typeof useKivioKit>): { bg: string; fg: string } {
  const p = kit.palette()
  switch (tone) {
    case 'accent':
      return { bg: p.soft, fg: p.accent }
    case 'success':
      return { bg: p.successSoft, fg: p.success }
    case 'warning':
      return { bg: p.warningSoft, fg: p.warning }
    case 'danger':
      return { bg: p.dangerSoft, fg: p.danger }
    case 'sky':
      return { bg: p.skySoft, fg: p.sky }
    case 'indigo':
      return { bg: p.indigoSoft, fg: p.indigo }
    default:
      return { bg: p.surface, fg: p.secondary }
  }
}

/** Compact pill badge with semantic Kivio tint. */
export function Badge(props: BadgeProps) {
  const kit = useKivioKit()
  const colors = () => resolveToneColors(props.tone ?? 'neutral', kit)

  return (
    <View
      testID={props.testID}
      class="flex-row items-center gap-1.5"
      style={{
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: radii.pill,
        backgroundColor: colors().bg,
        flexShrink: 0,
      }}
    >
      <If when={props.dot}>
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: colors().fg,
          }}
        />
      </If>
      <If when={props.icon}>
        {(ic) => <Glyph name={ic()} size={11} color={colors().fg} strokeWidth={2} />}
      </If>
      <Txt kind="meta" color={colors().fg} weight="600" style={{ fontSize: 11.5, lineHeight: 15 }}>
        {props.label}
      </Txt>
    </View>
  )
}

export const StatusPill = Badge

export type ConnectionToneStatus = Host['status'] | 'attention' | 'error'

export interface ConnectionStatusDotProps {
  status: ConnectionToneStatus
  size?: number
  testID?: string
}

/** Semantic status dot: online emerald, connecting sky, offline muted, attention/approval amber, upgrade indigo, error/revoked danger. */
export function ConnectionStatusDot(props: ConnectionStatusDotProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const size = () => props.size ?? 8

  const color = () => {
    switch (props.status) {
      case 'online':
        return p().success
      case 'connecting':
        return p().sky
      case 'approval':
      case 'login':
      case 'attention':
        return p().warning
      case 'upgrade':
        return p().indigo
      case 'revoked':
      case 'mismatch':
      case 'error':
        return p().danger
      default:
        return p().muted
    }
  }

  return (
    <View
      testID={props.testID}
      style={{
        width: size(),
        height: size(),
        borderRadius: size() / 2,
        backgroundColor: props.status === 'offline' ? 'transparent' : color(),
        borderWidth: props.status === 'offline' ? 1.5 : 0,
        borderColor: color(),
        flexShrink: 0,
      }}
    />
  )
}

export interface ConnectionStatusProps {
  status: Host['status']
  compact?: boolean
  testID?: string
}

/** Localized connection status badge covering all 8 host statuses. */
export function ConnectionStatus(props: ConnectionStatusProps) {
  const kit = useKivioKit()

  const meta = (): { label: string; tone: BadgeTone } => {
    switch (props.status) {
      case 'online':
        return { label: kit.t('在线', 'Online'), tone: 'success' }
      case 'connecting':
        return { label: kit.t('连接中', 'Connecting'), tone: 'sky' }
      case 'offline':
        return { label: kit.t('离线', 'Offline'), tone: 'neutral' }
      case 'approval':
        return { label: kit.t('等待批准', 'Needs approval'), tone: 'warning' }
      case 'upgrade':
        return { label: kit.t('需要更新', 'Upgrade needed'), tone: 'indigo' }
      case 'login':
        return { label: kit.t('需要登录', 'Sign in required'), tone: 'warning' }
      case 'revoked':
        return { label: kit.t('已撤销', 'Revoked'), tone: 'danger' }
      case 'mismatch':
        return { label: kit.t('密钥不匹配', 'Key mismatch'), tone: 'danger' }
    }
  }

  return (
    <If
      when={!props.compact}
      else={<ConnectionStatusDot status={props.status} testID={props.testID} />}
    >
      <Badge label={meta().label} tone={meta().tone} dot testID={props.testID} />
    </If>
  )
}

export interface RunStatusBadgeProps {
  status: string
  elapsed?: string
  testID?: string
}

/** Semantic badge for agent runs, tool calls, tasks, and bot items. */
export function RunStatusBadge(props: RunStatusBadgeProps) {
  const kit = useKivioKit()

  const meta = (): { label: string; tone: BadgeTone; dot?: boolean } => {
    const s = props.status.toLowerCase()
    if (s === 'running' || s === 'streaming' || s === 'working' || s === 'in_progress' || s === 'sending') {
      return {
        label: props.elapsed ? `${kit.t('运行中', 'Working')} · ${props.elapsed}` : kit.t('运行中', 'Working'),
        tone: 'sky',
        dot: true,
      }
    }
    if (s === 'completed' || s === 'done' || s === 'success' || s === 'accepted') {
      return { label: kit.t('已完成', 'Done'), tone: 'success' }
    }
    if (s === 'failed' || s === 'error' || s === 'rejected') {
      return { label: kit.t('失败', 'Failed'), tone: 'danger' }
    }
    if (s === 'approval' || s === 'consent' || s === 'needs_you' || s === 'waiting') {
      return { label: kit.t('需要确认', 'Needs you'), tone: 'warning', dot: true }
    }
    if (s === 'question' || s === 'input' || s === 'waitingforinput') {
      return { label: kit.t('待回答', 'Question'), tone: 'indigo', dot: true }
    }
    if (s === 'aborted' || s === 'interrupted' || s === 'canceled' || s === 'cancelled') {
      return { label: kit.t('已中止', 'Stopped'), tone: 'neutral' }
    }
    if (s === 'queued' || s === 'pending' || s === 'planned') {
      return { label: kit.t('排队中', 'Queued'), tone: 'neutral' }
    }
    return { label: props.status, tone: 'neutral' }
  }

  return <Badge label={meta().label} tone={meta().tone} dot={meta().dot} testID={props.testID} />
}

export const RunStatus = RunStatusBadge

// ─── Empty State ──────────────────────────────────────────────────────────────

export interface EmptyStateProps {
  icon?: GlyphName | JSX.Element
  title: string
  body?: string
  primaryLabel?: string
  onPrimary?: () => void
  secondaryLabel?: string
  onSecondary?: () => void
  children?: JSX.Element
  testID?: string
}

/** Centered empty state with warm squircle glyph frame, headline, description, and optional actions. */
export function EmptyState(props: EmptyStateProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()

  const renderIcon = () => {
    if (!props.icon) return null
    if (typeof props.icon === 'string') {
      return <Glyph name={props.icon as GlyphName} size={26} color={p().secondary} strokeWidth={1.75} />
    }
    return props.icon
  }

  return (
    <View
      testID={props.testID}
      style={{
        alignSelf: 'center',
        alignItems: 'center',
        justifyContent: 'center',
        width: '100%',
        maxWidth: 400,
        paddingVertical: 44,
        paddingHorizontal: 24,
        gap: 10,
      }}
    >
      <If when={Boolean(props.icon)}>
        <View
          style={{
            width: 58,
            height: 58,
            borderRadius: 20,
            backgroundColor: p().surface,
            borderWidth: 1,
            borderColor: p().border,
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 4,
          }}
        >
          {renderIcon()}
        </View>
      </If>
      <Txt kind="title" align="center" style={{ fontSize: 17, lineHeight: 24 }}>
        {props.title}
      </Txt>
      <If when={Boolean(props.body)}>
        <Txt kind="body" color={p().muted} align="center" style={{ fontSize: 14.5, lineHeight: 21, marginBottom: 4 }}>
          {props.body}
        </Txt>
      </If>
      <If when={Boolean(props.primaryLabel && props.onPrimary)}>
        <View class="flex-row items-center justify-center gap-2.5" style={{ marginTop: 4 }}>
          <KivioButton label={props.primaryLabel!} onPress={props.onPrimary!} variant="primary" />
          <If when={Boolean(props.secondaryLabel && props.onSecondary)}>
            <KivioButton label={props.secondaryLabel!} onPress={props.onSecondary!} variant="secondary" />
          </If>
        </View>
      </If>
      {props.children}
    </View>
  )
}

export const Empty = EmptyState

// ─── Loading, Spinner, TopSyncBar, ThinkingOrb & Skeletons ────────────────────

export interface SpinnerProps {
  size?: number
  color?: string
  testID?: string
}

/** Crisp Canvas arc spinner that animates smoothly (or stays calmly static under reduced motion). */
export function Spinner(props: SpinnerProps) {
  const kit = useKivioKit()
  const size = () => props.size ?? 18
  const color = () => props.color ?? kit.palette().accent
  const angle = signal(0)

  effect(() => {
    if (kit.reducedMotion()) return
    const timer = setInterval(() => {
      angle.update((a) => (a + 0.36) % (Math.PI * 2))
    }, 45)
    cleanup(() => clearInterval(timer))
  })

  return (
    <Canvas
      testID={props.testID}
      style={{ width: size(), height: size(), flexShrink: 0 }}
      draw={(cx, dim) => {
        const start = angle()
        const c = color()
        const r = Math.min(dim.width, dim.height) / 2 - 2
        const midX = dim.width / 2
        const midY = dim.height / 2
        cx.save()
        cx.clearRect(0, 0, dim.width, dim.height)
        cx.lineWidth = Math.max(1.75, dim.width * 0.11)
        cx.lineCap = 'round'
        cx.strokeStyle = c
        cx.globalAlpha = 0.2
        cx.beginPath()
        cx.arc(midX, midY, Math.max(2, r), 0, Math.PI * 2)
        cx.stroke()
        cx.globalAlpha = 1
        cx.beginPath()
        cx.arc(midX, midY, Math.max(2, r), start, start + Math.PI * 1.35)
        cx.stroke()
        cx.restore()
      }}
    />
  )
}

export interface LoadingViewProps {
  label?: string
  testID?: string
}

export function LoadingView(props: LoadingViewProps) {
  const kit = useKivioKit()
  return (
    <View
      testID={props.testID}
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 32,
        gap: 10,
      }}
    >
      <Spinner size={24} />
      <If when={Boolean(props.label)}>
        <Txt kind="meta" color={kit.palette().muted}>
          {props.label}
        </Txt>
      </If>
    </View>
  )
}

export interface TopSyncBarProps {
  active: boolean
  testID?: string
}

/** Hairline indeterminate sync progress bar seated quietly beneath a header. */
export function TopSyncBar(props: TopSyncBarProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const pulse = createAnimatedValue(0.35)

  effect(() => {
    if (!props.active || kit.reducedMotion()) return
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 750, easing: Easing.inOut(Easing.quad) }),
        Animated.timing(pulse, { toValue: 0.35, duration: 750, easing: Easing.inOut(Easing.quad) }),
      ]),
    )
    anim.start()
    cleanup(() => anim.stop())
  })

  return (
    <If when={props.active}>
      <View
        testID={props.testID}
        style={{
          height: 2,
          width: '100%',
          backgroundColor: p().soft,
          overflow: 'hidden',
        }}
      >
        <View
          style={{
            height: 2,
            width: '100%',
            backgroundColor: p().accent,
            opacity: kit.reducedMotion() ? 0.85 : pulse,
          }}
        />
      </View>
    </If>
  )
}

export interface ThinkingOrbProps {
  size?: number
  color?: string
  active?: boolean
  testID?: string
}

/** Breathing luminous orb indicator for active agent reasoning/thinking. */
export function ThinkingOrb(props: ThinkingOrbProps) {
  const kit = useKivioKit()
  const size = () => props.size ?? 10
  const color = () => props.color ?? kit.palette().accent
  const active = () => props.active !== false
  const pulse = createAnimatedValue(0.6)

  effect(() => {
    if (!active() || kit.reducedMotion()) return
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 850, easing: Easing.inOut(Easing.sin) }),
        Animated.timing(pulse, { toValue: 0.45, duration: 850, easing: Easing.inOut(Easing.sin) }),
      ]),
    )
    anim.start()
    cleanup(() => anim.stop())
  })

  return (
    <View
      testID={props.testID}
      style={{
        width: size(),
        height: size(),
        borderRadius: size() / 2,
        backgroundColor: color(),
        opacity: active() && !kit.reducedMotion() ? pulse : 0.8,
        flexShrink: 0,
      }}
    />
  )
}

export interface ShimmerLabelProps {
  text: string
  active?: boolean
  color?: string
  testID?: string
}

/** Quiet pulsing label used alongside `ThinkingOrb` for live streaming states ("Thinking…"). */
export function ShimmerLabel(props: ShimmerLabelProps) {
  const kit = useKivioKit()
  const active = () => props.active !== false
  const opacity = createAnimatedValue(0.6)

  effect(() => {
    if (!active() || kit.reducedMotion()) return
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.sin) }),
        Animated.timing(opacity, { toValue: 0.52, duration: 900, easing: Easing.inOut(Easing.sin) }),
      ]),
    )
    anim.start()
    cleanup(() => anim.stop())
  })

  return (
    <Text
      testID={props.testID}
      style={{
        fontSize: 13.5,
        lineHeight: 19,
        fontWeight: '500',
        color: props.color ?? kit.palette().secondary,
        opacity: active() && !kit.reducedMotion() ? opacity : 1,
      }}
    >
      {props.text}
    </Text>
  )
}

function SkeletonBar(props: { width: number | `${number}%`; height?: number; radius?: number }) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  return (
    <View
      style={{
        width: props.width,
        height: props.height ?? 12,
        borderRadius: props.radius ?? 6,
        backgroundColor: p().hover,
        opacity: 0.72,
      }}
    />
  )
}

export interface SkeletonListProps {
  rows?: number
  testID?: string
}

/** Clean list placeholder skeleton matching Kivio Row geometry. */
export function SkeletonList(props: SkeletonListProps) {
  const count = () => Math.max(1, props.rows ?? 5)
  const items = () => Array.from({ length: count() }, (_, i) => i)

  return (
    <View testID={props.testID} style={{ paddingHorizontal: spacing.pageX, paddingVertical: 8, gap: 14 }}>
      <Each of={items()} key={(i) => i}>
        {(idx) => (
          <View class="flex-row items-center gap-3" style={{ minHeight: 48 }}>
            <SkeletonBar width={34} height={34} radius={11} />
            <View style={{ flex: 1, gap: 7 }}>
              <SkeletonBar width={idx() % 2 === 0 ? '64%' : '52%'} height={13} />
              <SkeletonBar width={idx() % 2 === 0 ? '88%' : '76%'} height={10} />
            </View>
          </View>
        )}
      </Each>
    </View>
  )
}

export interface SkeletonChatProps {
  testID?: string
}

/** Realistic chat conversation skeleton with alternating user bubble and assistant prose blocks. */
export function SkeletonChat(props: SkeletonChatProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  return (
    <View testID={props.testID} style={{ paddingHorizontal: spacing.pageX, paddingVertical: 16, gap: 18 }}>
      <View style={{ alignItems: 'flex-end' }}>
        <View
          style={{
            width: '66%',
            padding: 14,
            borderRadius: 18,
            backgroundColor: p().bubble,
            gap: 8,
          }}
        >
          <SkeletonBar width="92%" height={12} />
          <SkeletonBar width="60%" height={12} />
        </View>
      </View>

      <View style={{ gap: 9, paddingRight: 28 }}>
        <SkeletonBar width="86%" height={12} />
        <SkeletonBar width="96%" height={12} />
        <SkeletonBar width="74%" height={12} />
      </View>

      <View style={{ alignItems: 'flex-end' }}>
        <View
          style={{
            width: '48%',
            padding: 14,
            borderRadius: 18,
            backgroundColor: p().bubble,
            gap: 8,
          }}
        >
          <SkeletonBar width="84%" height={12} />
        </View>
      </View>

      <View style={{ gap: 9, paddingRight: 24 }}>
        <SkeletonBar width="90%" height={12} />
        <SkeletonBar width="82%" height={12} />
      </View>
    </View>
  )
}

export const ChatSkeleton = SkeletonChat

export interface SkeletonCodeProps {
  lines?: number
  testID?: string
}

/** Monospace code / diff viewer loading placeholder. */
export function SkeletonCode(props: SkeletonCodeProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const widths: readonly `${number}%`[] = ['42%', '78%', '64%', '88%', '55%', '72%', '48%', '82%']
  const count = () => Math.max(3, props.lines ?? 8)
  const items = () => Array.from({ length: count() }, (_, i) => i)

  return (
    <View
      testID={props.testID}
      style={{
        marginHorizontal: spacing.pageX,
        marginVertical: 10,
        padding: 14,
        borderRadius: 14,
        backgroundColor: p().surface,
        borderWidth: 1,
        borderColor: p().border,
        gap: 9,
      }}
    >
      <Each of={items()} key={(i) => i}>
        {(idx) => (
          <View class="flex-row items-center gap-3">
            <SkeletonBar width={22} height={10} radius={4} />
            <SkeletonBar width={widths[idx() % widths.length]!} height={11} radius={4} />
          </View>
        )}
      </Each>
    </View>
  )
}
