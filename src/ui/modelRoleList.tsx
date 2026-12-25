import { useState } from 'react'
import { Text, View } from 'react-native'
import { Bot, CircleOff, Cloud, Cpu, Layers, MessageSquare, Plus, Sparkles } from 'lucide-react-native'
import { Group, Item, useColors } from './phoneKit'
import { Field, Sheet, useKit, useModalRoom } from './kit'
import { roleSplit } from './adaptive'
import { ClearBriefs } from './projectSuggestions'
import {
  assignmentValue,
  automaticLightLabel,
  isLuna,
  lightPlanningNote,
  groupName,
  planningLabels,
  roleGroups,
  type ModelChoices,
  type ModelRole,
  type ModelSource,
} from './modelRoles'

type RegistryProps = {
  choices: ModelChoices
  sources: ModelSource[]
  manage: () => void
  open: (role: ModelRole) => void
}

export function ModelSettings({ choices, sources, manage, open }: RegistryProps) {
  const { t } = useKit()
  const count = sources.reduce((n, g) => n + g.models.length, 0)
  const items = [
    ['chat', MessageSquare, t('对话模型', 'Chat model')],
    ['decision', Bot, t('独立决策模型', 'Separate planner')],
    ['light', Sparkles, t('轻量模型', 'Lightweight model')],
  ] as const
  return (
    <Group title={t('模型', 'Models')}>
      <Item
        title={t('模型管理', 'Model manager')}
        icon={Layers}
        value={
          sources.length
            ? t(
                `${sources.length} 个分组 · ${count} 个模型`,
                `${sources.length} ${sources.length === 1 ? 'group' : 'groups'} · ${count} ${count === 1 ? 'model' : 'models'}`,
              )
            : t('新建分组', 'New group')
        }
        onPress={manage}
      />
      {items.map(([role, icon, title]) => {
        if (role === 'decision') {
          return (
            <Item key={role} title={title} icon={icon} sub={planningLabels(choices, t).summary}
              onPress={() => open(role)} />
          )
        }
        const { mode, item } = assignmentValue(choices, role)
        const label =
          mode === 'auto'
            ? t('自动', 'Auto')
            : mode === 'tools'
              ? t('本机工具', 'On-device tools')
              : mode === 'off'
                ? t('关闭', 'Off')
                : mode === 'missing'
                  ? role === 'chat'
                    ? t('选择模型', 'Choose model')
                    : t('请重新选择', 'Select again')
                  : item?.model
        const duplicate = item && choices.profiles.some((p) => p.id !== item.id && p.model === item.model)
        return (
          <Item
            key={role}
            title={title}
            icon={icon}
            middle
            value={label}
            sub={mode === 'auto' && !choices.legacyApple ? automaticLightLabel(choices, t)
              : mode === 'fixed' && duplicate && item ? groupName(item) : undefined}
            onPress={() => open(role)}
          />
        )
      })}
    </Group>
  )
}

