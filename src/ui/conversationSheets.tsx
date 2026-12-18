import { useMemo, useState } from 'react'
import { Alert, TextInput, View } from 'react-native'
import {
  Archive,
  ChevronDown,
  ChevronUp,
  Copy,
  GitFork,
  Globe,
  MessageSquareQuote,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  ScanText,
  Terminal,
  Trash2,
  X,
  Zap,
} from 'lucide-react-native'
import { mobile, type Host, type Message, type Thread } from '../core'
import { canUseDock, workspaceAccess } from '../development/diff'
import { stage } from '../stage'
import {
  extractQuotablePassages,
  moveQueuedFollowUp,
  removeQueuedFollowUp,
  type QueuedFollowUp,
} from './followUpQueue'
import { Loading, problem, useAction, useLoad } from './flow'
import { Button, Field, IconButton, Row, Sheet, SurfaceCard, Toggle, Txt, styles, useKit } from './kit'

export function FollowUpQueueSheet({
  queueKey,
  items,
  running,
  waitingOnPrompt,
  canInterrupt,
  interrupting,
  onInterrupt,
  onEdit,
  onClose,
}: {
  queueKey: string
  items: readonly QueuedFollowUp[]
  running: boolean
  waitingOnPrompt: boolean
  canInterrupt: boolean
  interrupting: boolean
  onInterrupt: () => void
  onEdit: (id: string) => void
  onClose: () => void
}) {
  const { c, t, feedback } = useKit()
  return (
    <Sheet title={t('待发队列', 'Queued messages')} close={onClose}>
      <View style={[styles.pad, { gap: 10 }]}>
        <Txt kind="meta" style={{ color: c.muted }}>
          {waitingOnPrompt
            ? t('当前有待处理的确认或提问，完成后将按顺序自动发送。', 'Waiting on the prompt above; messages will send in order once resolved.')
            : running
              ? t('当前回复完成后将按顺序自动发出，也可以立即打断并发送。', 'Messages send automatically in order after this turn, or interrupt to send now.')
              : t('正在准备发送队列中的消息…', 'Preparing to dispatch queued messages…')}
        </Txt>
        {canInterrupt && !interrupting && items.length > 0 && (
          <Button
            variant="primary"
            icon={Zap}
            label={t('立即停止当前回复并发送首条', 'Stop active turn & send first now')}
            onPress={onInterrupt}
          />
        )}
        {items.map((entry, index) => {
          const preview =
            entry.text.trim() ||
            (entry.uploads.length ? t(`${entry.uploads.length} 个附件`, `${entry.uploads.length} attachments`) : '')
          return (
            <SurfaceCard key={entry.id} style={{ padding: 12, gap: 10 }}>
              <View style={[styles.row, { justifyContent: 'space-between' }]}>
                <Txt kind="meta" style={{ fontWeight: '600', color: c.accent }}>
                  {t(`第 ${index + 1} 条`, `Queued #${index + 1}`)}
                </Txt>
                <View style={[styles.row, { gap: 2 }]}>
                  {items.length > 1 && index > 0 && (
                    <IconButton
                      icon={ChevronUp}
                      size={15}
                      compact
                      color={c.muted}
                      label={t('上移', 'Move up')}
                      onPress={() => {
                        feedback('select')
                        moveQueuedFollowUp(queueKey, entry.id, 'up')
                      }}
                    />
                  )}
                  {items.length > 1 && index < items.length - 1 && (
                    <IconButton
                      icon={ChevronDown}
                      size={15}
                      compact
                      color={c.muted}
                      label={t('下移', 'Move down')}
                      onPress={() => {
                        feedback('select')
                        moveQueuedFollowUp(queueKey, entry.id, 'down')
                      }}
                    />
                  )}
                  <IconButton
                    icon={Pencil}
                    size={14}
                    compact
                    color={c.secondary}
                    label={t('撤回并编辑', 'Edit in composer')}
                    onPress={() => onEdit(entry.id)}
                  />
                  <IconButton
                    icon={X}
                    size={15}
                    compact
                    color={c.danger}
                    label={t('移除', 'Remove')}
                    onPress={() => {
                      feedback('select')
                      removeQueuedFollowUp(queueKey, entry.id)
                    }}
                  />
                </View>
              </View>
              <Txt numberOfLines={4} style={{ fontSize: 14.5, lineHeight: 20 }}>
                {preview}
              </Txt>
            </SurfaceCard>
          )
        })}
      </View>
    </Sheet>
  )
}

