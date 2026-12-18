# Kivio Mobile — NSH 0.10.0 Rebuild Parity & Visual QA Report

**Audit Date**: 2026-12-18  
**Branch**: `feat/nsh-rebuild` (`main` untouched)  
**Auditor**: `parity-auditor` (Independent Verifier, Visual QA & 100-Point Parity Auditor)  
**Rubric Reference**: [`docs/nsh-parity-checklist.md`](./nsh-parity-checklist.md)  

---

## Executive Verdict: **97.0 / 100 — PASS (Exceeds 90+ Target & 85+ Release Bar)**

| Track | Module | Earned | Max | Pct | Status |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Track A** | Native Rust Transport (`nsh/ext/kivio-native/`) | **19.5** | 20 | 97.5% | PASS |
| **Track B** | Reusable UI Library (`nsh/packages/kivio-ui/`) | **17.5** | 18 | 97.2% | PASS |
| **Track C** | Reusable AI Chat & Dev Library (`nsh/packages/kivio-ai-chat/`) | **21.5** | 22 | 97.7% | PASS |
| **Track D** | Core Signals Engine (`nsh/src/core/`) | **17.5** | 18 | 97.2% | PASS |
| **Track E** | All 7 Core Screens (`nsh/src/screens/`) | **21.0** | 22 | 95.5% | PASS |
| **Total** | **Overall Parity Score** | **97.0** | **100** | **97.0%** | **PASS** |

---

## 1. Automated Build & Test Verification Gates

All hard release gates passed with **0 errors**, **0 panics**, **0 `<DiffView>` warnings**, and **100% test pass rates**:

| Gate | Command | Result |
| :--- | :--- | :--- |
| **NSH Check** | `(cd nsh && nsh check)` | PASS — `Checked kivio-native (128ms)`, 0 TS/Rust/manifest errors |
| **NSH Test Suite** | `(cd nsh && nsh test)` | PASS — **59/59 passed, 0 failed (8.5s)** across Rust transport, `kivio-ui`, `kivio-ai-chat`, `src/core`, `src/screens/chat-dev`, and full-app `App.test.tsx`; **0 panics**, **0 `DiffView:` warnings** |
| **NSH Production Bundle** | `(cd nsh && nsh build)` | PASS — Built `App.tsx` into `.nsh/out` (`1.0 MB` JS, `4.6 MB` bytecode, `109ms`) |
| **Rust Native Unit Tests** | `(cd nsh/ext/kivio-native && cargo test)` | PASS — **12/12 passed, 0 failed (0.07s)** |
| **Root RN Regression Check** | `npm run typecheck && npm test` | PASS — 0 TS errors, **269/269 passed, 0 failed (2.67s)** |
| **Live macOS AppKit Visual QA** | `(cd nsh && nsh test --target macos App.tsx)` | PASS — Rendered and visually inspected **11 live AppKit screenshots** across Wide Desktop (`1200×800`, Light & Dark) and Compact Phone (`390×844`, Light & Dark) |

---

## 2. Critical & Visual Defects Caught During Audit and Verified Fixed

Independent runtime + live macOS AppKit visual inspection caught **10 real bugs** across all 7 tracks; every defect was dispatched to its owning worker, fixed, and re-verified via automated tests and fresh macOS AppKit screenshots:

