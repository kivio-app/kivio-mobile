import React, { useRef, useState } from 'react'
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native'
import {
  ChevronDown, ChevronUp, CircleOff, Download, Image as ImageIcon, Layers,
  Maximize2, Pencil, ScanText, Share2, X, type LucideIcon,
} from 'lucide-react-native'
import { phone, type ArtImage, type PhoneArt, type PhoneView } from '../../modules/kivio-agent'
import { corners } from './corners'
import { Button, IconButton, useKit, type Translate } from './kit'
import { Group, Item } from './phoneKit'
import { ImageLightBox } from './photoViewer'
import { MotionPress } from './pressMotion'
import {
  artDecisionGate, artPlanKind, artReview, artTokens, callArt, imageProfile, localImage, readArtResponse,
  type ArtCardState, type ArtOperation, type ArtResponse,
} from './phoneArtState'

async function request(op: ArtOperation, args: object): Promise<ArtResponse> {
  try {
    return readArtResponse(await callArt(phone, op, args))
  } catch {
    return { status: 'failed' }
  }
}

function problem(status: ArtResponse['status'], t: Translate) {
  if (status === 'busy') return t('请等待当前任务完成。', 'Wait for the current task to finish.')
  if (status === 'stale') return t('对话或模型已变化，请重新核对。', 'The chat or model changed. Review the request again.')
  if (status === 'unavailable') return t('生图服务不可用，请检查模型设置。', 'Image generation is unavailable. Check your model settings.')
  return t('未能完成操作，请检查当前对话。', 'Could not complete this action. Check the current chat.')
}

function dimensions(image: ArtImage) {
  return image.width + ' × ' + image.height
}

export function ArtModelChoices({ state, choose, manage, chatOnly = false }: {
  state: PhoneView
  chatOnly?: boolean
  choose: (id: string) => void
  manage: () => void
}) {
  const { c, t } = useKit()
  const selected = imageProfile(state)
  const disabled = state.skills?.disabled.includes('image-studio')
  return (
    <Group>
      <Item icon={CircleOff} title={t('关闭', 'Off')} selected={!selected} disabled={state.active}
        onPress={() => choose('')} />
      {state.artModels?.map(model => (
        <Item key={model.id} icon={ImageIcon} title={model.model} sub={model.name}
          selected={model.id === selected?.id} disabled={state.active} onPress={() => choose(model.id)} />
      ))}
      <Item icon={Layers} title={t('模型管理', 'Manage models')} onPress={manage} />
      <Text style={[s.note, s.tip, { color: c.secondary }]}>
        {state.active ? t('当前任务结束后可切换模型。', 'Wait for this task to finish before switching models.')
          : disabled ? t('图片生成技能已停用，可在技能中重新启用。', 'Image generation is disabled in Skills.')
          : !state.artModels?.length ? t('请在「模型管理」里添加分组，配置支持生图的 API 模型。', 'In Manage models, add a group with an image generation API model.')
          : state.endpoint === 'device' ? t('生图需要在线对话模型。切换后请在「自动」模式下描述想要的图片。', 'Switch to an online chat model and use Auto to describe the image you want.')
          : chatOnly ? t('当前为「仅聊天」模式。切换到「自动」后再描述图片，确认后即可生成。', 'Switch from Chat only to Auto, describe your image and confirm to generate it.')
          : t('选好模型后，在「自动」模式的在线对话里直接描述想要的图片，确认后用所选模型生成。',
            'Choose a model, then describe your image in an online chat in Auto mode. Confirm to generate it with the selected model.')}
      </Text>
    </Group>
  )
}