export function RolePicker({
  role,
  choices,
  select,
  manage,
  close,
}: {
  close: () => void
  role: ModelRole
  choices: ModelChoices
  select: (id: string) => void
  manage: () => void
}) {
  const { t } = useKit()
  const c = useColors()
  const [query, search] = useState('')
  const [limit, more] = useState(60)
  const id = choices.assignments[role]
  const groups = roleGroups(choices, role, query)
  const hasSearch = choices.profiles.length > 7
  const chat = assignmentValue(choices, 'chat').item
  const planning = role === 'decision' ? planningLabels(choices, t) : undefined
  const androidLight = role === 'light' && choices.android
  const lightNote = role === 'light' ? lightPlanningNote(choices, t) : undefined
  const locked = choices.android && choices.taskRunning && role !== 'chat'
  const defaultHint = lightNote ? automaticLightLabel(choices, t) : planning?.whenOff ?? (chat && chat.endpoint !== 'device'
    ? t(`使用 ${chat.model}，优先低思考`, `Prefer low effort on ${chat.model}`)
    : t('离线时只显示本机记录', 'Show saved activity while offline'))
  const { paneWidth, paneHeight, fontScale } = useModalRoom()
  const columns = roleSplit(paneWidth, paneHeight, fontScale)
  const title =
    role === 'chat'
      ? t('对话模型', 'Chat model')
      : role === 'decision'
        ? t('独立决策模型', 'Separate planner')
        : t('轻量模型', 'Lightweight model')
  const tools = (
    <>
      {hasSearch && (
        <View style={{ marginBottom: 10 }}>
          <Field
            disableFullscreenUI
            placeholder={t('搜索分组或模型', 'Find a group or model')}
            value={query}
            onChangeText={(s) => {
              search(s)
              more(60)
            }}
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>
      )}
      {locked && (
        <Text style={{ color: c.sub, fontSize: 13, lineHeight: 20, paddingHorizontal: 8, paddingBottom: 10 }}>
          {t('任务进行中。请等任务结束后再切换规划相关的模型。', 'A task is running. Wait for it to finish before changing planning models.')}
        </Text>
      )}
      {role !== 'chat' && !query.trim() && (
        <Group>
          <Item
            icon={planning ? CircleOff : Sparkles}
            title={planning ? t('关闭独立决策', 'No separate planner') : t('自动', 'Automatic')}
            sub={defaultHint}
            selected={!id}
            disabled={locked}
            onPress={() => select('')}
          />
          {role === 'light' && (
            <Item
              icon={CircleOff}
              title={t('关闭', 'Off')}
              selected={id === 'off'}
              disabled={locked}
              onPress={() => select('off')}
            />
          )}
        </Group>
      )}
      {lightNote && (
        <Text style={{ color: c.sub, fontSize: 13, lineHeight: 20, paddingHorizontal: 8, paddingBottom: 12 }}>
          {lightNote}
        </Text>
      )}
      {planning && !query.trim() && (
        <View style={{ gap: 4, paddingHorizontal: 8, paddingBottom: 12 }}>
          <Text style={{ color: c.sub, fontSize: 13, lineHeight: 20 }}>{planning.detail}</Text>
          {choices.appleIntelligence !== undefined && chat && chat.endpoint !== 'device' && (
            <Text style={{ color: c.sub, fontSize: 13, lineHeight: 20 }}>
              {t('附件、改写和手动指定的技能由对话模型处理。',
                'Chat handles attachments, rewrites and skills you select manually.')}
            </Text>
          )}
        </View>
      )}
    </>
  )
  const manager = (
    <Group>
      <Item icon={Plus} title={t('前往模型管理', 'Manage models')} onPress={manage}
        sub={androidLight ? t('添加服务和模型后，回到这里单独选择轻量模型。', 'Add models there, then choose a lightweight model here.') : undefined}/>
    </Group>
  )
  const moreOptions = (
    <>
      {(!androidLight || columns) && manager}
      {role === 'light' && (
        <Text style={{ color: c.sub, fontSize: 13, lineHeight: 20, paddingHorizontal: 10, paddingBottom: 9 }}>
          {choices.android ? t(
            '用于项目建议、记忆整理和技能审阅。自动学习只提交标准步骤名称和成功次数。关闭后仍可在本机记录步骤、手动管理记忆。',
            'Used for project suggestions, memory management and skill review. Automatic learning sends only standard step names and success counts. When off, steps and manual edits stay local.',
          ) : t(
            '用于项目建议和开场建议。开场建议只提交语言和任务类别。技能审阅由对话模型处理。',
            'Used for project suggestions and prompts. Prompt suggestions send only the language and task categories. Skill review uses the chat model.',
          )}
        </Text>
      )}
      {role === 'light' && <ClearBriefs />}
    </>
  )
  const sidebar = columns ? (
    <>
      {tools}
      {role === 'chat' && chat && !query.trim() && (
        <Group title={t('当前对话', 'Current chat')}>
          <Item
            icon={MessageSquare}
            title={chat.model}
            sub={chat.endpoint === 'device' ? t('本机', 'On device') : groupName(chat)}
          />
        </Group>
      )}
      {moreOptions}
    </>
  ) : undefined
  let remaining = limit
  return (
    <Sheet pageKey={columns ? role + '-' + query : role} title={title} close={close} side={sidebar}>
      <View style={{ paddingHorizontal: 16 }}>
        {!columns && tools}
        {!columns && androidLight && manager}
        {groups.map((group) => {
          const visible = group.models.slice(0, Math.max(0, remaining))
          remaining -= group.models.length
          if (!visible.length) return null
          const local = visible[0].endpoint === 'device'
          return (
            <Group key={group.id} title={local ? t('本机', 'On device') : group.name}>
              {visible.map((p) => (
                <Item
                  key={p.id}
                  icon={local ? Cpu : Cloud}
                  title={p.model}
                  sub={!isLuna(p.model) ? undefined
                    : choices.legacyApple ? t('旧版仅支持 Decisions 分类，规划由对话模型负责。', 'This older version supports Decisions only. Chat handles planning.')
                    : role === 'decision' ? t('可用 Decisions 选择操作，也可通过文本接口规划。', 'Chooses actions with Decisions and plans via the text endpoint.')
                    : role === 'light' ? t('优先使用普通文本接口。', 'Prefers the regular text endpoint.')
                    : t('通过普通文本接口对话。', 'Uses the regular text endpoint for chat.')}
                  selected={p.id === id}
                  disabled={locked}
                  onPress={() => select(p.id)}
                />
              ))}
            </Group>
          )
        })}
        {remaining < 0 && <Item title={t('显示更多', 'Show more')} onPress={() => more((v) => v + 60)} />}
        {!groups.length && !!query.trim() && <Item title={t('没有匹配的模型', 'No matching models')} />}
        {!groups.length && !query.trim() && columns && (
          <Item title={t('请先在模型管理里添加模型', 'Add models in Model manager first')} />
        )}
        {!columns && moreOptions}
      </View>
    </Sheet>
  )
}
