import type { PhoneView, SkillBook } from '../../modules/kivio-agent'
import type { Host } from '../core/types'
import { formatAgentName } from '../core/decode'
import { desktopThreadFilter } from './desktopStart'
import type { AppleProfile } from '../system'
import type { ApplePrefs, AppleThread } from './applePreferences'
import { appleHabit } from './appleHabits'
import { modelScope } from './appleTurn'
import { isLuna } from './modelRoles'
import { requiresReview } from './phoneIntent'
import { makeProjectSeed, privateOrCommand, safeSuggestion, suggestionKey, type ProjectSeed } from './projectBrief'
import { recipeIdentity, recipeMatches } from './skillRecipes'

// Only these task types may be supplied to a model. The type is inferred
// from stable skill/step IDs. Never classify free-form notes or chat text.
type Topic = 'search' | 'read' | 'compare' | 'write' | 'translate' | 'plan' | 'review' |
  'debug' | 'code' | 'files' | 'clock' | 'calculate' | 'chart' | 'organize'
type Copy = [string, string]
const prompts: Record<Topic, Copy> = {
  search: ['整理今天的三条重要新闻，附上日期和出处', 'Find three major news stories today, with dates and sources.'],
  read: ['读完这份材料，列出结论和还缺的证据', 'Pull out the main claims and missing evidence in these notes.'],
  compare: ['比较这两个方案的成本、时间和风险', 'Compare these options by cost, time and risk.'],
  write: ['把这段话改成一条简洁、自然的回复', 'Rewrite this as a short, natural reply.'],
  translate: ['把这段话译成英文，保留原来的语气', 'Translate this into English and keep the original tone.'],
  plan: ['按优先级安排今天的任务，标出时间冲突', 'Plan today’s tasks by priority and flag scheduling conflicts.'],
  review: ['回顾今天的进展，整理明天要跟进的事', 'Recap today’s progress and list tomorrow’s follow-ups.'],
  debug: ['帮我分析这段报错，先列出最可能的原因', 'Identify the most likely causes of this error and how to check.'],
  code: ['解释这段代码，并举例说明容易出错的地方', 'Explain this code and give an example of what could go wrong.'],
  files: ['列出下载目录里最近的文件名和大小', 'List the names and sizes of recent files in Downloads.'],
  clock: ['看一下时钟里正在运行的计时器还剩多久', 'Check how much time is left on my running timers.'],
  calculate: ['帮我核算这笔费用，列出每一步的算式', 'Check this cost breakdown and show the calculations.'],
  chart: ['按时间整理这组数据，画出变化趋势', 'Sort these figures by date and chart the trend.'],
  organize: ['把这些事项整理成可以逐项勾选的清单', 'Turn these items into a checklist I can work through.'],
}
const stepTypes: Record<string, Topic> = {
  search: 'search', document: 'read', photo: 'read', inspect: 'read', screen_text: 'read', screen_image: 'read',
  'calendar.agenda': 'plan', reminders: 'organize', directions: 'plan', calculate: 'calculate',
  ':release': 'search', ':fact': 'search', ':compare': 'compare', ':table': 'compare', ':trend': 'chart',
  ':tasks': 'organize', ':translation': 'translate', ':summary': 'read', ':timeline': 'plan', ':debug': 'debug',
}
const skills: Partial<Record<Topic, string>> = {
  search: 'research', read: 'document', compare: 'compare', chart: 'numbers', plan: 'agenda',
  organize: 'checklist', files: 'files', clock: 'phone', debug: 'debug',
}

export type StarterSeed = {
  local: string[]
  priority?: number
  project?: ProjectSeed
  // The key is local. Android also checks the memory scope and generation
  // on the device. Only language and task categories go to the iOS bridge.
  request?: { key: string; input: string }
}

type Capabilities = { web?: boolean; controls?: boolean; reminders?: boolean; chatOnly?: boolean }
function mobileTopics(book: SkillBook | undefined, capabilities: Capabilities) {
  const scores = new Map<Topic, number>()
  const add = (topic: Topic, value: number) => {
    if ((topic === 'clock' || topic === 'files') && !capabilities.controls) return
    if (topic === 'search' && !capabilities.web) return
    if (topic === 'chart' && capabilities.chatOnly) return
    const id = skills[topic]
    if (id && book?.disabled.includes(id)) return
    scores.set(topic, (scores.get(topic) || 0) + value)
  }
  const steps = (key: string, weight: number) => {
    const valid = recipeIdentity(key)
    if (!valid) return
    const categories = new Set<Topic>()
    for (const code of valid.split('|')) {
      const topic = code.startsWith('clock.') ? 'clock' : code.startsWith('files.') ? 'files' : stepTypes[code]
      if (topic) categories.add(topic)
    }
    for (const topic of categories) add(topic, weight)
  }
  const habits = () => {
    if (!book?.remember) return
    for (const pattern of book.patterns.slice(0, 12)) {
      if (pattern.review || !(pattern.count >= 2)) continue
      if (pattern.made && !book.custom.some((s) => !book.disabled.includes(s.id) && recipeMatches(s, pattern.key))) continue
      steps(pattern.key, 5 + Math.min(8, pattern.count))
    }
  }
  const topics = () => Array.from(scores.keys()).sort((a, b) => scores.get(b)! - scores.get(a)!)
  const local = (zh: boolean, hour: number, copy = prompts): StarterSeed => {
    // These are capability fallbacks, never presented to a model as habits.
    add('search', 4)
    add('files', 3)
    add('organize', capabilities.reminders ? 4 : 2)
    add(hour >= 5 && hour < 13 ? 'plan' : hour >= 17 ? 'review' : 'read', 3)
    add('compare', 2)
    add('write', 2)
    add('translate', 1)
    add('code', 1)
    return { local: topics().slice(0, 3).map((topic) => copy[topic][zh ? 0 : 1]) }
  }
  return { topics, steps, habits, add, local }
}