export function MessageActionsSheet({
  message,
  archived,
  canFork,
  onCopy,
  onSelectText,
  onQuote,
  onReuseInComposer,
  onForkFromHere,
  onClose,
}: {
  message: Message
  archived: boolean
  canFork?: boolean
  onCopy: (text: string) => void
  onSelectText: () => void
  onQuote: () => void
  onReuseInComposer?: () => void
  onForkFromHere?: () => void
  onClose: () => void
}) {
  const { t } = useKit()
  const hasText = Boolean(message.content.trim())
  return (
    <Sheet
      title={message.role === 'user' ? t('你的消息', 'Your message') : t('回复操作', 'Reply actions')}
      close={onClose}
    >
      {hasText && (
        <Row
          icon={Copy}
          title={t('复制全文', 'Copy full message')}
          onPress={() => onCopy(message.content)}
        />
      )}
      {hasText && (
        <Row
          icon={ScanText}
          title={t('自由选词与分段复制', 'Select text or pick passage')}
          subtitle={t('支持跨段落原生拖选文字，或按段落/代码块一键引用', 'Drag handles to select any phrase, or tap a passage')}
          onPress={onSelectText}
        />
      )}
      {hasText && !archived && (
        <Row
          icon={MessageSquareQuote}
          title={t('引用追问', 'Quote into composer')}
          onPress={onQuote}
        />
      )}
      {onReuseInComposer && (
        <Row
          icon={RotateCcw}
          title={t('重新填入输入框', 'Put back into composer')}
          onPress={onReuseInComposer}
        />
      )}
      {canFork && onForkFromHere && (
        <Row
          icon={GitFork}
          title={t('从此处分叉新对话', 'Fork conversation from here')}
          subtitle={t('复制截至本条消息的上下文，开启独立实验分支', 'Copy history up to this message into a new branch')}
          onPress={onForkFromHere}
        />
      )}
    </Sheet>
  )
}

export function MessageSelectQuoteSheet({
  message,
  archived,
  onCopy,
  onQuote,
  onClose,
}: {
  message: Message
  archived: boolean
  onCopy: (text: string) => void
  onQuote: (passage: string) => void
  onClose: () => void
}) {
  const { c, dark, t } = useKit()
  const [range, setRange] = useState<{ start: number; end: number }>({ start: 0, end: 0 })
  const passages = useMemo(() => extractQuotablePassages(message.content), [message.content])
  const selectedSlice =
    range.end > range.start ? message.content.slice(range.start, range.end).trim() : ''
  const activeText = selectedSlice || message.content

  return (
    <Sheet title={t('自由选词与引用', 'Select & quote')} tall close={onClose}>
      <View style={[styles.pad, { gap: 12 }]}>
        <View style={[styles.row, { justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }]}>
          <Txt kind="meta" style={{ color: selectedSlice ? c.accent : c.muted, fontWeight: selectedSlice ? '600' : '400' }}>
            {selectedSlice
              ? t(`已选中 ${selectedSlice.length} 字`, `${selectedSlice.length} chars selected`)
              : t('长按下方文本可自由拖选词句', 'Long-press below to drag-select any text')}
          </Txt>
          <View style={[styles.row, { gap: 8 }]}>
            <Button
              variant="secondary"
              icon={Copy}
              label={selectedSlice ? t('复制所选', 'Copy selected') : t('复制全文', 'Copy all')}
              onPress={() => onCopy(activeText)}
            />
            {!archived && (
              <Button
                variant="primary"
                icon={MessageSquareQuote}
                label={selectedSlice ? t('引用所选', 'Quote selected') : t('引用全文', 'Quote all')}
                onPress={() => onQuote(activeText)}
              />
            )}
          </View>
        </View>

        <SurfaceCard style={{ padding: 12 }}>
          <TextInput
            editable={false}
            multiline
            scrollEnabled={false}
            selectTextOnFocus={false}
            contextMenuHidden={false}
            cursorColor={c.accent}
            selectionColor={c.accent}
            keyboardAppearance={dark ? 'dark' : 'light'}
            value={message.content}
            onSelectionChange={({ nativeEvent: { selection } }) => {
              const start = Math.min(selection.start, selection.end)
              const end = Math.max(selection.start, selection.end)
              setRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }))
            }}
            style={[
              styles.body,
              {
                color: c.text,
                fontSize: 15,
                lineHeight: 22,
                padding: 0,
              },
            ]}
          />
        </SurfaceCard>

        {passages.length > 1 && (
          <View style={{ gap: 8, paddingTop: 4 }}>
            <Txt kind="meta" style={{ fontWeight: '600', color: c.muted }}>
              {t('按段落或代码块快捷操作', 'Quick passages & code blocks')}
            </Txt>
            {passages.map((p, idx) => (
              <SurfaceCard key={p.id} style={{ padding: 11, gap: 8 }}>
                <View style={[styles.row, { justifyContent: 'space-between' }]}>
                  <Txt kind="meta" style={{ fontSize: 11.5, color: c.muted, fontWeight: '600' }}>
                    {p.kind === 'code'
                      ? (p.label ? `${t('代码', 'Code')} · ${p.label}` : t('代码块', 'Code block'))
                      : t(`段落 ${idx + 1}`, `Passage ${idx + 1}`)}
                  </Txt>
                  <View style={[styles.row, { gap: 4 }]}>
                    <Button
                      variant="plain"
                      label={t('复制', 'Copy')}
                      onPress={() => onCopy(p.text)}
                    />
                    {!archived && (
                      <Button
                        variant="secondary"
                        label={t('引用', 'Quote')}
                        onPress={() => onQuote(p.text)}
                      />
                    )}
                  </View>
                </View>
                <Txt
                  kind={p.kind === 'code' ? 'mono' : 'body'}
                  numberOfLines={4}
                  style={{ fontSize: p.kind === 'code' ? 12.5 : 14, lineHeight: p.kind === 'code' ? 18 : 20, color: c.secondary }}
                >
                  {p.text}
                </Txt>
              </SurfaceCard>
            ))}
          </View>
        )}
      </View>
    </Sheet>
  )
}