export function ArtAttachment({ image, remove, locked }: {
  image: ArtImage
  remove: () => void
  locked: boolean
}) {
  const { c, t } = useKit()
  const [preview, show] = useState(false)
  const [failed, fail] = useState(false)
  const title = t('参考图', 'Reference image')
  return (
    <View style={[s.line, s.attachment, { backgroundColor: c.soft }]}>
      <MotionPress accessibilityRole="button" accessibilityLabel={t('查看参考图', 'View reference image')}
        onPress={() => show(true)} disabled={failed} style={[s.line, s.flex]}>
        <Image source={{ uri: image.uri }} style={s.icon} resizeMode="contain" onError={() => fail(true)} />
        <View style={s.flex}>
          <Text style={[s.title, { color: c.text }]} numberOfLines={1}>{title + ' · ' + dimensions(image)}</Text>
          <Text style={[s.note, { color: failed ? c.danger : c.secondary }]}>
            {failed ? t('请重新选择图片', 'Select the image again')
              : t('在下方描述想怎么改', 'Describe your changes below')}
          </Text>
        </View>
      </MotionPress>
      <IconButton icon={X} compact label={t('移除参考图', 'Remove reference image')} disabled={locked} onPress={remove} />
      {preview && <ImageLightBox uri={image.uri} title={title} onClose={() => show(false)} />}
    </View>
  )
}

function ImageTools({ chat, image, edit, read, dark = false }: {
  chat: string
  image: ArtImage
  edit?: () => void
  read?: () => void
  dark?: boolean
}) {
  const { t, c } = useKit()
  const [pending, wait] = useState<'save' | 'share'>()
  const [message, report] = useState('')
  const lock = useRef(false)
  const ink = dark ? '#f7f7fa' : c.text
  async function exportImage(op: 'save' | 'share') {
    if (lock.current || !chat) return
    lock.current = true
    wait(op)
    report('')
    const result = await request(op, { chat, id: image.id })
    lock.current = false
    wait(undefined)
    if (result.status === 'cancelled') return
    if (op === 'save') report(result.status === 'ok' ? t('已保存到相册', 'Saved to Photos')
      : t('无法保存到相册，可尝试通过分享另存。', 'Could not save to Photos. Try saving via Share.'))
    else report(result.status === 'ok'
      ? t('已打开系统分享，请在目标应用确认。', 'Share sheet opened. Confirm in the destination app.')
      : t('无法打开系统分享。', 'Could not open the share sheet.'))
  }
  function tool(icon: LucideIcon, label: string, action: () => void, loading = false) {
    return dark ? (
      <MotionPress accessibilityRole="button" accessibilityLabel={label} disabled={!!pending} onPress={action}
        style={({ pressed }) => [s.viewerTool, { opacity: pressed || pending ? .65 : 1 }]}>
        {loading ? <ActivityIndicator color={ink} /> : React.createElement(icon, { size: 20, color: ink })}
        <Text style={[s.note, { color: ink }]}>{label}</Text>
      </MotionPress>
    ) : <IconButton icon={icon} label={label} compact disabled={!!pending} busy={loading} onPress={action} />
  }
  return (
    <View style={dark ? s.viewerBar : undefined}>
      <View style={dark ? s.viewerTools : s.tools}>
        {tool(Download, t('保存原图', 'Save'), () => exportImage('save'), pending === 'save')}
        {tool(Share2, t('分享', 'Share'), () => exportImage('share'), pending === 'share')}
        {edit && tool(Pencil, t('继续编辑', 'Edit'), edit)}
        {read && tool(ScanText, dark ? t('识字', 'Read text') : t('提取文字到附件', 'Read text into attachment'), read)}
      </View>
      {!!message && <Text accessibilityLiveRegion="polite" style={[s.note, { color: dark ? ink : c.secondary }]}>{message}</Text>}
    </View>
  )
}

type CardProps = {
  edit?: (id: string) => void
  state: ArtCardState
  read?: (id: string) => void
  art: PhoneArt
  latest: boolean
  locked: boolean
  busy: boolean
  refresh?: () => Promise<void>
}