type Phone = Pick<PhoneView, 'profile' | 'draftGroup' | 'bot' | 'id' | 'skills' | 'recall' |
  'prefs' | 'model' | 'endpoint' | 'modelInstalled' | 'active' | 'readonly'> & {
    device: Pick<PhoneView['device'], 'controlsLive' | 'systemDisplay' | 'background'>
    history?: PhoneView['history']
    groups?: PhoneView['groups']
  }

// Android's JSONArray can escape "/" while JSON.stringify leaves it as-is.
// Compare the tuple, then give the native host its unmodified original scope.
function sameScope(raw: string, expected: string) {
  if (raw === expected) return true
  try {
    return JSON.stringify(JSON.parse(raw)) === expected
  } catch {
    return false
  }
}

const day = 86400000

// The initial composer contains no text, attachment or selected document.
// Every suggestion must work as-is, including on a fresh offline install.
function phoneCopy(now: number, hour: number, prefs: Map<string, string>) {
  const d = new Date(now)
  const weekday = '日一二三四五六'[d.getDay()]
  const stamp = (d.getMonth() + 1) + '月' + d.getDate() + '日周' + weekday
  const date = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()] + ' ' + d.getDate()
  const morning = hour >= 5 && hour < 12
  const evening = hour >= 17 || hour < 5
  const period = morning ? '今天上午' : evening ? (hour < 5 ? '今天早上' : '明天早上') : '今天下午'
  const when = morning ? 'this morning' : evening ? (hour < 5 ? 'later this morning' : 'tomorrow morning') : 'this afternoon'
  const table = prefs.get('compare') === 'table'
  const steps = prefs.get('steps') === 'list'
  const copy: Record<Topic, Copy> = {
    search: ['查查今天（' + stamp + '）有哪些重要新闻，附上来源', 'Find today’s top stories for ' + date + ' and cite the sources.'],
    plan: ['帮我' + (steps ? '分步' : '') + '安排' + period + '的一小时，先问我最想完成什么',
      'Help me plan an hour ' + when + '. Ask about my top goal first.'],
    review: [hour < 5 ? '带我用三分钟回顾昨天，先问我最有收获的一件事' : '带我做个周' + weekday + '晚间复盘，先问我今天完成了什么',
      'Guide a short review of ' + (hour < 5 ? 'yesterday' : 'today') + '. Ask me what went well first.'],
    files: ['看看下载目录过去一天新增了哪些文件，按大小排列',
      'List files added to Downloads in the past day, largest first.'],
    clock: ['检查时钟里有没有运行中的计时器，还剩多久？', 'Are any timers running? How much time is left?'],
    read: ['教我怎样用十分钟读懂一篇长文，举个例子', 'Show me how to read a long article in ten minutes, with an example.'],
    organize: ['先问我' + period + '要做什么，再帮我排出优先级', 'Ask about my plans for ' + when + ' and help me prioritize them.'],
    compare: [table ? '用表格比较两种常见的时间管理方法' : '比较集中做一件事和分段处理的优缺点',
      table ? 'Compare two common time management methods in a table.' : 'Compare focused work with working in short bursts.'],
    write: ['帮我写一份' + (evening ? '晚间复盘' : '每日计划') + '模板，控制在五行内',
      'Write a five-line template for ' + (evening ? 'an evening review.' : 'a daily plan.')],
    translate: ['“有进展我会及时告诉你”怎么译成自然的英文？', 'How do I say “I’ll keep you posted” naturally in Chinese?'],
    debug: ['程序突然变慢时，应该先检查什么？', 'What should I check first if a program suddenly slows down?'],
    code: ['写一个简单的去重函数，' + (prefs.get('code') === 'first' ? '先给代码' : '解释如何保留原有顺序'),
      'Write a function that removes duplicates while preserving order.'],
    calculate: ['从今天到本月最后一天还有几天？列出算式', 'How many days are left in this month? Show the calculation.'],
    chart: ['用一组示例数据说明折线图和柱状图该怎么选', 'Use sample data to compare line charts and bar charts.'],
  }
  return { copy, stamp, date, period, when }
}
const noise = /(?:测试|測試|调试用|調試用|试一下|试试看|示例|样例|占位|未命名|新对话|验收用|回归用|冒烟|模拟数据|仅回复|只输出|复读|回显|连通性|测试用例|\b(?:demo|test(?:s|ing)?|dummy|mock|placeholder|private|smoke|fixture|untitled|ping|pong|hello world|new (?:chat|conversation))(?=$|[^a-z]))/i
const emptyLabel = /^(?:你好|您好|继续|再试一次|重新来|随便|帮忙|谢谢|好的|可以|是的|什么|为什么|怎么办|这[个段份些]|任务|今天|现在|最新|更新|版本|上次|上一个|查询|搜索|看看|hello|hi|ok|thanks?|yes|no|continue|retry|today|latest|update|what|why|how|this|that|[a-z]{1,2}|\d+)$/i