export function RenameConversationSheet({
  initialTitle,
  busy,
  onSubmit,
  onClose,
}: {
  initialTitle: string
  busy?: boolean
  onSubmit: (nextTitle: string) => void
  onClose: () => void
}) {
  const { t } = useKit()
  const [title, setTitle] = useState(initialTitle)
  const clean = title.trim()
  return (
    <Sheet title={t('重命名对话', 'Rename conversation')} close={onClose}>
      <View style={[styles.pad, { gap: 12 }]}>
        <Field
          label={t('对话标题', 'Conversation title')}
          value={title}
          onChangeText={setTitle}
          placeholder={t('输入新标题', 'Enter a new title')}
          autoFocus
        />
        <Button
          variant="primary"
          busy={busy}
          disabled={!clean || clean === initialTitle.trim() || busy}
          label={t('保存标题', 'Save title')}
          onPress={() => {
            if (clean) onSubmit(clean)
          }}
        />
      </View>
    </Sheet>
  )
}

export function ForkConversationSheet({
  canWorktree,
  busy,
  onConfirm,
  onClose,
}: {
  canWorktree: boolean
  busy?: boolean
  onConfirm: (opts: { createWorktree: boolean }) => void
  onClose: () => void
}) {
  const { c, t } = useKit()
  const [createWorktree, setCreateWorktree] = useState(false)
  return (
    <Sheet title={t('分叉新对话', 'Fork conversation')} close={onClose}>
      <View style={[styles.pad, { gap: 14 }]}>
        <Txt kind="meta" style={{ color: c.secondary, lineHeight: 19 }}>
          {t(
            '复制当前节点及之前的消息历史到一条新对话，原对话保持只读不受影响。',
            'Copy history up to this point into a new conversation. The original thread stays untouched.',
          )}
        </Txt>
        {canWorktree && (
          <SurfaceCard style={{ paddingVertical: 4 }}>
            <Row
              inset={false}
              hideBorder
              title={t('创建独立 Git Worktree', 'Create isolated Git worktree')}
              subtitle={t(
                '为分叉后的新对话分配独立分支与工作目录，避免与原对话改动冲突',
                'Allocate a dedicated Git branch and working directory for parallel edits',
              )}
              right={<Toggle value={createWorktree} onValueChange={setCreateWorktree} />}
              onPress={() => setCreateWorktree((v) => !v)}
            />
          </SurfaceCard>
        )}
        <Button
          variant="primary"
          icon={GitFork}
          busy={busy}
          disabled={busy}
          label={createWorktree ? t('创建 Worktree 并分叉', 'Fork with worktree') : t('立即分叉', 'Fork now')}
          onPress={() => onConfirm({ createWorktree })}
        />
      </View>
    </Sheet>
  )
}

