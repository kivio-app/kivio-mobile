import type {
  Agent,
  Answers,
  BotGroup,
  BotItem,
  BotPage,
  Chat,
  Collaboration,
  CompactionMarker,
  Connector,
  Create,
  FileEntry,
  FileLocation,
  FileResult,
  GroupInput,
  Host,
  Memory,
  Message,
  Mobile,
  Pending,
  Purpose,
  State,
  Task,
  TaskRun,
  Thread,
  Upload,
  Usage,
} from './types'
import { devices, sameDevice } from './devices'
import { orderThreads } from './directory'

export const DEMO_HOST_MAC = 'demo-macbook-pro'
export const DEMO_HOST_MAC_LINK = 'demo-macbook-pro-link'
export const DEMO_HOST_GPU = 'demo-gpu-workstation'
export const DEMO_CONV_MAIN = 'demo-conv-nsh-rebuild'
export const DEMO_CONV_BOT_XIAOD = 'demo-conv-bot-xiaod-home'
export const DEMO_CONV_BOT_RADAR = 'demo-conv-bot-radar-home'
export const DEMO_CONV_BOT_XIAOBAI = 'demo-conv-bot-xiaobai-home'
export const DEMO_CONV_GPU_BENCH = 'demo-conv-gpu-bench'

export interface DemoOptions {
  /** Milliseconds between streaming chunks in Demo Mode (default 24ms). */
  streamIntervalMs?: number
}

export interface DemoEngine extends Mobile {
  reset(): void
  dispose(): void
  getState(): State
}

const DEMO_WORKING_DIFF = [
  'diff --git a/nsh/src/core/chat.ts b/nsh/src/core/chat.ts',
  'index 84a1c2e..f39b014 100644',
  '--- a/nsh/src/core/chat.ts',
  '+++ b/nsh/src/core/chat.ts',
  '@@ -300,7 +300,10 @@ export function readWindow(raw: unknown, conversationId: string): Window {',
  '   const ctxState = record(c.context_state ?? c.contextState)',
  '     ? ((c.context_state ?? c.contextState) as Row)',
  '     : undefined',
  '-  const compactions = parseCompactions(ctxState)',
  '+  const compactions = parseTimelineBoundaries(ctxState)',
  '+  const todos = parseTodos(c.agent_todo_state ?? c.agentTodoState ?? c.todo_state)',
  '+  const plan = parsePlan(c.agent_plan_state ?? c.agentPlanState ?? c.plan_state)',
  '+  const goal = parseGoal(c.goal_state ?? c.goalState)',
  '   const contextUsage = parseContextUsage(ctxState)',
  '   return {',
  '     runs: new Map(),',
  'diff --git a/nsh/src/core/mobile.ts b/nsh/src/core/mobile.ts',
  'new file mode 100644',
  'index 0000000..c18a902',
  '--- /dev/null',
  '+++ b/nsh/src/core/mobile.ts',
  '@@ -0,0 +1,11 @@',
  "+import { computed, signal } from 'nsh'",
  "+import type { State } from './types'",
  '+',
  '+export function createMobileStore() {',
  '+  const stateSignal = signal<State>({ ready: false, hosts: [], account: null })',
  '+  const hosts = computed(() => stateSignal().hosts)',
  '+  const totalPendingCount = computed(() =>',
  '+    stateSignal().hosts.reduce((acc, h) => acc + h.pending.length, 0),',
  '+  )',
  '+  return { stateSignal, hosts, totalPendingCount }',
  '+}',
].join('\n')

const DEMO_TURN_DIFF = [
  'diff --git a/nsh/src/core/cache.ts b/nsh/src/core/cache.ts',
  'index 112ab40..90df44e 100644',
  '--- a/nsh/src/core/cache.ts',
  '+++ b/nsh/src/core/cache.ts',
  '@@ -164,6 +164,13 @@ function validate(value: unknown, key: string, environmentId: string) {',
  '   for (const r of rows(cache.pending)) {',
  '     id(r.conversationId)',
  '   }',
  '+  if (cache.schema === 2) {',
  '+    check(Array.isArray(cache.chatIds))',
  '+    const seen = new Set<string>()',
  '+    for (const cid of cache.chatIds) check(!seen.has(id(cid)) && seen.add(id(cid)))',
  '+    cache.chats = {}',
  '+  } else {',
  '     for (const [cid, r] of Object.entries(object(cache.chats))) {',
  '       validateChatEntry(cid, r)',
  '     }',
  '+  }',
].join('\n')

const DEMO_FILES: Record<string, string> = {
  'README.md': [
    '# Kivio Mobile (NSH Edition)',
    '',
    'Native Shell (NSH 0.10.0) rebuild of Kivio Mobile with fine-grained Signals, Rust DPoP transport, and zero-flicker streaming Markdown.',
    '',
    '## Quick Commands',
    '- `cd nsh && nsh check` — Type-check Rust & TypeScript',
    '- `cd nsh && nsh test` — Run headless test suite',
  ].join('\n'),
  'nsh/nsh.json': JSON.stringify(
    {
      name: 'Kivio',
      id: 'app.kivio.mobile',
      version: '1.0.0',
      build: 42,
      schemes: ['kiviomobile', 'kivio'],
      dependencies: { 'kivio-native': { path: 'ext/kivio-native' } },
    },
    null,
    2,
  ),
  'nsh/src/core/chat.ts': [
    '// Desktop Kivio v4.0.9+ Chat Protocol & Window Engine',
    'export function readWindow(raw: unknown, conversationId: string) {',
    '  // Supports snake_case & camelCase payloads, compaction_boundaries + clear_boundaries',
    '  return { conversationId }',
    '}',
  ].join('\n'),
  'nsh/src/core/mobile.ts': [
    '// Fine-grained NSH Signals reactive store',
    "import { computed, signal } from 'nsh'",
    'export const demoMode = signal(false)',
  ].join('\n'),
  'nsh/ext/kivio-native/src/lib.rs': [
    'use nsh_core::prelude::*;',
    '',
    '#[native_module("kivio-native")]',
    'fn native(registry: &mut Registry) {',
    '    registry.module::<KivioTransport>();',
    '}',
  ].join('\n'),
}

const DEMO_COMMITS = [
  {
    hash: 'f39b014a8c',
    shortHash: 'f39b014',
    subject: 'feat(core): port Signals store and schema-2 partitioned cache',
    author: 'Kivio Agent',
    date: new Date(Date.now() - 18 * 60_000).toISOString(),
    filesChanged: 6,
    additions: 412,
    deletions: 48,
  },
  {
    hash: '90df44e12b',
    shortHash: '90df44e',
    subject: 'feat(chat): support snake_case agent_todo_state and compaction_updated error',
    author: 'Kivio Agent',
    date: new Date(Date.now() - 95 * 60_000).toISOString(),
    filesChanged: 3,
    additions: 184,
    deletions: 21,
  },
  {
    hash: '4c71d09f01',
    shortHash: '4c71d09',
    subject: 'feat(transport): add ES256 DPoP signer and LAN mDNS discovery',
    author: 'zmair',
    date: new Date(Date.now() - 4 * 3600_000).toISOString(),
    filesChanged: 5,
    additions: 630,
    deletions: 12,
  },
  {
    hash: '112ab409ef',
    shortHash: '112ab40',
    subject: 'chore: scaffold NSH 0.10.0 workspace and design tokens',
    author: 'zmair',
    date: new Date(Date.now() - 22 * 3600_000).toISOString(),
    filesChanged: 9,
    additions: 920,
    deletions: 0,
  },
]

const DEMO_BRANCHES = [
  {
    name: 'feat/nsh-rebuild',
    current: true,
    upstream: 'origin/feat/nsh-rebuild',
    ahead: 3,
    behind: 0,
    isDefault: false,
  },
  {
    name: 'main',
    current: false,
    upstream: 'origin/main',
    ahead: 0,
    behind: 0,
    isDefault: true,
  },
  {
    name: 'release/v4.1',
    current: false,
    upstream: 'origin/release/v4.1',
    ahead: 0,
    behind: 2,
    isDefault: false,
  },
]