// A title is untrusted, often truncated, and can contain part of a command.
// Check the entire title before extracting a local label. A chat question
// can keep its interrogative wording, a project or note can only name a topic.
function subject(value: string | undefined, history = false, complete = false) {
  if (!value || value.length > 80 || privateOrCommand(value)) return
  const text = value.normalize('NFKC').trim().replace(/\s+/g, ' ')
  if (!safeSuggestion(text) || noise.test(text) ||
      /(?:联系|人名|姓名|昵称|收件人|同学|同事|老板|客户|经理|先生|女士|老师|亲属|朋友|老公|老婆|父亲|母亲|妈妈|爸爸|家人|好友|给.+(?:说|发|打)|告诉|转告|留言|发消息|打给|拨打|短信|聊天|群聊|通话|(?:发|回)一条|\b(?:call|text|tell|ask|send|reply to|contact|meeting with|family|name|recipient)\b)/i.test(text) ||
      /我[的家]|本人|亲友|刚才|昨天|\b(?:my|our|yesterday|friend|family|boss|client)\b/i.test(text)) return
  const clause = text.split(/[,，;；。!?！？]/, 1)[0]
  const label = clause
    .replace(/^(?:请问|请|能不能|帮我|麻烦|给我|你能|去|我需要|我想|我要|在网上|上网|联网|查一下|查一查|查查|搜一下|搜一搜|搜搜|搜索|查询|查|找一下|找找|帮忙|看一下|看看|介绍一下|介绍|关于|讲讲|分析一下|分析|对比一下|比较一下|总结一下|一下|帮我了解|了解一下|了解|如何|今天的?|现在的?|最近的?|最新的?|目前的?|\s)+/, '')
    .replace(/^(?:在|到|通过)?\s*[\p{L}\p{N} -]{1,16}(?:上|里|中)\s*(?:查|搜|找|看)(?:一下|一查|一搜|一找|一看)?\s*/u, '')
    .replace(/^(?:(?:please|find|search|check|show|me|for|the|latest|what(?:'s| is)|new in|tell|about|current|summarize|explain)\s+)+/i, '')
    .replace(/^(?:(?:调查|调研)(?:一下)?|为什么|怎么|(?:research|look up)\s+)\s*/i, prefix => history ? '' : prefix)
    .replace(/[?!.。？！ ]+$/, '').replace(/[啊呀哦吧嘛呢吗啦噢~]+$/, '')
    .replace(/(?:的)?(?:最新的?|近期|最近|现在|当前|目前)?(?:更新了?(?:些|一些)?什么(?:内容)?|更新日志|更新说明|版本(?:号)?|更新内容|更新了什么|有什么变化|有什么更新|进展|消息|动态|新闻)?(?:到底)?(?:是(?:什么|多少)|有哪些|怎么样|如何|是多少|了吗|吗|呢|吧)?$/, '')
    .replace(/\s+(?:(?:latest|version|update|release|notes|changelog|today)\s*)+$/i, '')
    .replace(/(?:的)?(?:最新的?|最近的?|当前|目前|今天)$/, '').trim()
    .replace(/(?:这个|这款|最新的|今日)(?=\S)/g, '')
  // PhoneHost clips the original UTF-16 string before trimming spaces or
  // normalizing Unicode. A complete leading clause can still be used.
  if ((!complete && value.length === 30 && clause === text && label.endsWith(text.slice(-6))) ||
      /(?:[的和与及或是把给在到对要了这那]|(?:\b(?:to|and|for|of|the|or|a)))$/i.test(label) ||
      /(?:^|\s)(?:找|找一下|叫|跟|与|和|给|让|约|通知|提醒|转告|回复|询问|问问|问下|问一下|帮)[\p{Script=Han}]{2,4}(?:$|去|把|说|聊|约|开会|发|回)/u.test(label) ||
      /^[\p{Script=Han}]{3}(?:$|说|开会|吃饭)/u.test(label) ||
      (/^[A-Z][a-z]{2,}(?: [A-Z][a-z]+){0,2}$/.test(label) &&
       !/(?:产品|软件|版本|浏览器|工具|更新|\b(?:release|browser|version|updates?|software|tool|app)\b)/i.test(text))) return
  // Preserve decimal quantities from a native public question. Normalized
  // text is used for the character check only, never for the editable draft.
  const characters = complete ? label.replace(/(\d)\.(?=\d)|(\d)%(?=\s|$)/g, '$1$2') : label
  if (label.length > (complete ? 80 : 32) || emptyLabel.test(label) || (label.match(/\p{L}/gu)?.length ?? 0) < 3 ||
      /^(?:新建|这个|那个|最近的?|当前的?|今天的?|最新的?|上次的?)?(?:项目|资料|浏览器|文件|信息|内容|情况|问题|对话|助手|时间|日期|任务|计划|进度|方案|结果|功能|测试|模型|回复|文档|更新|优化|数据|记录|请求|搜索|操作|消息|详情|一下|试试|继续|retry|update|project|task|status|message|example|ping|asdf|qwerty|abc)\d*$/i.test(label) ||
      /^(.)\1+$/u.test(label) ||
      !/^(?:[A-Z]{2,5}\/[A-Z]{2,5}|[\p{L}\p{N}])[\p{L}\p{N} +·-]*$/u.test(characters) ||
      (!history && /什么|多少|哪些|怎么/.test(label)) ||
      /(?:能否|可以吗|帮我|是否|打开|运行|启动|执行|重置|安装|下载|点击|确认|授权|转发|把我|恢复出厂|清空|格式化|\b(?:open|run|start|click|download|install|reset|can you|please)\b)/i.test(label)) return
  return label
}

type HistoryRow = PhoneView['history'][number]
// A one-off instruction or a duration is not a topic to introduce. Match
// whole time requests so a question about timers or a timed activity stays usable.
function oneOffAction(focus: string) {
  const text = focus.replace(/\s+/g, '').replace(/[吧啊呀]+$/, '')
  // A bare request with a missing object cannot be continued in a fresh
  // conversation. A named subject or an actual question can stand alone.
  if (/^(?:再|重新|先|简单|快速)?(?:[\p{Script=Han}]{1,5}(?:一下|一下子|一遍|一次)|(?:翻译|改写|总结|概括|润色|朗读|读出|解释|分析|提取|整理|复述|看看|检查|重试|继续|计算|核对|对比)(?:下|这个|那个|这段|这篇|这份|这张图|上文|上面|刚才的|给我)?)$/u.test(text) ||
      /^(?:translate|summari[sz]e|rewrite|explain|analy[sz]e|read|check|continue|retry|compare)(?: (?:it|this|that|again|the above|this (?:text|image|file)))?$/i.test(focus)) return true
  if (/^(?:马上|现在|再|重新|帮忙)?(?:开启|开始播放|播放|暂停|停止|取消|切换到|调高|调低|调到|拨打|跳转|截屏|截图|复制|粘贴|清除|关掉|设定|定个|设个|倒数一下)/.test(text) ||
      /^(?:set|cancel|pause|resume|stop|play|switch to|turn (?:on|off)|copy|paste|take a screenshot)\b/i.test(focus)) return true
  if (/^(?:现在|再|重新)?(?:开始|设|定|来|加|开)?(?:一个|个)?(?:倒?计时器?|倒数|秒表|闹钟)?(?:一下|为)?(?:[\d零〇一二两三四五六七八九十百半]+个?(?:小时|钟头|分钟|分|秒钟|秒|刻钟))+(?:后|的)?(?:倒?计时器?|倒数|闹钟|提醒)?$/.test(text) ||
      /^(?:开始|重新|查看|继续)?(?:倒?计时器?|秒表|闹钟)(?:一下|还剩多久)?$/.test(text)) return true
  const quantity = focus.replace(/\b(?:an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fifteen|eighteen|(?:four|six|seven|nine)teen|twenty|thirty|forty|fifty|sixty|half)\b/gi, '1')
  return /^(?:(?:timer|countdown|count down|time|alarm)(?: for)?\s+)?(?:\d+(?:[- ]\d+)?\s*-?(?:hours?|hrs?|minutes?|mins?|seconds?|secs?)\s*){1,3}(?:timer|countdown|alarm)?$/i.test(quantity) ||
    /^(?:timer|countdown|stopwatch|alarm)$/i.test(focus)
}

// Keep a single, independently answerable topic. Do not replay a command
// or infer a different task from its position in the conversation list.
function revisit(row: HistoryRow, now: number, web: boolean, stamp: string, date: string) {
  // Only accept a completion for this exact auto-title. A stale, renamed or
  // unsafe completion must not be papered over with its truncated prefix.
  const full = row.starterQuestion
  if (full !== undefined && (!web || typeof full !== 'string' || row.title.length !== 30 ||
      !full.startsWith(row.title) || full.length < 31 || full.length > 80 || !/^[^?？!！。]+[?？]$/.test(full))) return
  const original = full ?? row.title
  const title = subject(original, true, !!full)
  if (!title) return
  const text = original.normalize('NFKC').trim().replace(/\s+/g, ' ')
  const [clause, ...tail] = text.split(/[,;。!?]/)
  if (tail.some(s => s.trim() && !/^(?:附上?|注明|列出)(?:资料|参考)?(?:来源|出处)$|^cite sources$/i.test(s.trim()))) return
  const request = clause.trim().replace(/^(?:请问|请|能不能|帮我|麻烦|给我|你能|我想|我需要|please\b|\s)+/i, '')
  const focus = request.replace(/^(?:在网上|上网|联网|调查|调研|查一查|查查|搜索|查询|查|搜一搜|搜搜|搜|一下|(?:research|look up|search for|find|check)\b|\s)+/i, '')
  if (!focus.includes(title) || !safeSuggestion(focus) || focus.length > (full ? 80 : 48) || oneOffAction(focus) ||
      /记住|偏好|喜欢|以后|每次|提醒|通知|设置|保存|新建|修改|关闭|开通|帮我|上次|之前的|^(?:把|将|去|给|让|请|这个|那个|上面|继续)|\b(?:remember|prefer|always|remind|save|create|set up|previous chat)\b/i.test(focus)) return
  // An old relative date cannot be recovered from a last-edited timestamp.
  if (/今天|今日|明天|[本上下这](?:周|个月|月)|\b(?:today|tomorrow|(?:this|last|next) (?:week|month))\b/i.test(focus) &&
      new Date(row.updated).toDateString() !== new Date(now).toDateString()) return
  const dated = /(?:19|20)\d{2}|\d{1,2}\s*[年月日]|[去前]年|\b(?:last|previous)\b/i.test(focus)
  const current = !dated && /最新|实时|当前|现在|汇率|报价|(?:换|等于|折合|兑换)(?:成)?多少|\b(?:latest|current|now|exchange rate|live price)\b/i.test(focus)
  const question = !!full || /如何|为什么|怎么|什么|多少|哪些|[吗呢]$|^(?:what|why|how|when|where|which)\b/i.test(focus)
  const lookup = !!full || focus !== request || current || tail.some(s => s.trim())
  if (!web && lookup) return
  // Preserve the language of complete questions. A translated wrapper around
  // a sentence can change its meaning, especially quantities and time ranges.
  const han = /\p{Script=Han}/u.test(focus)
  const english = !han && /[a-z]/i.test(focus)
  const choices: Copy = question ? [
    (current && !/^(?:截至|今天|当前|现在|目前)/.test(focus) ? '截至' + stamp + '，' : '') +
      focus + '？' + (lookup ? '附上来源' : '请简要回答'),
    focus + '? ' + (lookup ? 'Cite sources.' : 'Explain briefly.'),
  ] : lookup ? [
    '查一下' + focus + '，附上来源',
    'Find sources for “' + focus + '” and summarize the findings' + (current ? ' as of ' + date : '') + '.',
  ] : [
    '用几句话介绍「' + title + '」',
    'Explain the main points of “' + title + '” in plain language.',
  ]
  const sameLanguage = (copy: Copy): Copy => question && (han || english)
    ? [copy[han ? 0 : 1], copy[han ? 0 : 1]] : copy
  const followUp = lookup && question ? sameLanguage([
    '对照两个独立来源，看看对「' + focus + '」的回答是否一致',
    'Compare two independent sources on “' + focus + '?” and flag differences.',
  ]) : undefined
  return { id: row.id, updated: row.updated, title, prompt: sameLanguage(choices), followUp }
}

function phoneStarterContext(state: Phone, folder: string, chatOnly: boolean) {
  const group = folder ? state.groups?.find(g => g.id === folder) : undefined
  // An old memory snapshot can outlive its project in the directory.
  if (chatOnly || (folder && !group)) return {}
  const scope = JSON.stringify([state.profile, state.bot, folder])
  const { skills, recall } = state
  const book = skills && sameScope(skills.scope, scope) ? skills : undefined
  const memory = recall?.enabled && !recall.unavailable && sameScope(recall.scope, scope) &&
    recall.project === folder && Number.isSafeInteger(recall.generation) && recall.generation >= 0 ? recall : undefined
  return { group, book, memory }
}

function eligibleHistory(state: Phone, row: HistoryRow, folder: string, now: number) {
  return row.starterEligible === true && row.profile === state.profile && row.model === state.model &&
    !row.archived && row.bot === state.bot && row.folder === folder && row.id && row.id !== state.id &&
    Number.isSafeInteger(row.updated) && row.updated <= now && now - row.updated <= 14 * day
}

// The foldable's lower screen appears without opening the history drawer.
// Apply the same boundaries as the empty composer before picking four rows.
export function phoneTrayHistory(state: Phone, chatOnly: boolean, now = Date.now()) {
  const recent: HistoryRow[] = []
  if (!state.profile || state.prefs.homeSuggestions === '0' || state.readonly || chatOnly) return recent
  const folder = state.id ? state.history?.find(row => row.id === state.id)?.folder : state.draftGroup
  if (folder === undefined) return recent
  const { memory, book } = phoneStarterContext(state, folder, chatOnly)
  if (!memory || (state.skills && !book?.remember)) return recent
  for (const row of state.history ?? []) {
    if (eligibleHistory(state, row, folder, now)) recent.push(row)
    if (recent.length === 4) break
  }
  return recent
}

// A native refresh replaces these arrays even if moving a chat or removing
// its folder changes neither the chat timestamp nor the memory revision.
export function samePhoneStarterView(shown: Phone, latest: Phone) {
  return shown.id === latest.id && shown.profile === latest.profile && shown.bot === latest.bot &&
    shown.draftGroup === latest.draftGroup && shown.model === latest.model && shown.prefs === latest.prefs &&
    shown.history === latest.history && shown.groups === latest.groups && shown.recall === latest.recall &&
    shown.skills === latest.skills
}

function recentTopics(state: Phone, now: number, web: boolean, stamp: string, date: string) {
  const seen = new Set<string>()
  const recent: NonNullable<ReturnType<typeof revisit>>[] = []
  const valid = (row: HistoryRow) => eligibleHistory(state, row, state.draftGroup, now)
  for (const row of (state.history ?? []).filter(valid).sort((a, b) => b.updated - a.updated).slice(0, 48)) {
    const item = revisit(row, now, web, stamp, date)
    if (!item || seen.has(suggestionKey(item.title))) continue
    seen.add(suggestionKey(item.title))
    recent.push(item)
    if (recent.length === 3) break
  }
  return recent
}

// Keep the grounded questions in front even when a delayed light model
// returns three unrelated suggestions. Remote copy can fill unused slots.
export function starterList(seed: Pick<StarterSeed, 'local' | 'priority'>, remote?: string[]) {
  if (!remote?.length) return seed.local
  const seen = new Set<string>()
  const rows = [...seed.local.slice(0, seed.priority ?? 0), ...remote, ...seed.local]
  return rows.filter((item) => {
    const key = suggestionKey(item)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 3)
}

export function phoneStarters(state: Phone, zh: boolean, chatOnly = false, hour = new Date().getHours(), now = Date.now()) {
  const { profile, bot, draftGroup, prefs, endpoint } = state
  // The composer suppresses suggestions while recording. voiceActive only
  // reports the default assistant selection, which can remain true all day.
  if (prefs.homeSuggestions === '0' || !profile || state.id || state.active || state.readonly || state.device.background ||
      (endpoint === 'device' && !state.modelInstalled)) return
  const { group, book, memory } = phoneStarterContext(state, draftGroup, chatOnly)
  const web = !chatOnly && !!endpoint && endpoint !== 'device' && !book?.disabled.includes('research')
  const ranked = mobileTopics(book, {
    web,
    controls: !chatOnly && state.device.controlsLive,
    chatOnly,
  })
  if (memory) {
    ranked.habits()
    for (const item of memory.items) {
      if (!item.explicit) continue
      if (item.key === 'compare') ranked.add('compare', 6)
      if (item.key === 'steps') ranked.add('plan', 6)
      if (item.key === 'code') ranked.add('code', 6)
      if (item.key === 'units') ranked.add('calculate', 6)
    }
  }
  const topics = ranked.topics().slice(0, 6)
  const preferences = new Map(memory?.items.filter((item) => item.explicit).map((item) => [item.key, item.value]))
  const { copy, stamp, date, period, when } = phoneCopy(now, hour, preferences)
  const result = ranked.local(zh, hour, copy)
  if (!memory) return result
  const project = subject(group?.name)
  const recent = !state.skills || book?.remember ? recentTopics(state, now, web, stamp, date) : []
  const notes = memory.notes.filter((n) => Number.isSafeInteger(n.at) && n.at <= now && now - n.at <= 30 * day)
    .sort((a, b) => b.at - a.at).slice(0, 8)
  const labels = new Set<string>()
  const local: string[] = []
  const add = (name: string, copy: Copy) => {
    const key = suggestionKey(name).replace(/\s/g, '')
    if (!key || labels.has(key) || local.length >= 3) return
    labels.add(key)
    local.push(copy[zh ? 0 : 1])
  }
  const latest = recent[0]
  if (project) add(project, [
    '「' + project + '」' + period + '最值得推进哪一步？' + (preferences.get('steps') === 'list' ? '分点列出做法' : '先问我当前进度'),
    'Help me choose one step for “' + project + '” ' + when + '. Ask about progress first.',
  ])
  if (latest) add(latest.title, latest.prompt)
  // A duplicate note must not consume a slot. Give one distinct heading
  // priority, then mix in recent questions before drawing from more notes.
  const headings = notes.map(note => note.topic && privateOrCommand(note.topic) ? undefined : subject(note.title))
    .filter((title): title is string => !!title)
  const addHeading = (title: string) => add(title, [
      '我之前在「' + title + '」里记下了哪些要点？',
      'What did I note down about “' + title + '”?',
    ])
  const before = local.length
  for (const title of headings) {
    addHeading(title)
    if (local.length > before) break
  }
  for (const row of recent.slice(1)) {
    if (latest.updated - row.updated > 3 * day) break
    add(row.title, row.prompt)
  }
  for (const title of headings) addHeading(title)
  for (const row of recent.slice(1)) add(row.title, row.prompt)
  if (local.length) {
    // Prefer an independent check when there is only one known question.
    // Never let a follow-up displace another project, topic or saved heading.
    if (local.length === 1 && latest?.followUp && !project && !book?.disabled.includes('compare')) {
      const next = latest.followUp[zh ? 0 : 1]
      if (safeSuggestion(next)) local.push(next)
    }
    result.priority = local.length
    // Only recurring, self-contained device queries have an actual target
    // here. Using a reader or a table doesn't imply an interest in lessons
    // about reading or time management. Keep those examples for cold starts.
    const other = topics.filter(topic => topic === 'clock' || topic === 'files').map(topic => copy[topic][zh ? 0 : 1])
    result.local = [...new Set([...local, ...other])].slice(0, 3)
  } else if (topics.length) result.priority = 1
  const online = local.length < 3 && prefs.onlineSuggestions === '1' && endpoint && endpoint !== 'device' && prefs.lightProfile !== 'off' &&
    !requiresReview(prefs.approval, true, false)
  const revision = JSON.stringify([memory.generation, book?.revision, recent.map(({ id, updated }) => [id, updated]),
    prefs.lightProfile, prefs.approval, state.model, endpoint, web, state.device.controlsLive, state.device.systemDisplay])
  if (group && !bot && recent.length) {
    // Even after an explicit project grant the model gets closed categories
    // only. Names, instructions, memory and resume links stay in this view.
    const grant = online && topics.length ? makeProjectSeed(
      ['device-v2', profile, group.id], group.kind, zh ? '本机项目' : 'Local project',
      topics.slice(0, 3).map((title) => ({ title })), [], zh,
    ) : undefined
    result.project = {
      scope: grant?.scope ?? '', input: grant?.input ?? '',
      phone: {
        local: result.local, priority: result.priority ?? 0, revision,
        request: grant ? JSON.stringify({
          lang: zh ? 'zh' : 'en', kind: group.kind, topics: topics.slice(0, 3),
          memoryScope: memory.scope, generation: memory.generation,
        }) : '',
      },
      links: recent.map(({ id, title }) => ({ id, title })),
    }
  }
  if (!draftGroup && online && topics.length) {
    const input = JSON.stringify({ lang: zh ? 'zh' : 'en', topics, memoryScope: memory.scope, generation: memory.generation })
    const key = JSON.stringify([input, revision])
    result.request = { key, input }
  }
  return result
}

// The destination and memory revision are local cache guards only. The
// native operation receives a separate, closed language/topics payload.
function appleStarterTarget(p: AppleProfile) {
  if (p.support !== 'rust' || p.enabled !== 'yes' || !p.revision || !p.base || !p.model || !p.chatId ||
      p.lightOff === 'yes' || typeof p.lightId !== 'string' || p.lightId === 'off' ||
      (p.lightId ? !p.light || !p.lightBase : p.light || p.lightBase) ||
      (p.planningMode !== 'v2' && isLuna(p.light || p.model))) return
  return JSON.stringify([p.revision, p.chatId, p.lightId, modelScope(p), p.lightBase, p.light])
}

export function matchesAppleStarter(p: AppleProfile, key: string, input: string) {
  const target = appleStarterTarget(p)
  if (!target) return false
  try {
    const saved: unknown = JSON.parse(key)
    return Array.isArray(saved) && saved.length === 5 && saved[0] === target && saved[1] === input &&
      typeof saved[2] === 'string' && Number.isSafeInteger(saved[3]) && saved[3] > 0 &&
      (saved[4] === 'sensitive' || saved[4] === 'full')
  } catch {
    return false
  }
}

export function appleStarters(
  scope: string, book: SkillBook, threads: AppleThread[], bot: string, folder: string | undefined,
  zh: boolean, reminders = false, hour = new Date().getHours(),
  model?: { profile: AppleProfile; approval: ApplePrefs['approval'] },
) {
  // The Apple skill book is shared across folders. Use matching threads'
  // verified procedure IDs, never an imported chat, file name or private action.
  const matching = book.scope === scope && (!model || scope === JSON.stringify([modelScope(model.profile), bot]))
    ? book : undefined
  const ranked = mobileTopics(matching, { reminders })
  if (matching?.remember) {
    for (const row of threads.slice(0, 48)) {
      if (row.copied || row.bot !== bot || row.folder !== folder) continue
      for (const turn of row.turns.slice(-4)) {
        if (turn.scope !== scope || turn.imported || turn.privateResult || turn.shortcut || turn.habitExcluded ||
            turn.localRuns || (turn.skill && matching.disabled.includes(turn.skill.id))) continue
        // Older local-only callers can still use completed steps. Never
        // revive a cleared or unrecorded procedure for the online path.
        if (model && !appleHabit(matching, turn)) continue
        if (turn.procedure?.length) ranked.steps(turn.procedure.join('|'), 6)
        if (turn.applied.some((action) => action.kind === 'event')) ranked.add('plan', 6)
        if (reminders && turn.applied.some((action) => action.kind === 'reminder')) ranked.add('organize', 6)
      }
    }
  }
  const topics = ranked.topics().slice(0, 6)
  const result = ranked.local(zh, hour)
  if (!model || !topics.length || !matching?.remember || folder !== undefined ||
      !Number.isSafeInteger(matching.revision) || matching.revision < 1 ||
      requiresReview(model.approval, true, false)) return result
  const target = appleStarterTarget(model.profile)
  if (!target) return result
  const input = JSON.stringify({ lang: zh ? 'zh' : 'en', topics })
  result.request = { key: JSON.stringify([target, input, bot, matching.revision, model.approval]), input }
  return result
}

type Workspace = { group?: string; set?: boolean; bot?: string; agent?: string; current?: string }
export function desktopStarters(host: Host, target: Workspace, zh: boolean): StarterSeed | undefined {
  const { group, set, bot, agent } = target
  if (host.status !== 'online' || !host.writable || host.directoryReady === false) return
  if (group && !(set ? host.sets : host.projects).some((g) => g.id === group)) return
  const assistant = bot && host.bots.find((b) => b.id === bot)
  if (bot && (!assistant || assistant.paused)) return
  // No remote call, no titles, no previews and no message bodies. Recompute
  // from the selected host; a matching local ID on another PC is irrelevant.
  const visible = desktopThreadFilter(host, bot)
  const selectedAgent = formatAgentName(agent || (assistant ? assistant.agent : undefined))
  const recent = host.threads.filter((row) => {
    if (row.id === target.current || !visible(row)) return false
    if (set ? row.setId !== group : row.setId || (row.projectId || '') !== (group || '')) return false
    const chat = host.chats[row.id]
    const listed = formatAgentName(row.agent)
    const loaded = formatAgentName(chat?.agentId || chat?.agent)
    if (listed && loaded && listed !== loaded) return false
    return (listed || loaded) === selectedAgent
  }).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8)
  // Bot counts cover all of its workspaces. Inside a project or set we can
  // only use the state of conversations belonging to the selected group.
  const totals = !group && assistant && (!assistant.agent || formatAgentName(assistant.agent) === selectedAgent)
    ? assistant : undefined
  const local: string[] = []
  const offer = ([cn, en]: Copy) => local.push(zh ? cn : en)
  if (recent.some((r) => r.status === 'failed')) {
    offer(['上次失败的步骤，怎样才能先验证原因？', 'How can I check why the last failed step went wrong?'])
  }
  if (recent.some((r) => host.chats[r.id]?.todos?.some((item) =>
    item.status === 'pending' || item.status === 'in_progress'))) {
    offer(['帮我找出待办中要优先解决的依赖', 'Which dependencies should I resolve first in the open tasks?'])
  }
  if (recent.some((r) => r.status === 'running' || host.chats[r.id]?.runId) || totals?.runningCount) {
    offer(['当前工作还在进行，哪些检查可以先准备？', 'What checks can I prepare while work is still running?'])
  }
  if (assistant) {
    const pending = host.inboxReady !== false && host.pending?.some((item) =>
      (!item.ownerKey || item.ownerKey === host.key) && recent.some((r) => r.id === item.conversationId))
    if (pending || totals?.needsYouCount) offer(['整理需要我决定的事项，列出各自的取舍', 'List the decisions I need to make and the trade-offs.'])
    if (recent.length) offer(['总结最近的工作进展和下一步', 'Summarize recent progress and next steps.'])
    offer(['你能帮我处理哪些具体任务？', 'What specific tasks can you help with?'])
    offer(prompts.organize)
    offer(prompts.write)
  } else if (formatAgentName(agent) === formatAgentName('chat') || !group) {
    if (recent.length) offer(['根据这些进展，帮我准备一份简短周报', 'Draft a short weekly update from these notes.'])
    offer(prompts.plan)
    offer(prompts.compare)
    offer(prompts.read)
  } else if (set) {
    if (recent.length) offer(['比较各项目近期变化，标出需要协调的地方', 'Compare recent changes and flag work that needs coordination.'])
    offer(['帮我梳理这些项目之间的关系', 'Explain how these projects fit together.'])
    offer(['跨项目的工作按什么顺序做更合适？', 'In what order should I tackle work across these projects?'])
    offer(['哪些检查可以在这些项目间复用？', 'Which checks can be shared across these projects?'])
  } else {
    if (recent.length) offer(['最近的改动会影响哪些功能？', 'Which features could the recent changes affect?'])
    if (recent.some((row) => row.unread)) offer(['整理最近的决定和需要确认的地方', 'Recap recent decisions and open questions.'])
    offer(['这个项目的主要功能和入口在哪里？', 'Walk me through this project’s main features and entry points.'])
    offer(['在这台电脑上怎么运行和测试项目？', 'How do I run and test this project on this computer?'])
    offer(['帮我找出项目里缺少测试的关键流程', 'Which critical flows in this project lack tests?'])
  }
  return { local: local.slice(0, 3) }
}

export function readStarters(raw: unknown, zh: boolean) {
  if (!raw || typeof raw !== 'object' || !('actions' in raw) || Object.keys(raw).length !== 1) return
  const { actions } = raw
  if (!Array.isArray(actions) || actions.length !== 3 || !actions.every(safeSuggestion)) return
  const copy = actions.map((s) => s.trim())
  if (copy.some((s) => s.length < 5 || s.length > 96 || !suggestionKey(s) ||
      (zh ? !/[\u3400-\u9fff]/.test(s) : !/[a-z]/i.test(s) || /[\u3400-\u9fff]/.test(s)))) return
  if (new Set(copy.map(suggestionKey)).size !== 3) return
  return copy
}

// One volatile entry. A failed call cools down for a minute. Replacing or
// clearing the entry invalidates pending replies, including an A → B → A switch.
export class StarterSession {
  private entry?: { key: string; until: number; result: Promise<string[] | undefined> }
  private last = -Infinity
  constructor(private now = () => Date.now(), private minInterval = 0) {}
  clear() {
    this.entry = undefined
  }
  request(key: string, run: () => Promise<string[] | undefined>) {
    if (this.entry?.key === key && this.entry.until > this.now()) return this.entry.result
    // An edited memory or new conversation invalidates a stale result,
    // but cannot trigger a series of paid calls. Never reuse other scopes.
    if (this.now() - this.last < this.minInterval) {
      this.clear()
      return Promise.resolve(undefined)
    }
    const entry = { key, until: Infinity, result: Promise.resolve<string[] | undefined>(undefined) }
    this.entry = entry
    entry.result = Promise.resolve()
      .then(() => {
        if (this.entry !== entry) return
        this.last = this.now()
        return run()
      })
      .catch(() => undefined)
      .then((copy) => {
        if (this.entry !== entry) return
        entry.until = this.now() + (copy ? 600000 : 60000)
        return copy
      })
    return entry.result
  }
}