function ImageTile({ image, number, open, chat, edit, read }: {
  image: ArtImage
  number: number
  open: () => void
  chat: string
  edit?: () => void
  read?: () => void
}) {
  const { c, t } = useKit()
  const [failed, fail] = useState(false)
  const caption = t('图 ', 'Image ') + number
  return (
    <View style={s.tile}>
      <MotionPress accessibilityRole="button" accessibilityLabel={t('放大查看', 'View ') + caption}
        onPress={open} style={({ pressed }) => [s.frame, {
          opacity: pressed ? .8 : 1, backgroundColor: c.soft, aspectRatio: image.width / image.height,
        }]}>
        <Image source={{ uri: image.uri }} resizeMode="contain" style={s.fill}
          onError={() => fail(true)} onLoad={() => fail(false)} />
        {failed ? <Text style={[s.missing, { color: c.secondary }]}>{t('图片不可用', 'Image unavailable')}</Text>
          : <View style={s.zoom}><Maximize2 size={15} color="#fff" /></View>}
      </MotionPress>
      <Text style={[s.note, { color: c.secondary }]}>{caption + ' · ' + dimensions(image)}</Text>
      {!!chat && !failed && <ImageTools chat={chat} image={image} edit={edit} read={read} />}
    </View>
  )
}

function Review({ state, art, latest, locked, busy, refresh, referenceReady }: CardProps & { referenceReady: boolean }) {
  const { t, c } = useKit()
  const review = artReview(state, art, latest)
  const [gate] = useState(artDecisionGate)
  const [sent, markSent] = useState(false)
  const [pending, wait] = useState<'confirm' | 'decline'>()
  const [error, report] = useState('')
  const blocked = busy || state.active || !!pending || locked || !refresh
  async function decide(op: 'confirm' | 'decline') {
    if (!review || !refresh || blocked || sent ||
        (op === 'confirm' && (!review.canConfirm || !referenceReady)) || !gate.claim()) return
    wait(op)
    report('')
    const result = await request(op, review.request)
    // Never resubmit after an accepted or ambiguous response, even if the
    // follow-up view refresh failed. The native ticket is also single-use.
    if (gate.settle(result.status)) markSent(true)
    if (result.status !== 'ok') report(problem(result.status, t))
    try {
      await refresh()
    } catch {
      report(t('请刷新对话核对状态，避免重复提交。', 'Refresh the chat to check the request before submitting again.'))
    } finally {
      wait(undefined)
    }
  }
  if (!review) return (
    <Text style={[s.note, { color: c.secondary }]}>{t('此请求已失效，不能再次执行。', 'This request is no longer active.')}</Text>
  )
  const separate = artPlanKind(art) === 'separate'
  return (
    <View style={s.review}>
      <Text style={[s.detail, { color: c.warning }]}>
        {separate
          ? t('依次提交 2 次请求，每次 1 张，两次都可能计费。单价和总价未知。',
            'Two requests will run in order, one image each. Both may be billed. Unit price and total cost are unknown.')
          : t('服务商可能按张收费，当前单价和总价未知。', 'The provider may charge per image. Unit price and total cost are unknown.')}
      </Text>
      <Text style={[s.note, { color: c.secondary }]}>
        {separate
          ? art.reference
            ? t('确认后会将同一张参考图发送给以上服务商两次，每次附上对应的描述。',
              'Confirm to send the same reference image to this provider twice, once with each prompt.')
            : t('确认后会将两段描述分别发送给以上服务商。', 'Confirm to send each prompt separately to the provider above.')
          : art.reference
            ? t('确认后将把提示词和这张参考图发送给以上服务商。', 'Confirm to send the prompt and this reference image to the provider above.')
            : t('确认后将把提示词发送给以上服务商。', 'Confirm to send this prompt to the provider above.')}
      </Text>
      {!!error && <Text accessibilityLiveRegion="polite" style={[s.note, { color: c.danger }]}>{error}</Text>}
      {sent ? (
        <Button variant="secondary" label={t('刷新状态', 'Refresh status')} busy={!!pending}
          onPress={() => refresh?.().catch(() => report(t('刷新失败，请重新打开对话。', 'Refresh failed. Reopen the chat.')))} />
      ) : <>
        {!review.canConfirm && !state.active && (
          <Text style={[s.note, { color: c.secondary }]}>
            {state.disabled
              ? t('图片生成技能已停用，请先启用或取消此请求。', 'Enable image generation in Skills or cancel this request.')
              : t('参数或模型已变化，请取消后在对话里重新描述。', 'Settings or model changed. Cancel and ask again in chat.')}
          </Text>
        )}
        <View style={s.actions}>
          <Button variant="secondary" label={t('取消', 'Cancel')} disabled={blocked} busy={pending === 'decline'} onPress={() => decide('decline')} />
          <View style={s.confirm}>
            <Button label={separate ? t('确认两项', 'Approve both') : art.reference ? t('确认编辑', 'Confirm edit') : t('确认生成', 'Generate')}
              disabled={blocked || !review.canConfirm || !referenceReady} busy={pending === 'confirm'} onPress={() => decide('confirm')} />
          </View>
        </View>
      </>}
    </View>
  )
}

