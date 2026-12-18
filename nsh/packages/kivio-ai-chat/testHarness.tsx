// Interactive headless test harness for `kivio-ai-chat` components.
// Switches scenes via `Storage` key `"harness:scene"` or on-screen tab pills.
import { Scroll, Storage, Text, View, mount, setTheme, signal } from 'nsh'
import { Button } from 'nsh/base'
import { kivioTheme } from '../kivio-ui/tokens'
import type { Answers, CompactionMarker, Delivery, FileEntry, GoalState, Message, Pending, PlanState, Subagent, TodoItem } from '../../src/core/types'
import {
  AiComposer,
  ApprovalCard,
  AssistantMessageCard,
  CompactionDivider,
  ContextUsageCard,
  FileExplorerView,
  NativeTerminalView,
  QuestionCard,
  UnifiedDiffViewer,
  UserMessageCard,
  WorkProgressStrip,
} from './index'

setTheme(kivioTheme)

const SAMPLE_PATCH = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,3 +1,4 @@
 export function greet(name: string) {
-  return "hi " + name
+  const clean = name.trim()
+  return \`hello \${clean}\`
 }
diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1,1 +1,2 @@
 # Kivio
+Added NSH support
`

const SAMPLE_TODOS: TodoItem[] = [
  { id: 't1', content: 'Audit protocol types', status: 'completed' },
  { id: 't2', content: 'Build streaming markdown card', status: 'in_progress' },
  { id: 't3', content: 'Run nsh test suite', status: 'pending' },
]

const SAMPLE_PLAN: PlanState = {
  mode: 'plan',
  status: 'draft',
  title: 'NSH Rebuild Plan',
  plan: '## Phase 1\n\n- Build **kivio-ai-chat** primitives\n- Verify with `nsh test`',
  updatedAt: 1700000000000,
}

const SAMPLE_GOAL: GoalState = {
  id: 'g1',
  objective: 'Ship native AI chat library',
  status: 'verifying',
  progressSummary: 'Testing components',
  criteria: [
    { id: 'c1', text: 'Streaming markdown works', verified: true, evidence: 'TextView verified' },
    { id: 'c2', text: 'All tests pass', verified: false },
  ],
  updatedAt: 1700000000000,
}

const SAMPLE_COMPACTION: CompactionMarker = {
  id: 'cmp1',
  kind: 'compaction',
  beforeTokens: 120000,
  afterTokens: 28000,
  summary: 'Summarized 24 earlier turns into architecture decisions.',
  createdAt: 1700000000000,
}

const SAMPLE_USER_MSG: Message = {
  id: 'u1',
  role: 'user',
  content: 'Please check @src/app.ts and @[Architecture Discussion](chat:conv_arch_42) with /review',
  createdAt: 1700000000000,
}

const SAMPLE_DELIVERY: Delivery = {
  id: 'del1',
  conversationId: 'c1',
  createdAt: 1700000000000,
  state: 'unknown',
  text: SAMPLE_USER_MSG.content,
  command: 'chat_send_message',
}

const SAMPLE_ASSISTANT_MSG: Message = {
  id: 'a1',
  role: 'assistant',
  content: '## Summary\n\nI inspected the module and found **one** improvement.\n\n```ts\nexport const ok = true\n```',
  reasoning: 'Checking AST nodes and imports before proposing patch.',
  streaming: true,
  diffId: 'diff_turn_9',
  tools: [
    {
      id: 'tool1',
      name: 'bash',
      status: 'completed',
      arguments: '{"command":"git status"}',
      output: 'On branch feat/nsh-rebuild',
    },
  ],
  createdAt: 1700000001000,
}

const SAMPLE_SUBAGENTS: Subagent[] = [
  {
    id: 'sub1',
    name: 'Code Verifier',
    status: 'running',
    activity: 'Running unit tests',
    threadId: 'child_thread_7',
    currentTaskId: 'task_7',
    cancellable: true,
  },
]

const SAMPLE_APPROVAL: Pending = {
  conversationId: 'c1',
  interactionId: 'int_approve_1',
  runId: 'run_1',
  kind: 'approval',
  createdAt: 1700000002000,
  title: 'Run shell command',
  target: 'rm -rf dist && npm run build',
  details: 'Cleans build artifacts and compiles release bundle',
  sensitivity: 'high',
  source: 'builtin',
}

const SAMPLE_QUESTION: Pending = {
  conversationId: 'c1',
  interactionId: 'int_q_1',
  runId: 'run_1',
  kind: 'input',
  createdAt: 1700000003000,
  title: 'Deployment preferences',
  questions: [
    {
      id: 'q_env',
      prompt: 'Which target environment?',
      allowMultiple: false,
      allowCustom: true,
      required: true,
      options: [
        { id: 'staging', label: 'Staging (Recommended)', description: 'Safe pre-prod verification' },
        { id: 'prod', label: 'Production', description: 'Live traffic' },
      ],
    },
    {
      id: 'q_note',
      prompt: 'Release note',
      allowMultiple: false,
      allowCustom: true,
      required: false,
      options: [],
      valueSchema: { type: 'string' },
    },
  ],
}

const SAMPLE_FILES: FileEntry[] = [
  { path: 'src', title: 'src', dir: true },
  { path: 'src/app.ts', title: 'app.ts', dir: false },
  { path: 'README.md', title: 'README.md', dir: false },
]

function HarnessApp() {
  const scene = signal<string>('messages')
  const lastEvent = signal<string>('idle')
  const composerText = signal<string>('')
  const quoted = signal<string | undefined>('> Quoted line from assistant')
  const selectedFile = signal<string | undefined>(undefined)

  void Storage.getItem('harness:scene').then((saved) => {
    if (saved) scene.set(saved)
  })

  return (
    <View style={{ flex: 1, backgroundColor: '#fcfbf9' }}>
      {/* Scene Switcher + Event Readout */}
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 6,
          padding: 8,
          borderBottomWidth: 1,
          borderColor: '#e6e4df',
        }}
      >
        {(['messages', 'interactions', 'workstate', 'composer', 'diff', 'files', 'terminal'] as const).map(
          (name) => (
            <Button
              testID={`scene-${name}`}
              onPress={() => scene.set(name)}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 8,
                backgroundColor: scene() === name ? '#edf2ff' : '#f4f3ef',
              }}
            >
              <Text style={{ fontSize: 12 }}>{name}</Text>
            </Button>
          ),
        )}
      </View>

      <Text testID="harness-event" style={{ fontSize: 12, paddingHorizontal: 10, paddingVertical: 4 }}>
        EVENT:{lastEvent()}
      </Text>

      <If when={scene() === 'messages'}>
        <Scroll style={{ flex: 1 }}>
          <UserMessageCard
            message={SAMPLE_USER_MSG}
            delivery={SAMPLE_DELIVERY}
            zh={false}
            testID="test-user"
            onOpenFile={(p) => lastEvent.set(`openFile:${p}`)}
            onOpenConversation={(id) => lastEvent.set(`openConv:${id}`)}
            onReconcileDelivery={(d) => lastEvent.set(`reconcile:${d.id}`)}
            onRestoreDelivery={(d) => lastEvent.set(`restore:${d.id}`)}
          />
          <AssistantMessageCard
            message={SAMPLE_ASSISTANT_MSG}
            subagents={SAMPLE_SUBAGENTS}
            zh={false}
            testID="test-assistant"
            onOpenDiff={(id) => lastEvent.set(`openDiff:${id}`)}
            onOpenThread={(id) => lastEvent.set(`openThread:${id}`)}
            onCancelSubagent={(id) => lastEvent.set(`cancelSub:${id}`)}
            onQuote={(q) => lastEvent.set(`quote:${q.slice(0, 12)}`)}
            onFork={(id) => lastEvent.set(`fork:${id}`)}
          />
        </Scroll>
      </If>

      <If when={scene() === 'interactions'}>
        <Scroll style={{ flex: 1 }}>
          <ApprovalCard
            pending={SAMPLE_APPROVAL}
            cwd="/workspace/kivio"
            hostLabel="MacBook Pro"
            zh={false}
            testID="test-approval"
            onAnswer={(approved) => {
              lastEvent.set(`approval:${approved}`)
            }}
          />
          <QuestionCard
            pending={SAMPLE_QUESTION}
            hostLabel="MacBook Pro"
            zh={false}
            testID="test-question"
            onAnswer={(ans: Answers) => {
              lastEvent.set(`question:${JSON.stringify(ans)}`)
            }}
          />
        </Scroll>
      </If>

      <If when={scene() === 'workstate'}>
        <Scroll style={{ flex: 1 }} contentStyle={{ gap: 10, padding: 8 }}>
          <WorkProgressStrip
            todos={SAMPLE_TODOS}
            plan={SAMPLE_PLAN}
            goal={SAMPLE_GOAL}
            zh={false}
            testID="test-workstrip"
            onCopyPlan={() => lastEvent.set('copiedPlan')}
          />
          <ContextUsageCard
            usage={{ usedTokens: 42000, contextWindowTokens: 200000, cacheReadTokens: 15000 }}
            compactionError="Rate limited"
            zh={false}
            testID="test-context"
            onCompact={() => lastEvent.set('compact')}
            onClear={() => lastEvent.set('clear')}
          />
          <CompactionDivider marker={SAMPLE_COMPACTION} zh={false} testID="test-compaction" />
        </Scroll>
      </If>

      <If when={scene() === 'composer'}>
        <View style={{ flex: 1, justifyContent: 'flex-end' }}>
          <AiComposer
            value={composerText()}
            quotedText={quoted()}
            runtimeLabel="Claude · Sonnet 4"
            zh={false}
            testID="test-composer"
            skills={[{ id: 'sk_tdd', name: 'TDD Workflow', description: 'Write tests first' }]}
            files={[{ path: 'src/app.ts', dir: false }]}
            threads={[
              {
                id: 'conv_prev_99',
                title: 'NSH Architecture',
                updatedAt: 1700000000000,
                createdAt: 1700000000000,
              },
            ]}
            queuedFollowUps={[
              { id: 'q1', text: 'Also check dark mode', uploads: [], createdAt: 1700000000000 },
            ]}
            onChangeText={(t) => composerText.set(t)}
            onClearQuote={() => {
              quoted.set(undefined)
              lastEvent.set('quoteCleared')
            }}
            onSend={(payload) => {
              lastEvent.set(`sent:${payload.text}`)
              composerText.set('')
            }}
            onActionCommand={(id) => lastEvent.set(`action:${id}`)}
            onOpenRuntimePicker={() => lastEvent.set('openRuntime')}
            onInterruptAndSend={(item) => lastEvent.set(`interrupt:${item?.id ?? ''}`)}
          />
        </View>
      </If>

      <If when={scene() === 'diff'}>
        <UnifiedDiffViewer
          patch={SAMPLE_PATCH}
          zh={false}
          testID="test-diff"
          onQuote={(q) => lastEvent.set(`diffQuote:${q.slice(0, 20)}`)}
          onCopy={() => lastEvent.set('diffCopied')}
        />
      </If>

      <If when={scene() === 'files'}>
        <FileExplorerView
          currentPath="src"
          entries={SAMPLE_FILES}
          selectedFilePath={selectedFile()}
          selectedFileContent={selectedFile() ? 'export const hello = "world"\n' : undefined}
          zh={false}
          testID="test-files"
          onNavigateDir={(dir) => lastEvent.set(`navDir:${dir}`)}
          onSelectFile={(entry) => {
            selectedFile.set(entry.path)
            lastEvent.set(`selectFile:${entry.path}`)
          }}
          onQuoteFile={(q) => lastEvent.set(`quoteFile:${q.slice(0, 16)}`)}
          onClosePreview={() => selectedFile.set(undefined)}
        />
      </If>

      <If when={scene() === 'terminal'}>
        <NativeTerminalView
          title="zsh — kivio-mobile"
          status="connected"
          initialOutput="$ echo ready\r\nready\r\n"
          zh={false}
          testID="test-terminal"
          onData={(data) => lastEvent.set(`termData:${JSON.stringify(data)}`)}
          onCloseSession={() => lastEvent.set('termClosed')}
        />
      </If>
    </View>
  )
}

mount(HarnessApp)
