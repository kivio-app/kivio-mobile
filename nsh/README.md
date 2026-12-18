# Kivio on Native Shell (NSH 0.10.0)

Native multi-platform rebuild of **Kivio Mobile** powered by **Native Shell (`nsh 0.10.0`)** — combining fine-grained TSX Signals (`App.tsx`, `src/`, `packages/`) with a native Rust `nshm` transport crate (`ext/kivio-native/`).

## Architecture Overview

```text
nsh/
├── App.tsx                       # Root application wiring (AdaptiveShell, ⌘K Quick Switcher, lifecycle, deep links)
├── App.test.tsx                  # Full-app headless E2E test suite (phone + wide SplitView)
├── ARCHITECTURE.md               # Verified NSH 0.10.0 API reference & track contracts
├── nsh.json                      # App manifest (`app.kivio.mobile`, URL schemes, kivio-native path dep)
├── ext/kivio-native/             # Track A · Native Rust nshm crate (KivioTransport)
│   └── src/                      # Private vault, P-256 DPoP & host key pinning, HTTPS + proxy, WS stream, LAN mDNS
├── packages/
│   ├── kivio-ui/                 # Track B · Reusable Kivio Paper-Warmth × T3 design system over `nsh/base`
│   └── kivio-ai-chat/            # Track C · Reusable AI Agent chat, streaming Markdown, composer, approvals & dev inspector
└── src/
    ├── core/                     # Track D · Reactive Signals domain store, multi-host Session, outbox, cache & offline Demo Mode
    └── screens/                  # Track E · Home, Bots, Workspace, Conversation, Development, Tasks & Connect/Settings
```

### Reusable Packages

- **`ext/kivio-native`** (`kivio-native`): Rust `nshm` crate providing atomic `0o600` private storage, RFC 9449 P-256 DPoP proofs, SPKI host pinning, HTTP/HTTPS/SOCKS5 proxy routing with CIDR/wildcard bypass, generation-isolated WebSocket streaming (`tokio-tungstenite` + `rustls`), and `_kivio._tcp.local.` LAN mDNS discovery.
- **`packages/kivio-ui`**: Cross-platform design system (`KivioProvider`, `AdaptiveShell` with phone tab bar + `>= 680pt` `SplitView` sidebar rail, `KivioSheet`, `KivioDialog`, `QuickSwitcherDialog`, `DeviceEmblem`, `BotFace`, `ProjectBadge`, `Glyph`, `Row`, `SurfaceCard`, `Segments`, `FilterPill`, `SearchBar`, `ConnectionStatus`).
- **`packages/kivio-ai-chat`**: Reusable AI agent UI kit (`UserMessageCard`, `AssistantMessageCard` on native `<TextView options={{ streaming: true }}>`, `ReasoningFold`, `TurnWorkLog`, `DelegationCard`, `ApprovalCard`, `QuestionCard`, `WorkProgressStrip`, `ContextUsageCard`, `CompactionDivider`, `AiComposer` with `/` `$` `@` popovers, `UnifiedDiffViewer` on native `<DiffView>`, `FileExplorerView`, and `NativeTerminalView` on native `<Terminal>`).

## Commands

Run from inside `nsh/`:

```sh
# Type-check Rust crate + TypeScript 7 (tsgo) and regenerate `.nsh/types/kivio-native.d.ts`
nsh check

# Run Rust cargo tests + all headless TSX/TS test suites (core, kivio-ui, kivio-ai-chat, screens, App E2E)
nsh test

# Bundle to QuickJS bytecode
nsh build

# Run with hot reload on your target platform
nsh dev                       # default desktop host
nsh run --target macos        # macOS AppKit window
nsh run --target ios          # iOS simulator (requires Xcode)
nsh run --target android      # Android emulator/device (requires Android SDK)
nsh run --target web          # Browser dev server
nsh run --target tui          # Terminal UI

# Package standalone native builds
nsh package --target macos    # or ios, android, windows, linux, web
```

## Offline Demo Mode

On first launch without paired hosts, tap **先体验一下 (Try Offline Demo)** on the Welcome screen to explore the entire app (multi-host computers, Bots, live streaming replies, inline Approvals & Questions, WorkProgressStrip, Unified Diff/Commits/Branches, File Explorer, Terminal, Tasks, and Settings) with zero backend setup.