export function ArtCard(props: CardProps) {
  const { state, art, locked, refresh, busy } = props
  const { c, t } = useKit()
  const [preview, show] = useState<{ image: ArtImage; label: string; reference?: boolean }>()
  const [loaded, mark] = useState<string>()
  const [failed, fail] = useState<string>()
  const [expanded, expand] = useState(false)
  const chat = state.id ?? ''
  const reviewing = art.status === 'review'
  const running = art.status === 'running'
  const partial = art.status === 'partial'
  const plan = artPlanKind(art)
  const reference = art.reference
  const ready = (partial || art.status === 'done') && !locked && !busy && !state.active && !state.readonly
  const canRead = !!props.read && ready
  const canEdit = !!props.edit && ready && !!state.profileId && !state.disabled && !state.latestReviewing
  const images = (partial ? art.images?.slice(0, 1) : art.images)?.filter(localImage) ?? []
  const nextImage = running && plan === 'separate' && images.length === 1
  const status = {
    review: t('核对图片请求', 'Review image request'),
    running: nextImage ? t('正在处理图 2', 'Processing image 2')
      : reference ? t('正在编辑图片', 'Editing image') : t('正在生成图片', 'Generating images'),
    done: images.length ? t('图片已生成', 'Images ready') : t('图片不可用', 'Image unavailable'),
    partial: images.length ? t('图 1 已生成', 'Image 1 ready') : t('图片不可用', 'Image unavailable'),
    failed: t('生成未完成', 'Generation failed'),
    cancelled: t('已取消图片请求', 'Image request cancelled'),
  }[art.status]
  const meta = [art.provider, art.model, art.size.replace('x', ' × '),
    partial || nextImage ? t(images.length + '/2 张', images.length + '/2 images')
      : t(art.count + ' 张', art.count + (art.count === 1 ? ' image' : ' images'))].filter(Boolean)
  const tokens = artTokens(art.usage)
  if (tokens > 0) meta.push(tokens + ' tokens')
  return (
    <View style={[s.card, { backgroundColor: c.surface, borderColor: c.border }]}>
      <View style={s.line} accessibilityLiveRegion="polite">
        {running ? <ActivityIndicator size="small" color={c.accent} /> : <ImageIcon color={c.accent} size={18} />}
        <Text style={[s.title, s.flex, { color: c.text }]}>{status}</Text>
      </View>
      <Text selectable style={[s.note, { color: c.secondary }]}>{meta.join(' · ')}</Text>
      {!(reviewing || running) && <MotionPress accessibilityRole="button" accessibilityState={{ expanded }}
        onPress={() => expand(!expanded)} style={s.disclosure}>
        <Text style={[s.detail, { color: c.secondary }]}>{t('提示词与参考图', 'Prompt and reference')}</Text>
        {expanded ? <ChevronUp size={16} color={c.secondary} /> : <ChevronDown size={16} color={c.secondary} />}
      </MotionPress>}
      {(reviewing || running || expanded) && <>
        {plan === 'variants' && <Text style={[s.note, { color: c.secondary }]}>
          {t('同一描述的两个版本，提交 1 次请求', 'Two variations of one prompt in one request')}
        </Text>}
        {plan === 'separate' && <Text style={[s.note, { color: c.secondary }]}>{t('图 1', 'Image 1')}</Text>}
        <Text selectable style={[s.detail, { color: c.text }]}>{typeof art.prompt === 'string' ? art.prompt : ''}</Text>
        {plan === 'separate' && <>
          <Text style={[s.note, { color: c.secondary }]}>{t('图 2', 'Image 2')}</Text>
          <Text selectable style={[s.detail, { color: c.text }]}>{art.secondPrompt}</Text>
        </>}
        {reference && (localImage(reference) && failed !== reference.uri ? (
          <MotionPress accessibilityRole="button" accessibilityLabel={t('查看参考图', 'View reference image')}
            onPress={() => show({ image: reference, label: t('参考图', 'Reference'), reference: true })} style={s.line}>
            <Image source={{ uri: reference.uri }} resizeMode="contain" style={s.thumbnail}
              onLoad={() => mark(reference.uri)} onError={() => fail(reference.uri)} />
            <View style={s.flex}>
              <Text style={[s.detail, { color: c.text }]}>{t('参考图', 'Reference image')}</Text>
              <Text style={[s.note, { color: c.secondary }]}>{dimensions(reference)}</Text>
            </View>
            <Maximize2 size={16} color={c.secondary} />
          </MotionPress>
        ) : <Text style={[s.note, { color: c.danger }]}>{t('参考图不可用，请重新选择。', 'Reference unavailable. Choose another image.')}</Text>)}
      </>}
      {reviewing && <Review {...props} key={art.ticket} referenceReady={!reference || (loaded === reference.uri && failed !== reference.uri)} />}
      {!!images.length && <View style={s.grid}>
        {images.map((image, index) => (
          <ImageTile key={image.id} image={image} number={index + 1} chat={chat}
            open={() => show({ image, label: t('图 ', 'Image ') + (index + 1) })}
            read={canRead ? () => props.read?.(image.id) : undefined}
            edit={canEdit ? () => props.edit?.(image.id) : undefined} />
        ))}
      </View>}
      {preview && (
        <ImageLightBox uri={preview.image.uri} title={preview.label + ' · ' + dimensions(preview.image)}
          onClose={() => show(undefined)}
          footer={!preview.reference && chat ? dismiss => (
            <ImageTools dark chat={chat} image={preview.image}
              read={canRead ? () => dismiss(() => props.read?.(preview.image.id)) : undefined}
              edit={canEdit ? () => dismiss(() => props.edit?.(preview.image.id)) : undefined} />
          ) : undefined} />
      )}
    </View>
  )
}