export function ThreadQuickActionsSheet({
  host,
  thread,
  onClose,
}: {
  host: Host
  thread: Thread
  onClose: () => void
}) {
  const { t, notice, feedback } = useKit()
  const [renaming, setRenaming] = useState(false)
  const { busy, run } = useAction()
  const writable = host.status === 'online' && host.writable

  if (renaming) {
    return (
      <RenameConversationSheet
        initialTitle={thread.title}
        busy={busy}
        onClose={onClose}
        onSubmit={(nextTitle) =>
          void run(async () => {
            await mobile.updateConversation?.(host.key, thread.id, { title: nextTitle })
            feedback('confirm')
            notice(t('已重命名对话', 'Conversation renamed'))
            onClose()
          }).catch((e) => notice(problem(e, t)))
        }
      />
    )
  }

  return (
    <Sheet title={thread.title || t('对话操作', 'Conversation actions')} close={onClose}>
      <Row
        icon={Pencil}
        title={t('重命名', 'Rename')}
        disabled={!writable || busy}
        onPress={() => setRenaming(true)}
      />
      <Row
        icon={thread.pinned ? PinOff : Pin}
        title={thread.pinned ? t('取消置顶', 'Unpin') : t('置顶对话', 'Pin conversation')}
        disabled={!writable || busy}
        onPress={() =>
          void run(async () => {
            await mobile.updateConversation?.(host.key, thread.id, { pinned: !thread.pinned })
            feedback('confirm')
            notice(thread.pinned ? t('已取消置顶', 'Unpinned') : t('已置顶对话', 'Pinned'))
            onClose()
          }).catch((e) => notice(problem(e, t)))
        }
      />
      {!thread.botId && (
        <Row
          icon={Archive}
          title={t('归档对话', 'Archive conversation')}
          subtitle={t('从活跃列表隐藏，可在电脑端恢复', 'Hide from active list; restore anytime on desktop')}
          disabled={!writable || busy}
          onPress={() =>
            void run(async () => {
              await mobile.updateConversation?.(host.key, thread.id, { archived: true })
              feedback('confirm')
              notice(t('已归档对话', 'Conversation archived'))
              onClose()
            }).catch((e) => notice(problem(e, t)))
          }
        />
      )}
      {!thread.botId && (
        <Row
          icon={Trash2}
          title={t('删除对话', 'Delete conversation')}
          disabled={!writable || busy}
          onPress={() => {
            Alert.alert(
              t('删除对话？', 'Delete conversation?'),
              t('将从电脑端永久删除该对话及消息记录，不可撤销。', 'Permanently delete this conversation from your computer. This cannot be undone.'),
              [
                { text: t('取消', 'Cancel'), style: 'cancel' },
                {
                  text: t('删除', 'Delete'),
                  style: 'destructive',
                  onPress: () =>
                    void run(async () => {
                      await mobile.deleteConversation?.(host.key, thread.id)
                      feedback('confirm')
                      notice(t('已删除对话', 'Conversation deleted'))
                      onClose()
                    }).catch((e) => notice(problem(e, t))),
                },
              ],
            )
          }}
        />
      )}
    </Sheet>
  )
}

export function WorkspaceTools({
  host,
  id,
  open,
}: {
  host: Host
  id: string
  open: (mode: 'terminal' | 'preview') => void
}) {
  const { t } = useKit()
  const permitted = host.status === 'online' && host.full && host.writable
  const state = useLoad(
    () => workspaceAccess(mobile.development, host.key, id),
    [host.key, id, host.chats[id]?.cwd, permitted],
    permitted,
  )
  if (permitted && (state.busy || state.failure)) return <Loading state={state} />
  const terminal = canUseDock('terminal', state.data?.cap ?? {}, stage, permitted)
  const preview = canUseDock('preview', state.data?.cap ?? {}, stage, permitted)
  if (!terminal && !preview)
    return (
      <Txt kind="meta" style={{ paddingHorizontal: 20, paddingVertical: 8 }}>
        {host.status === 'online'
          ? t('电脑未授权交互终端或开发预览。', 'This computer has not granted terminal or preview access.')
          : t('重新连接后可检查更多开发工具。', 'Reconnect to check for more development tools.')}
      </Txt>
    )
  return (
    <>
      {terminal && <Row icon={Terminal} title={t('交互终端', 'Terminal')} onPress={() => open('terminal')} />}
      {preview && (
        <Row icon={Globe} title={t('开发预览', 'Project preview')} onPress={() => open('preview')} />
      )}
    </>
  )
}