const DEMO_AGENTS: Agent[] = [
  {
    id: 'builtin',
    name: 'Kivio Agent',
    models: [
      { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', providerId: 'anthropic', providerName: 'Anthropic' },
      { id: 'gpt-5.2', name: 'GPT-5.2', providerId: 'openai', providerName: 'OpenAI' },
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', providerId: 'google', providerName: 'Google' },
    ],
  },
  {
    id: 'chat',
    name: 'Kivio Chat',
    models: [
      { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', providerId: 'anthropic', providerName: 'Anthropic' },
      { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', providerId: 'google', providerName: 'Google' },
    ],
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    models: [
      { id: 'claude-opus-4-5', name: 'Claude Opus 4.5', providerId: 'anthropic', providerName: 'Anthropic' },
      { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', providerId: 'anthropic', providerName: 'Anthropic' },
    ],
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    models: [
      { id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex', providerId: 'openai', providerName: 'OpenAI' },
      { id: 'o4-mini', name: 'o4-mini', providerId: 'openai', providerName: 'OpenAI' },
    ],
  },
]

const DEMO_BOT_PAGES_HTML: Record<string, string> = {
  'page-nsh-perf': `<!doctype html>
<html><head><meta charset="utf-8"><style>
body{font-family:-apple-system,sans-serif;background:#fcfbf9;color:#1c1c1e;padding:20px;margin:0}
.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
.card{background:#fff;border:1px solid #e6e4df;border-radius:16px;padding:14px}
.k{font-size:12px;color:#63636b}.v{font-size:24px;font-weight:700;color:#2457d6;margin-top:4px}
</style></head><body>
<h2>NSH 0.10.0 运行性能看板</h2>
<div class="grid">
  <div class="card"><div class="k">首屏渲染</div><div class="v">38 ms</div></div>
  <div class="card"><div class="k">流式 Markdown 帧率</div><div class="v">120 fps</div></div>
  <div class="card"><div class="k">Signals 细粒度更新</div><div class="v">0.4 ms</div></div>
  <div class="card"><div class="k">Schema v2 缓存命中</div><div class="v">99.2%</div></div>
</div>
</body></html>`,
  'page-ai-brief': `<!doctype html>
<html><head><meta charset="utf-8"><style>
body{font-family:-apple-system,sans-serif;background:#fcfbf9;color:#1c1c1e;padding:20px;margin:0}
h2{margin:0 0 12px}li{margin-bottom:8px;line-height:1.5}
</style></head><body>
<h2>每日 AI 雷达简报</h2>
<ul>
  <li><strong>Native Shell 0.10</strong>：QuickJS + Rust 原生组件实现零桥接开销。</li>
  <li><strong>端侧 Agent 协同</strong>：多机 DPoP 零信任直连 + 离线幂等回执。</li>
  <li><strong>上下文智能压缩</strong>：保留文件变更账本与关键决策边界。</li>
</ul>
</body></html>`,
  'page-gpu-monitor': `<!doctype html>
<html><head><meta charset="utf-8"><style>
body{font-family:-apple-system,sans-serif;background:#0c0c0e;color:#f2f2f5;padding:20px;margin:0}
.bar{height:8px;border-radius:99px;background:#27272f;overflow:hidden;margin:6px 0 14px}
.fill{height:100%;background:#6fdca3}
</style></head><body>
<h2>GPU Workstation 实时负载</h2>
<div>GPU 0 · RTX 5090 (68% · 21.4 / 32 GB)</div>
<div class="bar"><div class="fill" style="width:68%"></div></div>
<div>GPU 1 · RTX 5090 (42% · 13.8 / 32 GB)</div>
<div class="bar"><div class="fill" style="width:42%"></div></div>
</body></html>`,
}

function buildInitialData() {
  const now = Date.now()
  const mins = (n: number) => now - n * 60_000

  const mainMessages: Message[] = [
    {
      id: 'demo-msg-1',
      role: 'user',
      content:
        '请帮我完成 @nsh/src/core/chat.ts 的 Desktop v4.0.9+ 协议兼容，并跑一下 `/review` 确认 Schema-2 分片缓存没有回退。',
      createdAt: mins(24),
      attachments: [
        { name: 'chatProtocol.ts', path: 'nsh/src/core/chatProtocol.ts', mimeType: 'text/typescript' },
        { name: 'architecture-notes.md', path: 'memory://architecture-notes.md', mimeType: 'text/markdown' },
      ],
    },
    {
      id: 'demo-msg-2',
      role: 'assistant',
      createdAt: mins(21),
      reasoning:
        '检查 Desktop v4.0.9+ 字段变更：1) `agent_todo_state` / `agent_plan_state` / `goal_state` 存在 snake_case 与 camelCase 混用；2) `context_state` 新增 `clear_boundaries`；3) `compaction_updated` 支持 `error` 字段。同时需要验证 `cache.ts` schema=2 逐会话分片写入不会在损坏单条会话时拖垮其他缓存。',
      content: [
        '已完成 **Desktop v4.0.9+ 协议兼容** 与 **Schema-2 分片缓存** 改造，核心改动如下：',
        '',
        '### 1. 窗口与事件解码 (`nsh/src/core/chat.ts:L290-L355`)',
        '- `readWindow` 同时兼容 `snake_case` 与 `camelCase`（`agent_todo_state`、`agent_plan_state`、`goal_state`、`runtime_locked`）。',
        '- `parseTimelineBoundaries` 合并 `compaction_boundaries` 与 `clear_boundaries` 供时间线渲染 `CompactionDivider`。',
        '- `applyEvent` 处理 `compaction_updated` 中的 `error` 字段并在下一次压缩开始或完成后自动清除。',
        '',
        '```typescript',
        'const compactions = parseTimelineBoundaries(ctxState)',
        'const runtimeLocked = c.runtime_locked === true || c.runtimeLocked === true',
        '```',
        '',
        '### 2. Schema-2 分片缓存对比',
        '| 特性 | Schema v1 | Schema v2 |',
        '| --- | --- | --- |',
        '| 存储结构 | 单文件全量写入 | Shell 索引 + 每会话独立文件 |',
        '| 增量更新 | 否 | 仅写入脏会话引用 |',
        '| 坏块隔离 | 全量失效 | 单会话校验与独立清理 |',
        '',
        '需要你批准运行 `cargo test` 来验证 Rust DPoP 传输层的端到端测试。',
      ].join('\n'),
      tools: [
        {
          id: 'demo-tool-1',
          name: 'read_file',
          status: 'completed',
          arguments: '{"path":"nsh/src/core/chat.ts","startLine":280,"endLine":360}',
          output: 'Read 80 lines from nsh/src/core/chat.ts (snake_case fields verified)',
        },
        {
          id: 'demo-tool-2',
          name: 'edit_file',
          status: 'completed',
          arguments: '{"path":"nsh/src/core/chat.ts","summary":"Add parseTimelineBoundaries & error handling"}',
          output: 'Applied 3 hunks to nsh/src/core/chat.ts (+42 -8)',
        },
        {
          id: 'demo-tool-3',
          name: 'render_html_card',
          status: 'completed',
          arguments: '{"title":"Cache Benchmark"}',
          output: 'Rendered interactive cache comparison card',
          htmlRender: {
            attachmentId: 'htmlrender-11223344-5566-7788-99aa-bbccddeeff00',
            title: 'Cache Benchmark',
            height: 280,
          },
        },
      ],
      diffId: 'diff-turn-1',
    },
  ]

  const mainChat: Chat = {
    id: DEMO_CONV_MAIN,
    title: 'NSH 0.10 核心引擎与协议迁移',
    messages: mainMessages,
    hasMore: true,
    agent: 'Kivio Agent',
    agentId: 'builtin',
    model: 'claude-sonnet-4-5',
    providerId: 'anthropic',
    reasoningEffort: 'high',
    cwd: '/Users/demo/code/kivio-mobile',
    projectId: 'proj-kivio-mobile',
    revision: 7,
    updatedAt: mins(4),
    subagents: [
      {
        id: 'sub-verifier-1',
        currentTaskId: 'sub-verifier-1',
        name: 'Schema Verifier',
        status: 'completed',
        runtime: 'claude-code',
        model: 'claude-sonnet-4-5',
        threadId: 'demo-conv-subagent-1',
        parentMessageId: 'demo-msg-2',
        createdAt: mins(22),
        startedAt: mins(22),
        finishedAt: mins(21),
        activity: 'All 18 cache & chat protocol assertions passed',
        result: 'Verified `readWindow`, `applyEvent`, and Schema-2 cache isolation with zero regressions.',
        cancellable: false,
      },
    ],
    todos: [
      { id: 'td-1', content: '移植 decode.ts 与 shellReducer.ts', status: 'completed' },
      { id: 'td-2', content: '实现 chat.ts v4.0.9+ 协议兼容', status: 'completed' },
      { id: 'td-3', content: '接入 NSH Signals 细粒度状态库', status: 'in_progress' },
      { id: 'td-4', content: '执行 nsh check & nsh test 全量验证', status: 'pending' },
    ],
    plan: {
      mode: 'plan',
      status: 'approved',
      title: 'Kivio Mobile NSH Rebuild Plan',
      path: 'docs/nsh-parity-checklist.md',
      plan: [
        '## Phase 1 · Core Engine',
        '1. Port strict decoders, `shellReducer`, and `conversationPins`.',
        '2. Implement Schema-2 partitioned offline cache and idempotent outbox journal.',
        '3. Expose fine-grained NSH `signal` / `computed` hooks for screens.',
        '',
        '## Phase 2 · Verification',
        '- Headless `nsh test` coverage for live streaming, approvals, and redaction.',
      ].join('\n'),
      updatedAt: mins(19),
    },
    goal: {
      id: 'goal-nsh-core',
      objective: '实现 ≥90% 功能对齐的 Kivio NSH 响应式内核',
      status: 'active',
      progressSummary: '已完成核心协议与缓存层，正在收尾端到端测试。',
      criteria: [
        {
          id: 'gc-1',
          text: '支持 Desktop v4.0.9+ 全部对话与目录事件',
          verified: true,
          evidence: 'chat.ts & directory.ts verified against protocol v1',
        },
        {
          id: 'gc-2',
          text: '零明文凭据落盘与诊断日志脱敏',
          verified: true,
          evidence: 'isPlain & formatDiagnosticsReport strip tokens/URLs',
        },
        {
          id: 'gc-3',
          text: '离线 Demo 模式全链路交互可测',
          verified: false,
        },
      ],
      updatedAt: mins(10),
    },
    contextUsage: {
      usedTokens: 64200,
      contextWindowTokens: 200000,
      cacheReadTokens: 48100,
    },
    compactions: [
      {
        id: 'cmp-demo-1',
        kind: 'compaction',
        afterMessageId: 'demo-msg-1',
        beforeTokens: 118400,
        afterTokens: 29600,
        summary: '已压缩早期探索记录，保留协议字段映射、缓存分片策略与待执行验证项。',
        createdAt: mins(23),
      },
    ],
  }

  const xiaodChat: Chat = {
    id: DEMO_CONV_BOT_XIAOD,
    title: '小D · 主对话',
    botId: 'bot-xiaod',
    agent: 'Kivio Agent',
    agentId: 'builtin',
    model: 'claude-sonnet-4-5',
    revision: 4,
    hasMore: false,
    updatedAt: mins(6),
    subagents: [],
    messages: [
      {
        id: 'xiaod-msg-1',
        role: 'user',
        content: '帮我盯一下今晚的 TestFlight 构建，如果发现包体超 40MB 就提醒我。',
        createdAt: mins(35),
      },
      {
        id: 'xiaod-msg-2',
        role: 'assistant',
        content:
          '收到！我已经把包体检查加到 **事项 #12** 里了。当前预估包体 `36.4 MB`，在发布前我需要确认一个打包选项，请在下方卡片选择。',
        createdAt: mins(6),
      },
    ],
  }

  const radarChat: Chat = {
    id: DEMO_CONV_BOT_RADAR,
    title: '科技 AI 雷达 · 主对话',
    botId: 'bot-ai-radar',
    agent: 'Kivio Chat',
    agentId: 'chat',
    model: 'gemini-2.5-pro',
    revision: 2,
    hasMore: false,
    updatedAt: mins(48),
    subagents: [],
    messages: [
      {
        id: 'radar-msg-1',
        role: 'assistant',
        content:
          '今日 **科技 AI 雷达** 已更新 3 条重点动态，并生成了可视化简报页面《每日 AI 简报》，点击 Bot 详情中的「页面」可直接预览。',
        createdAt: mins(48),
      },
    ],
  }

  const xiaobaiChat: Chat = {
    id: DEMO_CONV_BOT_XIAOBAI,
    title: '小白 · 主对话',
    botId: 'bot-xiaobai',
    agent: 'Codex CLI',
    agentId: 'codex',
    model: 'gpt-5.2-codex',
    revision: 3,
    hasMore: false,
    updatedAt: mins(12),
    subagents: [],
    messages: [
      {
        id: 'xiaobai-msg-1',
        role: 'assistant',
        content: 'GPU Workstation 两张 RTX 5090 温度正常（58°C / 51°C），vLLM 路由吞吐稳定在 `1,420 tok/s`。',
        createdAt: mins(12),
      },
    ],
  }

  const gpuBenchChat: Chat = {
    id: DEMO_CONV_GPU_BENCH,
    title: 'vLLM Router 吞吐压测',
    projectId: 'proj-vllm-router',
    agent: 'Codex CLI',
    agentId: 'codex',
    model: 'gpt-5.2-codex',
    cwd: '/srv/work/vllm-router',
    revision: 3,
    hasMore: false,
    updatedAt: mins(1),
    runId: 'demo-run-gpu-live',
    statusNote: '正在收集 P99 延迟指标...',
    subagents: [],
    messages: [
      {
        id: 'gpu-msg-1',
        role: 'user',
        content: '用 64 并发跑一轮 KV-Cache 前缀复用基准测试，输出 P50/P99 延迟。',
        createdAt: mins(3),
      },
      {
        id: 'gpu-msg-2',
        role: 'assistant',
        streaming: true,
        reasoning: '正在通过 `wrk` + 自定义 SSE 客户端采集 64 并发下的 TTFT 与 TPOT...',
        content: '已启动 64 并发压测，当前已完成 **75%**，TTFT 中位数 `41 ms`，缓存命中率 `88.4%`。',
        createdAt: mins(1),
        tools: [
          {
            id: 'gpu-tool-1',
            name: 'bash',
            status: 'running',
            arguments: '{"command":"python scripts/bench_prefix_cache.py --concurrency 64"}',
            output: '[48/64] mean_ttft=41.2ms p99_ttft=89.5ms cache_hit=88.4%',
          },
        ],
      },
    ],
  }

  const pendingMac: Pending[] = [
    {
      ownerKey: DEMO_HOST_MAC,
      conversationId: DEMO_CONV_MAIN,
      interactionId: 'demo-approval-cargo-test',
      runId: 'demo-run-approval-1',
      kind: 'approval',
      createdAt: mins(2),
      title: 'bash',
      target: 'cargo test --manifest-path nsh/ext/kivio-native/Cargo.toml',
      details: '{"command":"cargo test --manifest-path nsh/ext/kivio-native/Cargo.toml","timeoutMs":60000}',
      toolCallId: 'tc-demo-cargo',
      source: 'builtin',
      sensitivity: 'medium',
    },
    {
      ownerKey: DEMO_HOST_MAC,
      conversationId: DEMO_CONV_BOT_XIAOD,
      interactionId: 'demo-question-release',
      runId: 'demo-run-question-1',
      kind: 'input',
      createdAt: mins(5),
      title: 'TestFlight 发布选项确认',
      questions: [
        {
          id: 'q-channel',
          prompt: '本次构建推送到哪个分发通道？',
          allowMultiple: false,
          allowCustom: true,
          required: true,
          options: [
            { id: 'internal', label: '内部测试组 (推荐)', description: '跳过 Apple 外测审核，5 分钟内可用' },
            { id: 'external', label: '外部 Beta 测试', description: '推送给全部 Beta 体验用户' },
          ],
        },
        {
          id: 'q-checks',
          prompt: '上传前需要额外执行哪些检查？',
          allowMultiple: true,
          allowCustom: false,
          options: [
            { id: 'size', label: '包体大小门禁 (< 40MB)', description: '超出阈值自动中止发布' },
            { id: 'symbols', label: '上传 dSYM 符号表', description: '便于崩溃堆栈还原' },
          ],
        },
      ],
    },
  ]

  const tasksMac: Task[] = [
    {
      ownerKey: DEMO_HOST_MAC,
      id: 'task-daily-audit',
      name: '每日晨间代码巡检',
      kind: 'schedule',
      enabled: true,
      trigger: '每天 09:00',
      conversationId: DEMO_CONV_MAIN,
      timeZone: 'Asia/Shanghai',
      nextRunAt: now + 14 * 3600_000,
      lastRunAt: mins(180),
      lastRunStatus: 'completed',
      daily: { hour: 9, minute: 0 },
    },
    {
      ownerKey: DEMO_HOST_MAC,
      id: 'task-pr-security',
      name: 'PR 变更自动安全审计',
      kind: 'automation',
      enabled: true,
      trigger: 'GitHub PR · opened / synchronize',
      timeZone: 'Asia/Shanghai',
      lastRunAt: mins(52),
      lastRunStatus: 'completed',
      botIds: ['bot-xiaod', 'bot-ai-radar'],
    },
  ]

  const macDirect: Host = {
    key: DEMO_HOST_MAC,
    environmentId: 'env-demo-macbook-pro',
    label: 'MacBook Pro',
    machine: 'Mac16,1 (M4 Pro)',
    os: 'macos',
    kind: 'direct',
    base: 'https://mbp.local.kivio',
    hostKeyId: 'p256:demo-macbook-pro-key',
    directoryReady: true,
    serverVersion: '4.1.0-demo',
    status: 'online',
    full: true,
    writable: true,
    canQueue: false,
    canStop: true,
    capabilities: {
      commandReceipts: true,
      commandStatusLookup: true,
      conditionalChatStop: true,
      conditionalChatConsent: true,
      conditionalAutomationCancel: true,
      attachmentUploads: true,
      botGroups: true,
      mobileCatalog: true,
      workspaceWatch: true,
    },
    lastSync: now,
    projects: [
      { id: 'proj-kivio-mobile', name: 'kivio-mobile', workspaceRoot: '/Users/demo/code/kivio-mobile' },
      { id: 'proj-kivio-desktop', name: 'kivio-desktop', workspaceRoot: '/Users/demo/code/kivio-desktop' },
    ],
    sets: [{ id: 'set-q2-release', name: 'Q2 架构与发布' }],
    bots: [
      {
        id: 'bot-xiaod',
        name: '小D',
        homeConversationId: DEMO_CONV_BOT_XIAOD,
        paused: false,
        avatar: '🤖',
        color: '#2f63d4',
        agent: 'Kivio Agent',
        preview: '当前预估包体 36.4 MB，请确认发布通道选项',
        updatedAt: mins(6),
        needsYouCount: 1,
      },
      {
        id: 'bot-ai-radar',
        name: '科技 AI 雷达',
        homeConversationId: DEMO_CONV_BOT_RADAR,
        paused: false,
        avatar: '📡',
        color: '#1b836a',
        agent: 'Kivio Chat',
        preview: '今日重点动态已整理完成，生成《每日 AI 简报》',
        updatedAt: mins(48),
        needsYouCount: 0,
      },
    ],
    threads: [
      {
        id: DEMO_CONV_MAIN,
        title: 'NSH 0.10 核心引擎与协议迁移',
        preview: '已完成 Desktop v4.0.9+ 协议兼容与 Schema-2 分片缓存改造',
        projectId: 'proj-kivio-mobile',
        agent: 'Kivio Agent',
        status: 'idle',
        updatedAt: mins(4),
        createdAt: mins(90),
        pinned: true,
        unread: true,
      },
      {
        id: 'demo-conv-desktop-dpop',
        title: 'Desktop DPoP 密钥固定核验',
        preview: '已对齐 p256 指纹与 XXXX-XXXX 核验码算法',
        projectId: 'proj-kivio-desktop',
        agent: 'Claude Code',
        status: 'idle',
        updatedAt: mins(72),
        createdAt: mins(300),
        pinned: false,
        unread: false,
      },
      {
        id: 'demo-conv-q2-roadmap',
        title: 'Q2 移动端与桌面端协同里程碑',
        preview: '整理了 Phase 2 验收矩阵与 90+ 分目标拆解',
        setId: 'set-q2-release',
        agent: 'Kivio Agent',
        status: 'idle',
        updatedAt: mins(140),
        createdAt: mins(600),
        pinned: false,
        unread: false,
      },
      {
        id: DEMO_CONV_BOT_XIAOD,
        title: '小D · 主对话',
        preview: '当前预估包体 36.4 MB，请确认发布通道选项',
        botId: 'bot-xiaod',
        agent: 'Kivio Agent',
        status: 'idle',
        updatedAt: mins(6),
        createdAt: mins(240),
        pinned: false,
        unread: true,
      },
      {
        id: DEMO_CONV_BOT_RADAR,
        title: '科技 AI 雷达 · 主对话',
        preview: '今日重点动态已整理完成，生成《每日 AI 简报》',
        botId: 'bot-ai-radar',
        agent: 'Kivio Chat',
        status: 'idle',
        updatedAt: mins(48),
        createdAt: mins(720),
        pinned: false,
        unread: false,
      },
    ],
    tasks: tasksMac,
    notices: [
      {
        id: 'notice-demo-1',
        conversationId: DEMO_CONV_MAIN,
        read: false,
        title: 'NSH 0.10 核心引擎与协议迁移 · 需要审批 cargo test',
        createdAt: mins(2),
        kind: 'approval',
        interactionId: 'demo-approval-cargo-test',
        runId: 'demo-run-approval-1',
      },
      {
        id: 'notice-demo-2',
        conversationId: DEMO_CONV_BOT_XIAOD,
        read: false,
        title: '小D 正在等待你的确认：TestFlight 发布选项',
        createdAt: mins(5),
        kind: 'question',
        interactionId: 'demo-question-release',
        runId: 'demo-run-question-1',
      },
      {
        id: 'notice-demo-3',
        conversationId: 'demo-conv-desktop-dpop',
        read: true,
        title: 'Desktop DPoP 密钥固定核验已完成',
        createdAt: mins(70),
        kind: 'completed',
      },
    ],
    unread: 2,
    notificationsEnabled: true,
    inboxReady: true,
    taskListChecked: true,
    lastInboxSync: now,
    hasOlder: false,
    pending: pendingMac,
    chats: {
      [DEMO_CONV_MAIN]: mainChat,
      [DEMO_CONV_BOT_XIAOD]: xiaodChat,
      [DEMO_CONV_BOT_RADAR]: radarChat,
    },
    drafts: {},
    uploads: {},
    deliveries: [],
  }

  // Secondary Link route to the same MacBook Pro (enables DeviceDetails route switcher demo!)
  const macLink: Host = {
    ...macDirect,
    key: DEMO_HOST_MAC_LINK,
    kind: 'link',
    base: 'https://link.kivio-desktop.xyz/t/env-demo-macbook-pro',
    pending: pendingMac.map((p) => ({ ...p, ownerKey: DEMO_HOST_MAC_LINK })),
    tasks: tasksMac.map((t) => ({ ...t, ownerKey: DEMO_HOST_MAC_LINK })),
  }

  const gpuHost: Host = {
    key: DEMO_HOST_GPU,
    environmentId: 'env-demo-gpu-workstation',
    label: 'GPU Workstation',
    machine: 'Ubuntu 24.04 · 2× RTX 5090',
    os: 'linux',
    kind: 'link',
    base: 'https://link.kivio-desktop.xyz/t/env-demo-gpu-workstation',
    hostKeyId: 'p256:demo-gpu-workstation-key',
    directoryReady: true,
    serverVersion: '4.1.0-demo',
    status: 'online',
    full: true,
    writable: true,
    canQueue: false,
    canStop: true,
    capabilities: {
      commandReceipts: true,
      commandStatusLookup: true,
      conditionalChatStop: true,
      conditionalChatConsent: true,
      conditionalAutomationCancel: true,
      attachmentUploads: true,
      botGroups: true,
      mobileCatalog: true,
      workspaceWatch: true,
    },
    lastSync: now,
    projects: [{ id: 'proj-vllm-router', name: 'vllm-router', workspaceRoot: '/srv/work/vllm-router' }],
    sets: [],
    bots: [
      {
        id: 'bot-xiaobai',
        name: '小白',
        homeConversationId: DEMO_CONV_BOT_XIAOBAI,
        paused: false,
        avatar: '⚡',
        color: '#6d58c9',
        agent: 'Codex CLI',
        preview: '两张 RTX 5090 温度正常，vLLM 路由吞吐稳定',
        updatedAt: mins(12),
        needsYouCount: 0,
      },
    ],
    threads: [
      {
        id: DEMO_CONV_GPU_BENCH,
        title: 'vLLM Router 吞吐压测',
        preview: '已启动 64 并发压测，TTFT 中位数 41 ms',
        projectId: 'proj-vllm-router',
        agent: 'Codex CLI',
        status: 'running',
        updatedAt: mins(1),
        createdAt: mins(15),
        pinned: false,
        unread: true,
      },
      {
        id: DEMO_CONV_BOT_XIAOBAI,
        title: '小白 · 主对话',
        preview: '两张 RTX 5090 温度正常，vLLM 路由吞吐稳定',
        botId: 'bot-xiaobai',
        agent: 'Codex CLI',
        status: 'idle',
        updatedAt: mins(12),
        createdAt: mins(480),
        pinned: false,
        unread: false,
      },
    ],
    tasks: [],
    notices: [
      {
        id: 'notice-gpu-1',
        conversationId: DEMO_CONV_GPU_BENCH,
        read: false,
        title: 'vLLM Router 64 并发压测正在运行中',
        createdAt: mins(1),
        kind: 'completed',
      },
    ],
    unread: 1,
    notificationsEnabled: true,
    inboxReady: true,
    taskListChecked: true,
    lastInboxSync: now,
    hasOlder: false,
    pending: [],
    chats: {
      [DEMO_CONV_GPU_BENCH]: gpuBenchChat,
      [DEMO_CONV_BOT_XIAOBAI]: xiaobaiChat,
    },
    drafts: {},
    uploads: {},
    deliveries: [],
  }

  const taskRuns: Record<string, TaskRun[]> = {
    'task-daily-audit': [
      {
        id: 'run-audit-102',
        status: 'completed',
        trigger: 'schedule',
        startedAt: mins(181),
        finishedAt: mins(180),
        output: '扫描 42 个文件：0 个高危漏洞，0 处敏感凭据泄露，单测全部通过。',
        conversationId: DEMO_CONV_MAIN,
        steps: [
          { name: 'Precheck', status: 'success', output: 'git status clean · branch feat/nsh-rebuild' },
          { name: 'agent · security-scan', status: 'completed', output: 'Checked DPoP & diagnostics redaction' },
        ],
      },
      {
        id: 'run-audit-101',
        status: 'completed',
        trigger: 'schedule',
        startedAt: mins(181 + 1440),
        finishedAt: mins(180 + 1440),
        output: '扫描 39 个文件：建议为 Schema-2 缓存补充坏块单测。',
        conversationId: DEMO_CONV_MAIN,
        steps: [{ name: 'agent · security-scan', status: 'completed', output: '1 advisory suggestion logged' }],
      },
    ],
    'task-pr-security': [
      {
        id: 'run-pr-88',
        status: 'completed',
        trigger: 'webhook',
        startedAt: mins(54),
        finishedAt: mins(52),
        output: 'PR #128 安全评审通过：已核验 HTTPS 强制校验与无重定向策略。',
        steps: [
          { name: 'trigger · github-pr', status: 'completed', output: 'PR #128 feat/nsh-rebuild' },
          {
            name: 'bot · 小D',
            status: 'completed',
            output: 'Verified transport whitelist & DPoP proof signing',
            handoff: 'delivered',
          },
        ],
      },
    ],
  }

  const botItems: Record<string, BotItem[]> = {
    'bot-xiaod': [
      {
        ownerKey: DEMO_HOST_MAC,
        uid: 'item-xiaod-12',
        number: 12,
        ownerBotId: 'bot-xiaod',
        conversationId: DEMO_CONV_BOT_XIAOD,
        title: 'TestFlight 4.1 预发布包体与通道确认',
        description: '构建已完成（36.4 MB），等待确认目标分发组。',
        doneMeans: '构建成功上传并发送 Release Notes 到团队群',
        status: 'needs_you',
        question: {
          comment: '请选择本次构建的发布策略',
          asks: [
            {
              id: 'ask-track',
              question: '目标测试通道',
              options: ['内部测试组', '外部 Beta', '仅归档不上传'],
              recommended: '内部测试组',
            },
          ],
        },
        version: 3,
        lastEventId: 19,
        lastActivityAt: mins(6),
        createdAt: mins(40),
        updatedAt: mins(6),
        links: [{ kind: 'file', ref: 'nsh/nsh.json', label: 'nsh.json', addedEventId: 14 }],
      },
      {
        ownerKey: DEMO_HOST_MAC,
        uid: 'item-xiaod-11',
        number: 11,
        ownerBotId: 'bot-xiaod',
        conversationId: DEMO_CONV_MAIN,
        title: '持续跟进 NSH Core 单元测试覆盖率',
        description: '确保 chat.ts、cache.ts、journal.ts 关键路径全覆盖。',
        doneMeans: 'nsh test 全部通过',
        status: 'working',
        version: 2,
        lastEventId: 12,
        lastActivityAt: mins(15),
        createdAt: mins(120),
        updatedAt: mins(15),
        links: [],
      },
    ],
    'bot-ai-radar': [
      {
        ownerKey: DEMO_HOST_MAC,
        uid: 'item-radar-5',
        number: 5,
        ownerBotId: 'bot-ai-radar',
        conversationId: DEMO_CONV_BOT_RADAR,
        title: '每日 AI 工程简报自动汇总',
        description: '汇总移动端 Native Shell 与 Agent 协议新动态。',
        doneMeans: '每日 08:30 输出 HTML 简报页',
        status: 'done',
        closeNote: '今日简报已发布到《每日 AI 简报》',
        version: 1,
        lastEventId: 8,
        lastActivityAt: mins(48),
        createdAt: mins(300),
        updatedAt: mins(48),
        closedAt: mins(48),
        links: [],
      },
    ],
    'bot-xiaobai': [
      {
        ownerKey: DEMO_HOST_GPU,
        uid: 'item-xiaobai-3',
        number: 3,
        ownerBotId: 'bot-xiaobai',
        conversationId: DEMO_CONV_GPU_BENCH,
        title: 'RTX 5090 前缀缓存压测报告',
        description: '对比 32/64/128 并发下的 TTFT 与显存占用。',
        doneMeans: '输出 Markdown 表格与火焰图',
        status: 'working',
        version: 1,
        lastEventId: 4,
        lastActivityAt: mins(2),
        createdAt: mins(20),
        updatedAt: mins(2),
        links: [],
      },
    ],
  }

  const botMemories: Record<string, Memory> = {
    'bot-xiaod': {
      content:
        '# 小D · MEMORY.md\n\n- 偏好中文简洁汇报，先给结论再给细节。\n- TestFlight 包体阈值：40 MB。\n- 主要负责仓库：`kivio-mobile` (`feat/nsh-rebuild`)。',
      signature: 'sig-xiaod-v1',
    },
    'bot-ai-radar': {
      content:
        '# 科技 AI 雷达 · MEMORY.md\n\n- 重点关注：端侧推理、Native Shell、Agent 协同协议、Rust 移动开发。\n- 输出格式：3 条核心亮点 + 可视化 HTML 页面。',
      signature: 'sig-radar-v1',
    },
    'bot-xiaobai': {
      content:
        '# 小白 · MEMORY.md\n\n- GPU 节点：2× RTX 5090 (64 GB VRAM)。\n- 告警阈值：GPU 温度 > 82°C 或 P99 TTFT > 250ms。',
      signature: 'sig-xiaobai-v1',
    },
  }

  const botPages: Record<string, BotPage[]> = {
    'bot-xiaod': [
      {
        id: 'page-nsh-perf',
        botId: 'bot-xiaod',
        slug: 'nsh-perf',
        title: 'NSH 性能看板',
        height: 360,
        revision: 3,
        sourceConversationId: DEMO_CONV_MAIN,
        updatedAt: mins(14),
      },
    ],
    'bot-ai-radar': [
      {
        id: 'page-ai-brief',
        botId: 'bot-ai-radar',
        slug: 'daily-ai-brief',
        title: '每日 AI 简报',
        height: 340,
        revision: 12,
        sourceConversationId: DEMO_CONV_BOT_RADAR,
        updatedAt: mins(48),
      },
    ],
    'bot-xiaobai': [
      {
        id: 'page-gpu-monitor',
        botId: 'bot-xiaobai',
        slug: 'gpu-monitor',
        title: 'GPU 集群监控',
        height: 320,
        revision: 5,
        sourceConversationId: DEMO_CONV_GPU_BENCH,
        updatedAt: mins(3),
      },
    ],
  }

  const botConnectors: Record<string, Connector[]> = {
    'bot-xiaod': [
      { id: 'ch-feishu-1', name: '飞书研发群', enabled: true, status: 'connected', platform: 'feishu' },
      { id: 'ch-slack-1', name: 'Slack #kivio-release', enabled: true, status: 'connected', platform: 'slack' },
    ],
    'bot-ai-radar': [
      { id: 'ch-tg-1', name: 'Telegram 科技频道', enabled: true, status: 'connected', platform: 'telegram' },
    ],
    'bot-xiaobai': [
      { id: 'ch-discord-1', name: 'Discord #gpu-ops', enabled: false, status: 'disconnected', platform: 'discord' },
    ],
  }

  const botCollaborations: Record<string, Collaboration[]> = {
    'bot-xiaod': [
      {
        id: 'collab-1',
        subject: 'handoff',
        body: '已把 NSH 压测脚本同步给小白，请在 GPU Workstation 复测 64 并发延迟。',
        status: 'delivered',
        sender: 'bot-xiaod',
        recipient: 'bot-xiaobai',
        targetEnvironmentId: 'env-demo-gpu-workstation',
        sourceConversationId: DEMO_CONV_BOT_XIAOD,
        conversationId: DEMO_CONV_BOT_XIAOBAI,
        createdAt: mins(28),
      },
    ],
    'bot-ai-radar': [],
    'bot-xiaobai': [
      {
        id: 'collab-1',
        subject: 'handoff',
        body: '已把 NSH 压测脚本同步给小白，请在 GPU Workstation 复测 64 并发延迟。',
        status: 'delivered',
        sender: 'bot-xiaod',
        recipient: 'bot-xiaobai',
        sourceConversationId: DEMO_CONV_BOT_XIAOD,
        conversationId: DEMO_CONV_BOT_XIAOBAI,
        createdAt: mins(28),
      },
    ],
  }

  const botGroups: Record<string, BotGroup[]> = {
    'bot-xiaod': [
      {
        id: 'group-release-squad',
        title: 'NSH 发布协作组',
        conversationId: DEMO_CONV_BOT_XIAOD,
        members: [
          { botId: 'bot-xiaod', conversationId: DEMO_CONV_BOT_XIAOD },
          { botId: 'bot-ai-radar', conversationId: DEMO_CONV_BOT_RADAR },
        ],
        posts: [
          {
            id: 'post-1',
            purpose: 'handoff',
            body: '核心引擎完成后同步生成一份发布亮点摘要。',
            createdAt: mins(40),
            deliveries: [
              {
                id: 'del-1',
                sender: 'bot-xiaod',
                recipient: 'bot-ai-radar',
                status: 'delivered',
                subject: 'handoff',
                body: '核心引擎完成后同步生成一份发布亮点摘要。',
                createdAt: mins(40),
              },
            ],
          },
        ],
      },
    ],
    'bot-ai-radar': [],
    'bot-xiaobai': [],
  }

  return {
    routes: [macDirect, macLink, gpuHost],
    taskRuns,
    botItems,
    botMemories,
    botPages,
    botConnectors,
    botCollaborations,
    botGroups,
  }
}

export function createDemoEngine(
  onUpdate: (state: State) => void,
  options: DemoOptions = {},
): DemoEngine {
  const streamIntervalMs = options.streamIntervalMs ?? 24
  let seq = 1
  const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${seq++}`

  let data = buildInitialData()
  let preferredHosts: Host[] = []
  let state: State = buildState()

  const listeners = new Set<() => void>()
  const activeTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const terminals = new Map<string, { cwd: string; output: string; seq: number }>()

  function buildState(): State {
    const projected = devices(data.routes, preferredHosts)
    preferredHosts = projected
    return {
      ready: true,
      hosts: projected,
      routes: data.routes,
      account: { email: 'demo@kivio.app', relay: 'https://link.kivio-desktop.xyz' },
    }
  }

  function emit() {
    state = buildState()
    onUpdate(state)
    for (const fn of listeners) fn()
  }

  function hostFor(key: string): Host {
    const h = data.routes.find((r) => r.key === key)
    if (!h) throw new Error('REVOKED')
    return h
  }

  function mutateHost(key: string, fn: (host: Host) => Host) {
    const target = hostFor(key)
    data.routes = data.routes.map((h) => (sameDevice(h, target) ? fn(h) : h))
    emit()
  }

  function ensureChat(host: Host, cid: string): Chat {
    const existing = host.chats[cid]
    if (existing) return existing
    const thread = host.threads.find((t) => t.id === cid)
    const created: Chat = {
      id: cid,
      title: thread?.title || '新对话',
      messages: [],
      hasMore: false,
      agent: thread?.agent ?? 'Kivio Agent',
      agentId: 'builtin',
      model: 'claude-sonnet-4-5',
      projectId: thread?.projectId,
      setId: thread?.setId,
      botId: thread?.botId,
      subagents: [],
      revision: 1,
      updatedAt: thread?.updatedAt ?? Date.now(),
    }
    return created
  }

  function stopStream(streamKey: string) {
    const timer = activeTimers.get(streamKey)
    if (timer) {
      clearTimeout(timer)
      activeTimers.delete(streamKey)
    }
  }

  function streamAssistantReply(key: string, cid: string, prompt: string) {
    const streamKey = `${key}:${cid}`
    stopStream(streamKey)
    const runId = nextId('demo-run')
    const msgId = nextId('demo-msg')
    const now = Date.now()
    const toolId = nextId('demo-tool')

    const reasoningChunks = [
      '分析请求意图并定位相关模块上下文...',
      ' 准备检查工作区状态并生成精简方案。',
    ]
    const replyChunks = [
      `收到你的指令：**「${prompt.slice(0, 60)}」**\n\n`,
      '已在离线体验环境完成分析，以下是执行摘要：\n\n',
      '1. 细粒度 Signals 状态已实时同步到当前视图。\n',
      '2. 工作区变更检查通过，无未提交冲突。\n\n',
      '```ts\nexport const status = "ready"\nconsole.log("Kivio NSH Demo OK")\n```\n\n',
      '你可以继续在底部输入框体验 `/diff`、`/files`、`/terminal`，或在更多菜单中测试 **Fork / Compact / 切换模型**。',
    ]

    mutateHost(key, (h) => {
      const chat = ensureChat(h, cid)
      const assistantMsg: Message = {
        id: msgId,
        role: 'assistant',
        content: '',
        reasoning: '',
        streaming: true,
        createdAt: now,
        tools: [],
      }
      return {
        ...h,
        threads: h.threads.map((t) =>
          t.id === cid ? { ...t, status: 'running', updatedAt: now } : t,
        ),
        chats: {
          ...h.chats,
          [cid]: {
            ...chat,
            runId,
            statusNote: '正在思考并调用工具...',
            updatedAt: now,
            messages: [...chat.messages, assistantMsg],
          },
        },
      }
    })

    type Step = () => void
    const steps: Step[] = [
      ...reasoningChunks.map((chunk) => () => {
        mutateHost(key, (h) => {
          const chat = h.chats[cid]
          if (!chat || chat.runId !== runId) return h
          return {
            ...h,
            chats: {
              ...h.chats,
              [cid]: {
                ...chat,
                messages: chat.messages.map((m) =>
                  m.id === msgId ? { ...m, reasoning: (m.reasoning ?? '') + chunk } : m,
                ),
              },
            },
          }
        })
      }),
      () => {
        mutateHost(key, (h) => {
          const chat = h.chats[cid]
          if (!chat || chat.runId !== runId) return h
          return {
            ...h,
            chats: {
              ...h.chats,
              [cid]: {
                ...chat,
                statusNote: '正在执行 search_workspace...',
                messages: chat.messages.map((m) =>
                  m.id === msgId
                    ? {
                        ...m,
                        tools: [
                          {
                            id: toolId,
                            name: 'search_workspace',
                            status: 'running',
                            arguments: JSON.stringify({ query: prompt.slice(0, 48) }),
                          },
                        ],
                      }
                    : m,
                ),
              },
            },
          }
        })
      },
      () => {
        mutateHost(key, (h) => {
          const chat = h.chats[cid]
          if (!chat || chat.runId !== runId) return h
          return {
            ...h,
            chats: {
              ...h.chats,
              [cid]: {
                ...chat,
                statusNote: undefined,
                messages: chat.messages.map((m) =>
                  m.id === msgId
                    ? {
                        ...m,
                        tools: (m.tools ?? []).map((t) =>
                          t.id === toolId
                            ? { ...t, status: 'completed', output: 'Matched 3 symbols in nsh/src/core/' }
                            : t,
                        ),
                      }
                    : m,
                ),
              },
            },
          }
        })
      },
      ...replyChunks.map((chunk) => () => {
        mutateHost(key, (h) => {
          const chat = h.chats[cid]
          if (!chat || chat.runId !== runId) return h
          return {
            ...h,
            chats: {
              ...h.chats,
              [cid]: {
                ...chat,
                messages: chat.messages.map((m) =>
                  m.id === msgId ? { ...m, content: m.content + chunk } : m,
                ),
              },
            },
          }
        })
      }),
      () => {
        const doneAt = Date.now()
        mutateHost(key, (h) => {
          const chat = h.chats[cid]
          if (!chat || chat.runId !== runId) return h
          const used = (chat.contextUsage?.usedTokens ?? 24000) + 1850
          const windowTokens = chat.contextUsage?.contextWindowTokens ?? 200000
          const finalMsg = chat.messages.find((m) => m.id === msgId)
          const preview = (finalMsg?.content ?? '').replace(/[#*`\n]+/g, ' ').trim().slice(0, 72)
          return {
            ...h,
            threads: h.threads.map((t) =>
              t.id === cid ? { ...t, status: 'idle', preview, updatedAt: doneAt } : t,
            ),
            chats: {
              ...h.chats,
              [cid]: {
                ...chat,
                runId: undefined,
                statusNote: undefined,
                revision: chat.revision + 1,
                updatedAt: doneAt,
                contextUsage: {
                  usedTokens: used,
                  contextWindowTokens: windowTokens,
                  cacheReadTokens: (chat.contextUsage?.cacheReadTokens ?? 12000) + 900,
                },
                messages: chat.messages.map((m) => (m.id === msgId ? { ...m, streaming: false } : m)),
              },
            },
          }
        })
      },
    ]

    let idx = 0
    const tick = () => {
      activeTimers.delete(streamKey)
      if (idx >= steps.length) return
      steps[idx++]()
      if (idx < steps.length) {
        activeTimers.set(streamKey, setTimeout(tick, streamIntervalMs))
      }
    }
    activeTimers.set(streamKey, setTimeout(tick, streamIntervalMs))
  }

  function listFiles(dirPath: string, search: string): FileEntry[] {
    const keys = Object.keys(DEMO_FILES)
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      return keys
        .filter((k) => k.toLowerCase().includes(q) || DEMO_FILES[k].toLowerCase().includes(q))
        .map((p) => ({ path: p, title: p.slice(p.lastIndexOf('/') + 1), dir: false }))
    }
    const clean = dirPath.replace(/^\/+|\/+$/g, '')
    const prefix = clean ? clean + '/' : ''
    const seen = new Map<string, FileEntry>()
    for (const full of keys) {
      if (!full.startsWith(prefix)) continue
      const rest = full.slice(prefix.length)
      const slash = rest.indexOf('/')
      if (slash >= 0) {
        const dirName = rest.slice(0, slash)
        const p = prefix + dirName
        if (!seen.has(p)) seen.set(p, { path: p, title: dirName, dir: true })
      } else {
        seen.set(full, { path: full, title: rest, dir: false })
      }
    }
    return [...seen.values()].sort((a, b) => Number(b.dir) - Number(a.dir) || a.title.localeCompare(b.title))
  }

  const engine: DemoEngine = {
    reset() {
      this.dispose()
      data = buildInitialData()
      preferredHosts = []
      terminals.clear()
      emit()
    },
    dispose() {
      for (const t of activeTimers.values()) clearTimeout(t)
      activeTimers.clear()
    },
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    snapshot: () => state,
    async start() {
      emit()
    },
    stop() {
      this.dispose()
    },
    setActive() {},
    prepareBackground() {},
    probe() {},
    async refresh() {
      emit()
    },
    async loadAll() {},
    selectRoute(key) {
      const next = hostFor(key)
      preferredHosts = preferredHosts.map((h) => (sameDevice(h, next) ? next : h))
      emit()
    },
    async retry() {
      emit()
    },
    async logout() {},
    async remove(key) {
      data.routes = data.routes.filter((h) => h.key !== key)
      emit()
      return true
    },
    prefetch() {},
    async open(key, cid) {
      const host = hostFor(key)
      if (!host.chats[cid]) {
        const chat = ensureChat(host, cid)
        mutateHost(key, (h) => ({ ...h, chats: { ...h.chats, [cid]: chat } }))
      }
      mutateHost(key, (h) => ({
        ...h,
        threads: h.threads.map((t) => (t.id === cid ? { ...t, unread: false } : t)),
      }))
    },
    async older(key, cid) {
      mutateHost(key, (h) => {
        const chat = h.chats[cid]
        if (!chat || !chat.hasMore) return h
        const olderMsg: Message = {
          id: nextId('demo-older'),
          role: 'user',
          content: '我们准备把 Kivio Mobile 全面迁移到 NSH 0.10.0，先梳理一份对齐清单。',
          createdAt: (chat.messages[0]?.createdAt ?? Date.now()) - 15 * 60_000,
        }
        return {
          ...h,
          chats: {
            ...h.chats,
            [cid]: { ...chat, hasMore: false, messages: [olderMsg, ...chat.messages] },
          },
        }
      })
    },
    async draft(key, cid, text) {
      mutateHost(key, (h) => {
        const drafts = { ...h.drafts }
        if (text) drafts[cid] = text
        else delete drafts[cid]
        return { ...h, drafts }
      })
    },
    async draftUploads(key, cid, uploads: Upload[]) {
      mutateHost(key, (h) => {
        const next = { ...h.uploads }
        if (uploads.length) next[cid] = uploads
        else delete next[cid]
        return { ...h, uploads: next }
      })
    },
    async send(key, cid, text, uploads = [], _skillId, onUploaded, clientMessageId) {
      const now = Date.now()
      const msgId = clientMessageId ?? nextId('msg_demo')
      if (uploads.length) onUploaded?.(uploads.length)
      mutateHost(key, (h) => {
        const chat = ensureChat(h, cid)
        const drafts = { ...h.drafts }
        delete drafts[cid]
        const nextUploads = { ...h.uploads }
        delete nextUploads[cid]
        const userMsg: Message = {
          id: msgId,
          role: 'user',
          content: text,
          createdAt: now,
          ...(uploads.length
            ? {
                attachments: uploads.map((u) => ({ name: u.name, mimeType: u.mimeType })),
              }
            : {}),
        }
        return {
          ...h,
          drafts,
          uploads: nextUploads,
          chats: {
            ...h.chats,
            [cid]: {
              ...chat,
              revision: chat.revision + 1,
              updatedAt: now,
              messages: [...chat.messages, userMsg],
            },
          },
        }
      })
      streamAssistantReply(key, cid, text || uploads.map((u) => u.name).join(', '))
    },
    async agents() {
      return DEMO_AGENTS
    },
    async create(key, input: Create) {
      const cid = nextId('demo-conv')
      const now = Date.now()
      const agentObj = DEMO_AGENTS.find((a) => a.id === input.agentId)
      const thread: Thread = {
        id: cid,
        title: '新对话',
        projectId: input.projectId,
        setId: input.setId,
        agent: agentObj?.name ?? input.agentId,
        status: 'idle',
        updatedAt: now,
        createdAt: now,
      }
      const chat: Chat = {
        id: cid,
        title: '新对话',
        messages: [],
        hasMore: false,
        agent: agentObj?.name ?? input.agentId,
        agentId: input.agentId,
        model: input.model ?? agentObj?.models[0]?.id,
        providerId: input.providerId ?? agentObj?.models[0]?.providerId,
        projectId: input.projectId,
        setId: input.setId,
        subagents: [],
        revision: 1,
        updatedAt: now,
      }
      mutateHost(key, (h) => ({
        ...h,
        threads: orderThreads([thread, ...h.threads], {}),
        chats: { ...h.chats, [cid]: chat },
      }))
      return cid
    },
    async botChat(key, botId, newTopicTitle) {
      const host = hostFor(key)
      const bot = host.bots.find((b) => b.id === botId)
      if (!bot) throw new Error('STALE')
      if (!newTopicTitle && bot.homeConversationId) return bot.homeConversationId
      const cid = nextId('demo-bot-topic')
      const now = Date.now()
      const title = newTopicTitle?.trim() || `${bot.name} · 新话题`
      const thread: Thread = {
        id: cid,
        title,
        botId,
        agent: bot.agent,
        status: 'idle',
        updatedAt: now,
        createdAt: now,
      }
      const chat: Chat = {
        id: cid,
        title,
        botId,
        agent: bot.agent,
        messages: [],
        hasMore: false,
        subagents: [],
        revision: 1,
        updatedAt: now,
      }
      mutateHost(key, (h) => ({
        ...h,
        threads: [thread, ...h.threads],
        chats: { ...h.chats, [cid]: chat },
      }))
      return cid
    },
    async answer(key, request: Pending, answers: Answers | boolean) {
      const now = Date.now()
      const summary =
        typeof answers === 'boolean'
          ? answers
            ? `✅ 已批准 \`${request.title ?? '操作'}\`，命令执行通过（exit 0，耗时 1.4s）。`
            : `⛔ 已拒绝 \`${request.title ?? '操作'}\`，已中止该步骤。`
          : `✅ 已收到你的确认选项（${Object.entries(answers)
              .map(([, v]) => [...(v.selectedOptionIds ?? []), ...(v.customText ? [v.customText] : [])].join(', '))
              .filter(Boolean)
              .join(' · ')}），正在继续推进。`

      mutateHost(key, (h) => {
        const nextPending = h.pending.filter((p) => p.interactionId !== request.interactionId)
        const chat = ensureChat(h, request.conversationId)
        const followMsg: Message = {
          id: nextId('demo-ans'),
          role: 'assistant',
          content: summary,
          createdAt: now,
        }
        const nextNotices = h.notices.map((n) =>
          n.interactionId === request.interactionId ? { ...n, read: true } : n,
        )
        const unread = nextNotices.filter((n) => !n.read).length
        return {
          ...h,
          pending: nextPending,
          notices: nextNotices,
          unread,
          chats: {
            ...h.chats,
            [request.conversationId]: {
              ...chat,
              revision: chat.revision + 1,
              updatedAt: now,
              messages: [...chat.messages, followMsg],
            },
          },
        }
      })
    },
    async stopRun(key, cid, runId) {
      stopStream(`${key}:${cid}`)
      mutateHost(key, (h) => {
        const chat = h.chats[cid]
        if (!chat || chat.runId !== runId) return h
        return {
          ...h,
          threads: h.threads.map((t) => (t.id === cid ? { ...t, status: 'idle' } : t)),
          chats: {
            ...h.chats,
            [cid]: {
              ...chat,
              runId: undefined,
              statusNote: undefined,
              messages: chat.messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
            },
          },
        }
      })
      return false
    },
    async cancelDelegation(key, cid, currentTaskId) {
      mutateHost(key, (h) => {
        const chat = h.chats[cid]
        if (!chat) return h
        return {
          ...h,
          chats: {
            ...h.chats,
            [cid]: {
              ...chat,
              subagents: chat.subagents.map((s) =>
                s.currentTaskId === currentTaskId ? { ...s, status: 'aborted', cancellable: false } : s,
              ),
            },
          },
        }
      })
    },
    async refreshInbox() {
      emit()
    },
    async markRead(key, noticeId) {
      mutateHost(key, (h) => {
        const notices = h.notices.map((n) => (n.id === noticeId ? { ...n, read: true } : n))
        return { ...h, notices, unread: notices.filter((n) => !n.read).length }
      })
    },
    async cancel() {},
    async reconcile() {},
    async runs(_key, task: Task) {
      return data.taskRuns[task.id] ?? []
    },
    async runDetail(_key, task: Task, runId: string) {
      const found = (data.taskRuns[task.id] ?? []).find((r) => r.id === runId)
      if (!found) throw new Error('STALE')
      return found
    },
    async control(key, task: Task, action) {
      const now = Date.now()
      mutateHost(key, (h) => ({
        ...h,
        tasks: h.tasks.map((t) => {
          if (t.id !== task.id || t.kind !== task.kind) return t
          if (typeof action === 'object') {
            const hm = `${String(action.hour).padStart(2, '0')}:${String(action.minute).padStart(2, '0')}`
            return { ...t, daily: action, trigger: `每天 ${hm}` }
          }
          if (action === 'enable') return { ...t, enabled: true }
          if (action === 'disable') return { ...t, enabled: false }
          if (action === 'cancel') return { ...t, status: undefined, runId: undefined }
          if (action === 'run') {
            const runId = nextId('demo-task-run')
            const list = data.taskRuns[t.id] ?? []
            data.taskRuns[t.id] = [
              {
                id: runId,
                status: 'completed',
                trigger: 'manual',
                startedAt: now,
                finishedAt: now + 1200,
                output: `手动触发「${t.name}」执行成功（离线体验模式）。`,
                conversationId: t.conversationId,
                steps: [{ name: 'agent · runner', status: 'completed', output: 'All checks green' }],
              },
              ...list,
            ]
            return { ...t, lastRunAt: now, lastRunStatus: 'completed', status: undefined, runId: undefined }
          }
          return t
        }),
      }))
    },
    async items(_key, botId) {
      return data.botItems[botId] ?? []
    },
    async comment(_key, botId, number, text) {
      const list = data.botItems[botId]
      if (!list) return
      data.botItems[botId] = list.map((it) =>
        it.number === number
          ? {
              ...it,
              description: `${it.description}\n\n评论：${text}`,
              version: it.version + 1,
              updatedAt: Date.now(),
              lastActivityAt: Date.now(),
            }
          : it,
      )
      emit()
    },
    async decide(key, item, _answers, note) {
      const list = data.botItems[item.ownerBotId] ?? []
      data.botItems[item.ownerBotId] = list.map((it) =>
        it.uid === item.uid
          ? {
              ...it,
              status: 'working',
              question: null,
              waitSummary: note || '已确认，继续执行中',
              version: it.version + 1,
              updatedAt: Date.now(),
            }
          : it,
      )
      mutateHost(key, (h) => ({
        ...h,
        bots: h.bots.map((b) =>
          b.id === item.ownerBotId ? { ...b, needsYouCount: Math.max(0, (b.needsYouCount ?? 1) - 1) } : b,
        ),
      }))
    },
    async memory(_key, botId) {
      return data.botMemories[botId] ?? { content: '', signature: 'sig-empty' }
    },
    async saveMemory(_key, botId, mem) {
      data.botMemories[botId] = { content: mem.content, signature: nextId('sig') }
      emit()
    },
    async connectors(_key, botId) {
      return data.botConnectors[botId] ?? []
    },
    async reconnect(_key, channelId, botId) {
      const keys = botId ? [botId] : Object.keys(data.botConnectors)
      for (const b of keys) {
        data.botConnectors[b] = (data.botConnectors[b] ?? []).map((c) =>
          c.id === channelId ? { ...c, status: 'connected' } : c,
        )
      }
      emit()
    },
    async channelEnabled(_key, botId, channelId, enabled) {
      data.botConnectors[botId] = (data.botConnectors[botId] ?? []).map((c) =>
        c.id === channelId ? { ...c, enabled, status: enabled ? 'connected' : 'disconnected' } : c,
      )
      emit()
    },
    async usage(_key, range): Promise<Usage> {
      const mult = range === 'today' ? 1 : range === '7d' ? 6 : 24
      return {
        sampledAt: Date.now(),
        totalRequests: 48 * mult,
        failedRequests: 1 * (range === 'today' ? 0 : 1),
        totalTokens: 1_240_000 * mult,
        inputTokens: 960_000 * mult,
        outputTokens: 280_000 * mult,
      }
    },
    async collaborations(_key, botId) {
      return data.botCollaborations[botId] ?? []
    },
    async groups(_key, botId) {
      return data.botGroups[botId] ?? []
    },
    async postGroup(_key, botId, input: GroupInput) {
      const list = data.botGroups[botId] ?? []
      const now = Date.now()
      const post = {
        id: nextId('post'),
        body: input.body,
        purpose: input.purpose,
        createdAt: now,
        deliveries: input.members.map((m) => ({
          id: nextId('del'),
          sender: botId,
          recipient: m.botId,
          status: 'delivered',
          subject: input.purpose,
          body: input.body,
          createdAt: now,
        })),
      }
      const existing = input.id ? list.find((g) => g.id === input.id) : undefined
      if (existing) {
        existing.posts = [...existing.posts, post]
      } else {
        list.push({
          id: input.id ?? nextId('group'),
          title: input.title,
          conversationId: input.conversationId,
          members: input.members,
          posts: [post],
        })
      }
      data.botGroups[botId] = [...list]
      emit()
    },
    async transferable(key, _botId, targetKey) {
      return hostFor(key).environmentId !== hostFor(targetKey).environmentId
    },
    async transfer(key, botId, targetKey, targetBotId, body: string, purpose: Purpose) {
      const targetHost = hostFor(targetKey)
      const collab: Collaboration = {
        id: nextId('xfer'),
        sender: botId,
        recipient: targetBotId,
        subject: purpose,
        body,
        status: 'delivered',
        targetEnvironmentId: targetHost.environmentId,
        createdAt: Date.now(),
      }
      data.botCollaborations[botId] = [collab, ...(data.botCollaborations[botId] ?? [])]
      data.botCollaborations[targetBotId] = [collab, ...(data.botCollaborations[targetBotId] ?? [])]
      emit()
    },
    async skills() {
      return [
        { id: 'review', name: 'Code Review', description: '审查当前改动与潜在回归', argumentHint: '[branch]' },
        { id: 'plan', name: 'Architecture Plan', description: '输出分阶段实施方案' },
        { id: 'goal', name: 'Goal Tracker', description: '按验收标准持续推进任务' },
      ]
    },
    async slashCommands() {
      return [
        { name: 'plan', slash: '/plan', description: '切换规划模式并生成计划' },
        { name: 'review', slash: '/review', description: '审查工作区 Diff', isSkill: true },
        { name: 'compact', slash: '/compact', description: '压缩当前对话上下文' },
        { name: 'goal', slash: '/goal', description: '设定可验证的阶段目标', isSkill: true },
      ]
    },
    async composerPlugins() {
      return [
        { id: 'mcp-github', name: 'GitHub', slug: 'github', kind: 'mcp', status: 'connected', description: 'Issues & PRs' },
        { id: 'mcp-linear', name: 'Linear', slug: 'linear', kind: 'mcp', status: 'connected', description: 'Task tracker' },
      ]
    },
    watchFiles(_key, location: FileLocation, show: (result: FileResult) => void) {
      const entries = listFiles(location.path, location.search)
      show({ data: { entries, more: false } })
      return () => {}
    },
    async development(_key, cmd, args) {
      switch (cmd) {
        case 'dock_resolve_cwd':
          return { workdir: '/Users/demo/code/kivio-mobile' }
        case 'dock_capabilities':
          return { terminal: true, filePages: true, projectPreview: true, git: true }
        case 'dock_project_repositories':
          return { repositories: [{ path: '/Users/demo/code/kivio-mobile', name: 'kivio-mobile' }] }
        case 'dock_fs_list':
          return {
            entries: listFiles(String(args.path ?? ''), '').map((e) => ({
              path: e.path,
              kind: e.dir ? 'dir' : 'file',
            })),
            hasMore: false,
          }
        case 'dock_fs_search':
          return {
            entries: listFiles('', String(args.query ?? '')).map((e) => ({
              path: e.path,
              kind: e.dir ? 'dir' : 'file',
            })),
            truncated: false,
          }
        case 'dock_fs_read':
        case 'dock_fs_page': {
          const p = String(args.path ?? '')
          const content = DEMO_FILES[p] ?? `// Demo file preview: ${p}\nexport const demo = true\n`
          return { content, path: p, truncated: false, hasMore: false, nextOffset: content.length }
        }
        case 'dock_git_status':
        case 'dock_git_snapshot':
          return {
            branch: 'feat/nsh-rebuild',
            clean: false,
            staged: [],
            unstaged: [
              { path: 'nsh/src/core/chat.ts', status: 'M' },
              { path: 'nsh/src/core/mobile.ts', status: 'A' },
            ],
          }
        case 'dock_git_diff':
          return { patch: DEMO_WORKING_DIFF, diff: DEMO_WORKING_DIFF }
        case 'chat_get_turn_diff':
          return { patch: DEMO_TURN_DIFF, diff: DEMO_TURN_DIFF, diffId: String(args.diffId ?? 'diff-turn-1') }
        case 'dock_git_log':
          return { commits: DEMO_COMMITS }
        case 'dock_git_commit_diff':
          return { patch: DEMO_TURN_DIFF, diff: DEMO_TURN_DIFF, hash: String(args.hash ?? 'f39b014') }
        case 'dock_git_branches':
          return { branches: DEMO_BRANCHES, current: 'feat/nsh-rebuild' }
        case 'dock_git_diff_stat':
          return { filesChanged: 2, additions: 18, deletions: 1 }
        case 'dock_terminal_create': {
          const sessionId = nextId('term')
          const cwd = String(args.workdir ?? '/Users/demo/code/kivio-mobile')
          const welcome = `\x1b[32mdemo@MacBook-Pro\x1b[0m:\x1b[34m${cwd}\x1b[0m$ `
          terminals.set(sessionId, { cwd, output: welcome, seq: 1 })
          return { sessionId, output: welcome }
        }
        case 'dock_terminal_read': {
          const sid = String(args.sessionId ?? '')
          const term = terminals.get(sid)
          return { sessionId: sid, output: term?.output ?? '', closed: !term, seq: term?.seq ?? 0 }
        }
        case 'dock_terminal_write': {
          const sid = String(args.sessionId ?? '')
          const term = terminals.get(sid)
          if (term) {
            const input = String(args.data ?? '')
            const trimmed = input.trim()
            let reply = ''
            if (trimmed === 'ls') reply = 'nsh/  src/  docs/  package.json\n'
            else if (trimmed === 'pwd') reply = `${term.cwd}\n`
            else if (trimmed === 'git status') reply = 'On branch feat/nsh-rebuild\n\tmodified: nsh/src/core/chat.ts\n'
            else if (trimmed === 'nsh test') reply = '\x1b[32mPASS\x1b[0m core.test.ts (all tests passed)\n'
            else if (trimmed === 'help') reply = 'Available demo commands: ls, pwd, git status, nsh test, clear\n'
            else if (trimmed === 'clear') {
              term.output = `\x1b[32mdemo@MacBook-Pro\x1b[0m:\x1b[34m${term.cwd}\x1b[0m$ `
              term.seq++
              return { ok: true }
            } else if (trimmed) reply = `demo-sh: executed \`${trimmed}\`\n`
            term.output += `${input}${input.endsWith('\n') ? '' : '\n'}${reply}\x1b[32mdemo@MacBook-Pro\x1b[0m:\x1b[34m${term.cwd}\x1b[0m$ `
            term.seq++
          }
          return { ok: true }
        }
        case 'dock_terminal_resize':
          return { ok: true }
        case 'dock_terminal_close': {
          terminals.delete(String(args.sessionId ?? ''))
          return { ok: true }
        }
        default:
          return {}
      }
    },
    async readAttachment(_key, args) {
      if (args.path.startsWith('memory://')) {
        return {
          data: '# Architecture Notes\n\n- NSH Signals store drives every screen with fine-grained updates.\n- Schema v2 cache isolates per-conversation files.',
          path: args.path,
        }
      }
      return {
        data: DEMO_FILES[args.path] ?? `Preview of ${args.path}`,
        path: args.path,
      }
    },
    async botPages(_key, botId) {
      return data.botPages[botId] ?? []
    },
    async readBotPageHtml(_key, _botId, pageId) {
      return DEMO_BOT_PAGES_HTML[pageId] ?? '<html><body><h3>Demo Live Page</h3></body></html>'
    },
    async setRuntime(key, cid, input) {
      const agentObj = DEMO_AGENTS.find((a) => a.id === input.agentId)
      mutateHost(key, (h) => {
        const chat = ensureChat(h, cid)
        return {
          ...h,
          threads: h.threads.map((t) =>
            t.id === cid ? { ...t, agent: agentObj?.name ?? input.agentId } : t,
          ),
          chats: {
            ...h.chats,
            [cid]: {
              ...chat,
              agent: agentObj?.name ?? input.agentId,
              agentId: input.agentId,
              model: input.model ?? chat.model,
              providerId: input.providerId ?? chat.providerId,
              reasoningEffort: input.reasoning ?? chat.reasoningEffort,
            },
          },
        }
      })
    },
    async updateConversation(key, cid, patch) {
      mutateHost(key, (h) => {
        if (patch.archived === true) {
          const nextChats = { ...h.chats }
          delete nextChats[cid]
          return {
            ...h,
            threads: h.threads.filter((t) => t.id !== cid),
            chats: nextChats,
          }
        }
        const nextThreads = orderThreads(
          h.threads.map((t) =>
            t.id === cid
              ? {
                  ...t,
                  ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
                  ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
                }
              : t,
          ),
          {},
        )
        const chat = h.chats[cid]
        return {
          ...h,
          threads: nextThreads,
          ...(chat && patch.title !== undefined
            ? { chats: { ...h.chats, [cid]: { ...chat, title: patch.title.trim() } } }
            : {}),
        }
      })
    },
    async deleteConversation(key, cid) {
      stopStream(`${key}:${cid}`)
      mutateHost(key, (h) => {
        const nextChats = { ...h.chats }
        delete nextChats[cid]
        return {
          ...h,
          threads: h.threads.filter((t) => t.id !== cid),
          chats: nextChats,
          pending: h.pending.filter((p) => p.conversationId !== cid),
        }
      })
    },
    async forkConversation(key, cid, messageId, options) {
      const host = hostFor(key)
      const source = ensureChat(host, cid)
      const idx = source.messages.findIndex((m) => m.id === messageId)
      const sliceEnd = idx < 0 ? source.messages.length : options?.excludeAnchor ? idx : idx + 1
      const forkedId = nextId('demo-fork')
      const now = Date.now()
      const title = `${source.title || '对话'} (Fork)`
      const forkedChat: Chat = {
        ...source,
        id: forkedId,
        title,
        runId: undefined,
        messages: source.messages.slice(0, sliceEnd).map((m) => ({ ...m })),
        updatedAt: now,
        revision: 1,
      }
      const forkedThread: Thread = {
        id: forkedId,
        title,
        preview: forkedChat.messages.at(-1)?.content.slice(0, 64),
        projectId: source.projectId,
        setId: source.setId,
        botId: source.botId,
        agent: source.agent,
        status: 'idle',
        updatedAt: now,
        createdAt: now,
      }
      mutateHost(key, (h) => ({
        ...h,
        threads: orderThreads([forkedThread, ...h.threads], {}),
        chats: { ...h.chats, [forkedId]: forkedChat },
      }))
      return {
        id: forkedId,
        ...(options?.createWorktree ? { warning: '离线体验模式已模拟独立 Git Worktree 分支。' } : {}),
      }
    },
    async compressContext(key, cid) {
      const now = Date.now()
      mutateHost(key, (h) => {
        const chat = ensureChat(h, cid)
        const beforeTokens = chat.contextUsage?.usedTokens ?? 64200
        const afterTokens = Math.max(8400, Math.round(beforeTokens * 0.32))
        const marker: CompactionMarker = {
          id: nextId('cmp'),
          kind: 'compaction',
          afterMessageId: chat.messages.at(-1)?.id,
          beforeTokens,
          afterTokens,
          summary: '已压缩较早对话上下文，保留代码变更记录、关键决定与未完成任务。',
          createdAt: now,
        }
        return {
          ...h,
          chats: {
            ...h.chats,
            [cid]: {
              ...chat,
              compacting: false,
              compactionError: undefined,
              contextUsage: {
                usedTokens: afterTokens,
                contextWindowTokens: chat.contextUsage?.contextWindowTokens ?? 200000,
                cacheReadTokens: Math.round(afterTokens * 0.6),
              },
              compactions: [...(chat.compactions ?? []), marker],
            },
          },
        }
      })
    },
    async clearContext(key, cid) {
      const now = Date.now()
      mutateHost(key, (h) => {
        const chat = ensureChat(h, cid)
        const marker: CompactionMarker = {
          id: nextId('clr'),
          kind: 'clear',
          afterMessageId: chat.messages.at(-1)?.id,
          beforeTokens: 0,
          afterTokens: 0,
          createdAt: now,
        }
        return {
          ...h,
          chats: {
            ...h.chats,
            [cid]: {
              ...chat,
              compactionError: undefined,
              contextUsage: {
                usedTokens: 0,
                contextWindowTokens: chat.contextUsage?.contextWindowTokens ?? 200000,
              },
              compactions: [...(chat.compactions ?? []), marker],
            },
          },
        }
      })
    },
  }

  return engine
}