const s = StyleSheet.create({
  flex: { flex: 1, minWidth: 0, gap: 3 },
  fill: { width: '100%', height: '100%' },
  tip: { padding: 12 },
  attachment: { margin: 5, padding: 5, borderRadius: corners.field },
  icon: { width: 42, height: 42, borderRadius: corners.inset },
  title: { fontSize: 15, lineHeight: 21, fontWeight: '600' },
  detail: { fontSize: 15, lineHeight: 22 },
  note: { fontSize: 13, lineHeight: 19 },
  line: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  thumbnail: { width: 68, height: 68, borderRadius: corners.field, overflow: 'hidden' },
  card: { padding: 14, gap: 10, borderRadius: corners.card, borderWidth: StyleSheet.hairlineWidth },
  review: { gap: 9 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  confirm: { flexGrow: 1, minWidth: 120 },
  disclosure: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 40 },
  grid: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  tile: { flex: 1, minWidth: 156, gap: 6 },
  frame: { width: '100%', maxHeight: 410, borderRadius: corners.field, overflow: 'hidden', justifyContent: 'center' },
  zoom: { position: 'absolute', right: 7, bottom: 7, padding: 6, backgroundColor: '#0008', borderRadius: corners.pill },
  missing: { position: 'absolute', alignSelf: 'center' },
  tools: { flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'center', flexWrap: 'wrap' },
  viewerBar: { paddingHorizontal: 12, paddingVertical: 10, gap: 8, alignItems: 'center' },
  viewerTools: { flexDirection: 'row', justifyContent: 'space-evenly', maxWidth: 460, width: '100%' },
  viewerTool: { alignItems: 'center', paddingHorizontal: 8, paddingVertical: 5, gap: 5, flex: 1 },
})