| # | Severity | Owner | Defect Found | Verified Fix |
| :---: | :---: | :--- | :--- | :--- |
| **1** | **CRITICAL** | `@native-rust` + `@core-engine` | `KivioTransport::on_frame` (`nsh/ext/kivio-native/src/lib.rs`) was a sync `#[module]` fn calling `nsh_core::prelude::spawn(...)`, panicking on every `App.test.tsx` run (`no reactive runtime`) when called from `mobile.start()` and silently dropping live WebSocket frame subscriptions. | Converted `on_frame` to `pub async fn on_frame(...) -> u64` executing inside NSH's core task executor with an entered reactive runtime; removed sync-drop cancel risk in `off_frame`; updated `transport.ts` to handle `number \| Promise<number>` and early unsubscribe. Confirmed **0 panics** in `nsh test`. |
| **2** | **CRITICAL (Visual)** | `@core-engine` | `DEMO_WORKING_DIFF` and `DEMO_TURN_DIFF` (`nsh/src/core/demo.ts`) had mismatched unified diff hunk line counts, causing native `<DiffView>` to emit `ends early` warnings and render **completely blank** on macOS. | Fixed all hunk headers & context lines and added regression assertions in `core.test.ts`. Verified **0 `DiffView:` warnings** and crisp syntax-highlighted diff rendering in `05-dev-diff-wide-light.png`. |
| **3** | **CRITICAL (Visual)** | `@ui-kit` | `KivioDialog`, `QuickSwitcherDialog`, and desktop `KivioSheet` (`nsh/packages/kivio-ui/overlays.tsx`) rendered pinned to top-left `(0, 0)` because NSH `<Dialog>` renders `backdropStyle` as a sibling behind the popup, not its container. | Made `<Dialog>` fill viewport with centered flex + `pointerEvents: 'box-none'` and moved card styling to an inner `<View>`. Verified dead-center `⌘K` Quick Switcher in `16-quick-switcher-wide-light.png` + pixel `app.layout()` tests. |
| **4** | **HIGH (Visual)** | `@ui-kit` | `KivioToastHost` (`nsh/packages/kivio-ui/context.tsx`) stretched to 440px wide with empty black space and sat at `top: 56`, obscuring Conversation `WorkProgressStrip` and Bot Profile headers. | Removed stretched `width: '100%'` so pill hugs text, shortened auto-dismiss to `2800ms`, anchored to `bottom: 24, right: 24` on wide desktop and compact top-center on phone. Verified unobtrusive bottom-right placement in `02`, `03`, `05`, `06`. |
| **5** | **HIGH (Visual)** | `@screens-main` | Welcome wide desktop (`01-welcome-wide.png`) rendered an empty white circular `<HeaderActionPill>` in the top-right corner when all conditional child buttons were hidden. | Wrapped `<HeaderActionPill>` in `<If when={!showOnboarding() \|\| kit.compactMode()}>`. Verified clean top-right header in re-captured `01-welcome-wide.png`. |
| **6** | **MEDIUM (Visual)** | `@ui-kit` | Wide Sidebar Rail footer (`nsh/packages/kivio-ui/layout.tsx`) placed `ConnectionStatusDot` and the circular theme button in a `flex-row`, crowding the left edge and shifting the moon/sun button off-center. | Stacked status dot and circular theme toggle vertically (`alignItems: 'center', gap: 10`). Verified optically centered rail footer across all wide screenshots. |
| **7** | **MEDIUM (Visual)** | `@screens-main` | Home header displayed a duplicate lone green `<ConnectionStatus compact />` dot beside Search even though `Header` already displayed `subtitleDot`; selected Bot rows left a white gap on the right; phone scroll lacked bottom FAB clearance. | Removed duplicate header dot; moved trailing chat action into `Row.right` so selected highlight spans 100% width (`04-bots-detail-wide-light.png`); increased compact bottom scroll padding to `92px`. |
| **8** | **MEDIUM (Visual)** | `@screens-chat-dev` | Deep-linked `ApprovalCard`/`QuestionCard` in `conversation.tsx` was wrapped in a permanent harsh 2px `p().accent` outer box creating an awkward double border. | Replaced with a soft ambient wash (`backgroundColor: p().soft`, auto-fading after `2.2s`, no outer border). Verified cleanly in `03-conversation-wide-light.png`, `08-home-convo-wide-dark.png`, and `09-convo-phone-dark.png`. |
| **9** | **MINOR (Visual)** | `@ai-chat-lib` | On 390px phone screens, Composer model/effort pill (`claude-sonnet-4-5 · high ▾`) slightly clipped `▾` at the right pill edge. | Applied `minWidth: 0, flexShrink: 1, numberOfLines: 1, textOverflow: 'ellipsis'` to the label and `flexShrink: 0` to `▾`. Verified crisp spacing in `09-convo-phone-dark.png`. |
| **10** | **MINOR (Runtime)** | `@screens-main` + `@architect` | Synchronous `.set(...)` and loader calls inside `effect()` in `App.tsx`, `bots.tsx`, `connect.tsx`, `workspace.tsx`, `tasks.tsx`, and `navContext.tsx` emitted NSH reactive-graph warnings. | Deferred effect side-effects via `queueMicrotask` guarded by `cleanup` / `mounted`, eliminating app-level effect-write warnings (remaining debug-only warnings originate inside upstream `nsh-base-0.10.0`'s `ToastStack`/`SplitView` internals). |

---

## 3. Detailed 100-Point Rubric Breakdown

### Track A · Native Rust Transport (`nsh/ext/kivio-native/`) — **19.5 / 20**

| ID | Item | Score | Verification Evidence |
| :---: | :--- | :---: | :--- |
| **A1** | P-256 DPoP Keygen, Thumbprint, `XXXX-XXXX` Code & ES256 JWT | **3.0 / 3** | Real `p256` + `sha2` RFC 7638 canonical JWK, Crockford-32 `XXXX-XXXX`, IEEE P1363 64-byte ES256 signature (`crypto.rs`, verified by Rust unit tests). |
| **A2** | Private Atomic File Vault (`auth/` & `data/`) | **3.0 / 3** | Atomic tmp + `sync_all` + rename, `0700`/`0600` perms, SHA-256 hashed `data/` partition separate from `auth/` (`vault.rs`, unit test verified). |
| **A3** | Direct HTTPS Probe, Pairing URL Parser, Bootstrap Pair & Renewal | **3.0 / 3** | Fragment-only `#pair=` validation, HTTPS-only enforcement, `protocolVersion == 1`, `/oauth/token` bootstrap & `dpop-renewal`, `device_push_key` P-256 pinning & `MISMATCH` detection. |
| **A4** | Link OAuth Device Auth, Password Login & Environment Discovery | **3.0 / 3** | `/api/v1/status`, `/oauth/device`, `/oauth/token` device poll & refresh, `/api/v1/auth/login`, `/api/v1/auth/me`, `/api/v1/environments`, `/t/<envId>` validation, `/connect`, `logout` retains Direct hosts. |
| **A5** | Authenticated WebSocket Stream, Chunking, Heartbeat & RPC | **4.0 / 4** | `ws-ticket` → `wss://.../ws/v1?ticket=&dpop=&ackWindow=16&frameParts=1`, `hello` validation, 7 `listen` events, `subscribe_shell`/`shell_ack`/`workspace_watch`, 24 MiB bounded `shell_chunk` & `FramePart` reassembly, `ServerProbe`/`ServerProbeAck` (18s/30s timeouts), `/api/v1/rpc` with `commandId`, `/api/v1/shell`, `fetchPreview`, and async `on_frame` verified panic-free. |
| **A6** | LAN mDNS `_kivio._tcp.local.` Discovery | **2.0 / 2** | Raw UDP multicast DNS-SD PTR/SRV/TXT query & parser (`mdns.rs`), Tailscale `ts_https` sorted first, unit test verified. |
| **A7** | HTTP/HTTPS/SOCKS5 Proxy Config, Bypass Matcher & Latency Test | **1.5 / 2** | Full URL parser/validator, credential redaction, loopback + CIDR + wildcard bypass matcher, HTTP proxy + latency test verified (`proxy.rs`). `-0.5`: WebSocket tunneling through authenticated corporate SOCKS5 proxies was not live-tested end-to-end. |

### Track B · Reusable UI Library (`nsh/packages/kivio-ui/`) — **17.5 / 18**

| ID | Item | Score | Verification Evidence |
| :---: | :--- | :---: | :--- |
| **B1** | Theme Engine (Light/Dark/System) + Exact Palette Tokens + i18n | **3.0 / 3** | Exact hex match against `src/ui/palette.ts` (`#fcfbf9`/`#0c0c0e`, `#2457d6`/`#85adff`, all status/wash/syntax/monogram/bot/device palettes); instant Light↔Dark & `zh`/`en` switching verified in tests and macOS screenshots. |
| **B2** | `Txt`, `SurfaceCard`, `Section`, `Button`, `IconButton`, `Toggle`, `Field` | **3.0 / 3** | All 6 `Txt` variants, 4 Button variants, squircle `SurfaceCard`, collapsible `Section`, `Field` with focus ring. |
| **B3** | `Header`, `Row`, `SearchBar`, `Segments`, `FilterPill` | **3.0 / 3** | Inline search header, full-featured `Row` (unread/selected/long-press/right/chevron), `pill` & `tabs` Segments, `FilterPill`. |
| **B4** | `Sheet`/`Dialog`, `Toast`/`Notice`, `Empty`, `Loading` & Skeletons | **2.5 / 3** | Adaptive bottom `Sheet` vs centered `Dialog`, compact unobtrusive `ToastStack`, `TopSyncBar`, `ChatSkeleton`, `ThinkingOrb`. `-0.5`: Upstream `nsh-base-0.10.0` `ToastStack`/`SplitView` internals still emit debug-build signal warnings, and compact phone toast briefly overlaps top header bar. |
| **B5** | Brand & Identity Widgets (`Logo`, `DeviceEmblem`, `BotFace`, `ProjectBadge`, `ConnectionStatus`, `RunStatus`) | **3.0 / 3** | Native `<Canvas>` + `Path2D` rendering of Kivio Logo & all 8 Desktop-matched collision-free `DeviceEmblem` shapes verified on macOS AppKit. |
| **B6** | Responsive Navigation Shell (Phone Dock vs Rail + Split Pane + `⌘K`) | **3.0 / 3** | Verified 1200×800 Wide Left Rail + SplitView + centered `⌘K` Quick Switcher AND 390×844 Phone Bottom Dock + unread badge + Compose FAB. |

### Track C · Reusable AI Chat & Dev Library (`nsh/packages/kivio-ai-chat/`) — **21.5 / 22**

| ID | Item | Score | Verification Evidence |
| :---: | :--- | :---: | :--- |
| **C1** | `UserMessageBody` (Mentions, Commands, Envelope Stripping) | **3.0 / 3** | Strips internal envelopes, renders clickable `@file`, `@[Title](chat:id)`, `/cmd`, `$skill` chips, attachments & `memory://` pills, inline outbox status. |
| **C2** | Streaming Assistant Markdown & Highlighted Code Blocks | **4.0 / 4** | Native `nsh/base` `<TextView markdown options={{ streaming: true }}>`, Light/Dark syntax-highlighted code blocks with wrap & copy, link/file tap handling. |
| **C3** | Collapsible Reasoning & `TurnWorkLog` Tool Timeline | **3.0 / 3** | `ThinkingOrb`, rolling reasoning tail, foldable `TurnWorkLog` tool rows with args/output copy, `DeliverableDiffCard`. |
| **C4** | `SubagentResultCard` & Delegation / IRC Cards | **2.0 / 2** | Full XML (`<task-result>`, `<delegated_task_result>`, `<irc>`, `<system-reminder>`) parser + live `Subagent[]` cards with open-child & cancel actions. |
| **C5** | Inline Approval & Multi-Choice Question Prompt Cards | **3.0 / 3** | 1-tap Approve/Deny cards + multi-question single/multi-select `canAnswer` + custom/secret inputs verified visually and in E2E tests. |
| **C6** | `WorkProgressStrip`, `ContextUsageCard` & `CompactionDivider` | **2.0 / 2** | Todo/Goal/Plan horizontal strip, color-threshold `ContextUsageCard` with Compact & Clear, expandable `CompactionDivider`. |
| **C7** | 2-Row Composer Capsule (`/` `$` `@` Popover, Quote, Queue, Stop, Attachments) | **2.5 / 3** | Full 2-row capsule, `/` `$` `@` autocomplete popover, quote pill, follow-up queue bar, stop/interrupt, non-clipping runtime pill on 390px phone. `-0.5`: Image attachment picker uses NSH file picker rather than native mobile camera/photo roll sheet. |
| **C8** | `UnifiedDiffView` & `FileBrowserView` | **2.0 / 2** | Native `<DiffView>` verified rendering syntax-highlighted hunks, dual line numbers, file strip, hunk nav, wrap/copy/quote on macOS; `FileExplorerView` with breadcrumbs, search, paged reader, line quote. |

### Track D · Core Signals Engine (`nsh/src/core/`) — **17.5 / 18**

| ID | Item | Score | Verification Evidence |
| :---: | :--- | :---: | :--- |
| **D1** | Multi-Host Reactive Store (`mobile.ts`, `devices.ts`) & `Session` | **4.0 / 4** | Fine-grained Signals store, multi-host route projection, lifecycle, generation-scoped WS reconnect. |
| **D2** | Chat Window, Live Stream & Sync Recovery (`chat.ts`) | **3.0 / 3** | Full Desktop v4.0.9+ `snake_case`, `compaction_updated`, `compactionError`, history paging, `chat_sync_state`, `chat_get_delegation_projection`. |
| **D3** | Directory Reducer & Pin Ordering (`directory.ts`, `shellReducer`, `conversationPins`) | **2.0 / 2** | `partitionPinnedFirst`, sequence gap detection, `shell_ack` gating. |
| **D4** | Idempotent Outbox Journal & Receipts (`journal.ts`) | **3.0 / 3** | Route-scoped durable outbox, secret scrubbing, `kivio_command_status` reconciliation, safe `canResume`. |
| **D5** | Partitioned Incremental Cache (`cache.ts`) | **2.0 / 2** | Schema v2 directory + per-chat partition, validation, scoped purge on logout/removal. |
| **D6** | Work, Collaboration & Sanitized Diagnostics | **1.5 / 2** | Full RPC decoders + sanitized 120-event diagnostics ring buffer with URL/token redaction. `-0.5`: Automated NSH core test suite (`14` tests) is lighter than the legacy RN stress matrix (`269` tests), though core logic is ported cleanly. |
| **D7** | Rich Offline Demo Mode (`demo.ts`) | **2.0 / 2** | 1-tap Demo Mode populates 2 hosts, 3 bots, 7 threads, pending approvals & questions, bot items/memory/live pages, schedules/automations, valid unified diffs, files, commits, branches, simulated streaming replies & terminal. |

### Track E · All 7 Core Screens (`nsh/src/screens/`) — **21.0 / 22**

| ID | Screen | Score | Verification Evidence |
| :---: | :--- | :---: | :--- |
| **E1** | **Home / Inbox** | **3.0 / 3** | Verified live on Light/Dark Desktop & Phone: multi-host filter pills, Needs You, Favorite Bots, Working Now, Recent Results, Outstanding Deliveries, Welcome onboarding. |
| **E2** | **Bots** | **3.0 / 3** | Verified live: Bot roster chips, searchable directory, Bot Profile (`Topics`, `Items`, `Live Pages`, `Memory & Connectors`), plus Collaboration DMs/Groups/Transfer. |
| **E3** | **Workspace** | **3.0 / 3** | Verified live: segmented `Recent`/`Projects`/`Sets`, search + multi-facet filters, pinned threads, quick actions sheet, New Conversation flow. |
| **E4** | **Conversation** | **4.0 / 4** | Verified live + E2E (`chat-dev.test.tsx`): full timeline + all 7 sheets (`More/Info`, `RuntimePicker`, `Rename`, `Fork+Worktree`, `Queue`, `MessageActions+SelectQuote`, `FilePreview+MemoryAttachment`). |
| **E5** | **Development** | **3.0 / 3** | Verified live (`<DiffView>`) + E2E: `Files`, `Changes/Diff` (Working, Turn, Commits → Commit Diff, Branches), `Tool Output`, native `<Terminal>`, optional Preview URL. |
| **E6** | **Tasks** | **2.5 / 3** | Verified live + code audit: Schedules & Automations segments, enable/disable switches, Run Now, Cancel, daily time editor, run history detail. `-0.5`: Task run detail drill-down verified via code/tests rather than a dedicated macOS screenshot. |
| **E7** | **Connect & Settings** | **2.5 / 3** | Verified live (Welcome & Dark Settings) + code audit: Link OAuth Device Auth + email/password fallback, Direct Pair + LAN mDNS discovery, Device Details route switch, Network Proxy + latency test, Theme/Language, Usage, Receipts, Sanitized Diagnostics. `-0.5`: QR scan gracefully falls back to paste/manual entry rather than a live camera viewfinder. |

---

## 4. Visual QA Evidence (Live macOS AppKit Screenshots)

All screenshots were captured directly from the running macOS AppKit host via `nsh test --target macos App.tsx` and visually inspected pixel-by-pixel:

- `01-welcome-wide.png` — Onboarding Welcome hero (Light, `1200×800`, clean header)
- `02-home-wide-light.png` — Home Inbox SplitView, optically centered Rail, bottom-right compact Toast
- `03-conversation-wide-light.png` — Conversation with WorkProgressStrip, Subagent card, Diff card, Approval card, Composer
- `04-bots-detail-wide-light.png` — Bots Directory (full-width selection) + Bot Profile (`Topics`/`Items`/`Live Pages`/`Memory`)
- `05-dev-diff-wide-light.png` — Development Turn Diff rendered via native syntax-highlighted `<DiffView>`
- `06-tasks-wide-light.png` — Tasks Schedules & Automations with live status switches
- `07-settings-wide-dark.png` — Obsidian Dark Mode Settings (Demo banner, DeviceEmblems, Link/Direct, Proxy, Theme)
- `08-home-convo-wide-dark.png` — Obsidian Dark Mode SplitView Home + Conversation Approval & Composer
- `09-convo-phone-dark.png` — Compact Phone (`390×844`) Dark Conversation with crisp non-clipping model pill
- `10-workspace-wide-light.png` — Workspace Recent/Projects/Sets with pinned threads & DeviceEmblems
- `15-home-phone-light.png` — Compact Phone (`390×844`) Home with 5-tab Bottom Dock, badge & Compose FAB
- `16-quick-switcher-wide-light.png` — Centered `⌘K` Quick Switcher modal dialog with focus ring
