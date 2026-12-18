import { check, id, integer, object, rows, str, time, type Row } from './decode'
import type { BotGroup, Collaboration, GroupInput, Purpose } from './types'
import type { Session } from './session'
import type { RPC } from './journal'
import { isPlain } from './journal'

export function exchange(r: Row): Collaboration {
  return {
    id: id(r.messageId),
    sender: id(r.senderBotId),
    recipient: id(r.recipientBotId),
    status: id(r.deliveryState),
    subject: str(r.subject) ?? '',
    body: str(r.body) ?? '',
    conversationId: str(r.targetConversationId),
    sourceConversationId: str(r.sourceConversationId),
    replyTo: str(r.replyTo),
    createdAt: time(r.createdAt),
    error: str(r.error),
  }
}

export async function groups(s: Session, botId: string): Promise<BotGroup[]> {
  check(s.state.full && s.state.capabilities.botGroups === true, 'DENIED')
  const rpc = s.request()
  const result = new Map<string, BotGroup>()
  let before = Number.MAX_SAFE_INTEGER
  while (true) {
    const page = object(await rpc('bot_groups', { botId, before }))
    for (const post of rows(page.items)) {
      const key = id(post.id)
      let group = result.get(key)
      if (!group) {
        group = {
          id: key,
          title: id(post.title),
          conversationId: id(post.conversationId),
          members: rows(post.members).map((m) => ({
            botId: id(m.botId),
            conversationId: id(m.conversationId),
          })),
          posts: [],
        }
        result.set(key, group)
      }
      check(group.conversationId === post.conversationId && group.title === post.title)
      const purpose = post.purpose
      check(purpose === 'handoff' || purpose === 'question')
      const deliveries = rows(post.deliveries).map(exchange)
      for (const delivery of deliveries) check(delivery.sender === botId || delivery.recipient === botId)
      group.posts.unshift({
        id: id(post.postId),
        purpose,
        body: str(post.body) ?? '',
        createdAt: time(post.createdAt),
        deliveries,
      })
    }
    if (page.before == null) break
    const cursor = integer(page.before)
    check(cursor > 0 && cursor < before)
    before = cursor
  }
  return [...result.values()]
}

function bot(s: Session, botId: string) {
  const current = s.state.bots.find((b) => b.id === botId)
  check(
    current &&
      !current.paused &&
      current.homeConversationId &&
      s.state.status === 'online' &&
      s.state.full &&
      s.state.writable,
    'DENIED',
  )
  return current
}

export async function postGroup(s: Session, botId: string, input: GroupInput) {
  check(s.state.capabilities.botGroups === true, 'DENIED')
  const owner = bot(s, botId)
  check(
    owner.homeConversationId === input.conversationId ||
      s.state.threads.some((t) => t.id === input.conversationId && t.botId === botId && !t.archived),
    'STALE',
  )
  check(
    input.members.length >= 1 &&
      input.members.length <= 8 &&
      new Set(input.members.map((m) => m.botId)).size === input.members.length,
  )
  for (const member of input.members)
    check(
      member.botId !== botId && bot(s, member.botId).homeConversationId === member.conversationId,
      'STALE',
    )
  check(input.body.trim() && input.title.trim() && isPlain(input.body) && isPlain(input.title), 'INVALID')
  await s.exclusive('group:' + input.conversationId, async () => {
    await s.write({
      command: 'bot_group_post',
      args: { input: { ...input, botId, postId: s.uuid() } },
      conversationId: input.conversationId,
    })
  })
}

async function route(s: Session, botId: string, target: Session, toBotId: string, purpose: Purpose) {
  check(target.state.environmentId !== s.state.environmentId, 'DENIED')
  const source = bot(s, botId),
    recipient = bot(target, toBotId)
  const input = {
    requestId: s.uuid(),
    botId,
    homeConversationId: id(source.homeConversationId),
    toBotId,
    toHomeConversationId: id(recipient.homeConversationId),
    environmentId: target.state.environmentId,
    purpose,
  }
  const baseUrl =
    target.state.kind === 'direct' && /^https?:\/\/[^/?#@]+\/?$/.test(target.state.base)
      ? target.state.base.replace(/\/$/, '')
      : undefined
  const result = object(
    await s.request()('bots_transfer_host', { input: { action: 'check', ...input, baseUrl } }),
  )
  const pair =
    baseUrl && result.status === 'paired' && result.sourceEnvironmentId === s.state.environmentId
      ? { baseUrl, sourceKey: id(result.sourceKey), sourceEnvironmentId: s.state.environmentId }
      : undefined
  return { input, available: !!pair || result.status === 'available', pair }
}

export async function transferable(s: Session, botId: string, target: Session, toBotId: string) {
  return (await route(s, botId, target, toBotId, 'question')).available
}

export async function transfer(
  s: Session,
  botId: string,
  target: Session,
  toBotId: string,
  body: string,
  purpose: Purpose,
) {
  check(body.trim() && isPlain(body), 'INVALID')
  await s.exclusive('transfer:' + id(bot(s, botId).homeConversationId), async () => {
    const { input, available, pair } = await route(s, botId, target, toBotId, purpose)
    check(available, 'DENIED')
    let paired: Row | undefined
    if (pair) {
      const result = object(
        await target.request(true)(
          'bots_transfer_host',
          { input: { action: 'prepare', ...input, ...pair, body } },
          target.uuid(),
        ),
      )
      paired = { baseUrl: pair.baseUrl, targetKey: id(result.targetKey), proof: id(result.proof) }
    }
    check(
      bot(s, botId).homeConversationId === input.homeConversationId &&
        bot(target, toBotId).homeConversationId === input.toHomeConversationId,
      'STALE',
    )
    const response = await s.write(
      {
        command: 'bots_transfer_host',
        args: { input: { ...input, action: 'status' } },
        conversationId: input.homeConversationId,
      },
      { input: { ...input, action: 'send', body, paired } },
    )
    const status = object(response.value).status
    check(!['failed', 'revoked', 'detached'].includes(id(status)), 'REJECTED')
  })
}

export async function history(rpc: RPC, botId: string): Promise<Collaboration[]> {
  const page = object(await rpc('bots_transfer_host', { input: { action: 'list' } }))
  return rows(page.items)
    .filter((r) => r.botId === botId)
    .map((r) => ({
      id: id(r.requestId),
      status: id(r.status),
      subject: id(r.purpose),
      body: '',
      sender: botId,
      recipient: id(r.toBotId),
      targetEnvironmentId: id(r.environmentId),
      sourceConversationId: id(r.homeConversationId),
      conversationId: id(r.homeConversationId),
      replyMessageId: r.status === 'delivered' ? str(r.replyMessageId) : undefined,
      createdAt: time(r.createdAt),
    }))
}
