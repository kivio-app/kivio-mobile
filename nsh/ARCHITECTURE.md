# Kivio NSH Architecture & Verified NSH 0.10.0 API Reference

> Branch: `feat/nsh-rebuild` (existing React Native code in `src/`, `modules/`, `App.tsx` stays intact as live reference).
> Runtime: **Native Shell (NSH) `0.10.0`** (`/opt/homebrew/bin/nsh`), mixed template (`TSX` on QuickJS + local Rust `nshm` crate in `ext/kivio-native/`).

---

## 1. Directory Layout & Strict Phase-2 File Ownership Map

All parallel Phase-2 workers MUST stay strictly inside their owned directories and compile against the shared contract files already scaffolded under `nsh/src/core/` and `nsh/packages/`.

```text
nsh/
├── nsh.json                     # App manifest (id: app.kivio.mobile, schemes, kivio-native dep)
├── tsconfig.json                # Extends ./.nsh/tsconfig.json (includes **/*.ts, **/*.tsx)
├── ARCHITECTURE.md              # This file (verified NSH 0.10.0 API cheat sheet + contracts)
├── App.tsx                      # Entry point (updated during integration phase)
├── App.test.tsx                 # Headless NSH E2E test suite
├── ext/
│   └── kivio-native/            # [OWNER: Track A · Rust Native Transport]
│       ├── Cargo.toml           # nsh-core = "0.10.0", nsh-base = { version = "0.10.0", default-features = false }
│       └── src/lib.rs           # #[native_module("kivio-native")] exporting KivioTransport
├── packages/
│   ├── kivio-ui/                # [OWNER: Track B · Reusable NSH UI Design System]
│   │   ├── tokens.ts            # Shared Kivio Paper-Warmth x T3 Light/Dark palette & kivioTheme
│   │   └── index.ts             # Barrel exports for UI primitives, responsive layout shell, emblems
│   └── kivio-ai-chat/           # [OWNER: Track C · Reusable NSH AI Agent Chat & Dev Inspector]
│       └── index.ts             # Barrel exports for chat timeline, markdown, composer, approvals, diff, files
└── src/
    ├── core/                    # [OWNER: Track D · Reactive Signals Engine & Domain Store]
    │   ├── chatProtocol.ts      # Shared Desktop Kivio v1 protocol types (read-only contract)
    │   ├── transport.ts         # Shared Transport + NativeTransportBridge contract (read-only contract)
    │   ├── types.ts             # Shared domain types + Mobile interface (read-only contract)
    │   └── index.ts             # Barrel exports
    └── screens/                 # [OWNER: Track E · All 7 Core Screens + Navigation]
        └── index.ts             # ScreenRoute & ScreenContext contracts + screen exports
```

**Import Convention for Local Packages:**
Use clean relative imports across `nsh/` (e.g. `import { ... } from '../../packages/kivio-ui'` or `import type { Chat } from '../core/types'`). Do NOT invent custom `tsconfig.json` path aliases without verifying NSH's bundler; relative imports work identically in `tsgo` (`nsh check`), `nsh build`, and `nsh test`.

---

## 2. Verified NSH 0.10.0 API Cheat Sheet (Copied from `.nsh/types/` & `nsh-core 0.10.0`)

> **CRITICAL PITFALLS — DO NOT GUESS SOLID/REACT NAMES!**
> - Signals are `signal()`, `computed()`, `effect()`, `batch()`, `untracked()`, `cleanup()`, `linkedSignal()`, `resource()`, `context()` from `"nsh"` — **NOT** `createSignal` / `createMemo` / `createEffect`!
> - Tailwind prop is `class="..."` and `classList={{ "opacity-50": busy() }}` — **NOT** `className`!
> - Control flow `<If when={...} else={...}>` and `<Each of={...} key={...}>` are **GLOBALS** (no import needed!).
> - Scroll container is `<Scroll>` from `"nsh"` — **NOT** `ScrollView`!
> - Text input is `<Input>` from `"nsh/base"` — **NOT** `TextInput`!
> - Streaming Markdown is `<TextView markdown={...} options={{ streaming: true }} />` from `"nsh/base"` — **NOT** `MarkdownStream`!
> - `<List each={...}>` recycles cells: **never** create per-item signals inside the row renderer; store per-item state keyed by id outside the row.
> - Every tag must be an imported component (or global `If` / `Each`); `JSX.IntrinsicElements` is empty (no `<div>` or `<span>`).

### 2.1 Core Runtime & Primitives (`import { ... } from "nsh"`)

#### Reactive Graph
```ts
import {
  signal,        // <T>(value: T, options?: { equals?: false | ((a: T, b: T) => boolean) }) => Signal<T>
                 // Read: count(), Write: count.set(next), count.update((n) => n + 1)
  computed,      // <T>(fn: (prev: T | undefined) => T) => Accessor<T>  (or async fn => Resource<T>)
  linkedSignal,  // <T>(fn: () => T) => Signal<T>
  effect,        // (fn: () => void | (() => void)) => void
  batch,         // <T>(fn: () => T) => T
  untracked,     // <T>(fn: () => T) => T
  cleanup,       // (fn: () => void) => void
  resource,      // <S, T>(source, fetcher, options?) => Resource<T> | InitializedResource<T>
  context,       // <T>(defaultValue: T) => Context<T>  (use Context.Provider and Context())
  split,         // <T, K>(props: T, keys: K) => [Pick<T, K[number]>, Omit<T, K[number]>]
  mount,         // <P>(app: Component<P>, props?: P) => () => void
  ErrorBoundary, // <ErrorBoundary fallback={(err, reset) => ...}>{children}</ErrorBoundary>
  Loading,       // <Loading fallback={...}>{children}</Loading>
} from "nsh";
```

#### Global Control Flow (no import)
```tsx
// <If>: truthy conditional; function child gets narrowed accessor () => NonNullable<T>
<If when={activeHost()} else={<EmptyState />}>
  {(host) => <Text>{host().label}</Text>}
</If>

// <Each>: keyed reactive list; item() and index() are accessors
<Each of={items()} key={(item) => item.id}>
  {(item, index) => <Text>{index()}: {item().title}</Text>}
</Each>
```

#### Core Host Elements
```ts
import {
  View,    // Flexbox/Grid container (default flexDirection: column! Use class="flex-row" for row)
           // Props: class, classList, style, activeStyle, hoverStyle, focusStyle, disabledStyle,
           //        onPress, onLongPress, onContextMenu, selectable, selectionMenu, onSelectionChange,
           //        role, accessibilityLabel, accessibilityState, testID, ref
  Text,    // Text paragraph; nested <Text> is inline span, other elements are inline attachments!
           // Props: style (TextStyle: numberOfLines, textOverflow, fontSize, fontWeight, fontFamily, ...), onPress
  Scroll,  // Native scroll view: horizontal?, contentClass?, contentStyle?, refreshing?, onRefresh?,
           // keyboardDismissMode?, keyboardShouldPersistTaps?, scrollbar?, onScroll?, ref: ScrollRef
  List,    // Virtualized recycling list:
           // each: readonly T[] | ReadonlyListSource<T>
           // keyExtractor?: (item: T, index: number) => string
           // header?, footer?, empty?, separator?
           // initialScrollIndex?, initialScrollAtEnd?, onLoadMore?, onLoadMoreAtStart?, onRefresh?, refreshing?
           // children: (item: () => T, index: () => number) => JSX.Element
           // ref: ListRef (scrollToOffset, scrollToIndex, scrollToEnd, measureScrollPosition)
  Image,   // src: string | ImageAsset, style: ImageStyle (objectFit, tintColor), Image.prefetch(), Image.getSize()
  Overlay, // Floating popover/menu/toast container: anchor?: ViewRef | Point | Bounds, placement?, align?,
           // offset?, margin?, onPressOutside?, onCancel?, onPosition?
  Canvas,  // 2D HTML Canvas API: <Canvas draw={(cx, size) => ...} /> + Path2D, OffscreenCanvas
  WebView, // Native WKWebView / Android WebView: src?, html?, baseUrl?, onMessage?, onLoad?, onError?, ref: WebViewRef
  Video,   // Native video player
} from "nsh";
```

#### Environment, Theme, Safe Area, Keyboard, System Modules (`"nsh"`)
```ts
import {
  // Reactive accessors (call as functions!)
  colorScheme,         // Accessor<"light" | "dark">
  setColorScheme,      // (scheme: "light" | "dark" | "system") => void
  token,               // <K extends keyof Tokens>(name: K) => Tokens[K]
  setTheme,            // (theme: Theme | null) => void  <-- pass kivioTheme!
  windowSize,          // Accessor<{ width: number; height: number }>
  horizontalSizeClass, // Accessor<"compact" | "regular">  (compact < 600pt, regular >= 600pt!)
  verticalSizeClass,   // Accessor<"compact" | "regular">
  safeArea,            // Accessor<{ top: number; right: number; bottom: number; left: number }>
  safeAreaInsets,      // () => Accessor<Edges>  (scoped to page/dialog!)
  keyboardFrame,       // Accessor<{ height: number; duration: number }>
  lifecycle,           // Accessor<"active" | "inactive" | "background">
  wakeCount,           // Accessor<number>
  network,             // Accessor<{ online: boolean; kind: NetworkKind; expensive: boolean; constrained: boolean; cellularData }>
  locale,              // Accessor<string>
  localeSettings,      // Accessor<LocaleSettings>
  reduceMotion,        // Accessor<boolean>
  pixelRatio,          // Accessor<number>
  platform,            // { name, os: "ios"|"android"|"macos"|"windows"|"linux"|"web", version, idiom, desktop, catalyst, select() }
  appInfo,             // () => { id, name, version, build, development }

  // Built-in native modules
  Storage,             // getItem(k), setItem(k,v), removeItem(k), keys(), clear(), on("change", fn) — async, up to 5 MB
  Clipboard,           // writeText(s), write({ text, html? }), readText(), hasText(), writeImage(src), readImage()
  Keyboard,            // Keyboard.dismiss()
  Picker,              // pickImages(opts?), pickFiles(opts?), pickFolder(opts?)
  Notifications,       // permission(), requestPermission(), show(opts), close(id), closeAll(), setBadge(n), on("press", fn)
  UrlScheme,           // url(), setUrl(url), on("open", fn), on("change", fn)
  openUrl,             // (url: string) => Promise<{ opened: boolean }>
  announce,            // (message: string) => void

  // Animation & Shortcuts
  Animated, Easing, LayoutAnimation, createAnimatedValue, createMotion, motions,
  keymap,              // keymap.bind("mod+k", handler, options?)
} from "nsh";
```

#### Safe-Area & Keyboard CSS `env()` in `style`:
```tsx
style={{
  paddingTop: "env(safe-area-inset-top)",
  paddingBottom: "calc(env(safe-area-inset-bottom) + env(keyboard-inset-height))",
}}
```

---

### 2.2 Built-in Standard & Platform Modules

- **Globals**: `fetch`, `Request`, `Response`, `Headers`, `FormData`, `Blob`, `File`, `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `AbortController`, `AbortSignal`, `WebSocket`, `crypto` (`randomUUID`, `randomBytes`, `createHash`, `createHmac`, `subtle`), `Buffer`, `process`, `setTimeout`, `setInterval`, `requestAnimationFrame`, `atob`, `btoa`.
- **`"websocket"`**: `connect(url, { headers? }) => Promise<WebSocketConnection>` (native WS with custom `Authorization`/`Cookie` headers!).
- **`"fs/promises"`**: `readFile`, `writeFile`, `readdir`, `exists`, `unlink`, `rmdir`, `mkdir`, `stat`, `rename`.
- **`"os"`**: `platform()`, `arch()`, `homedir()`, `EOL`.
- **`"process"`**: `dataDir`, `cacheDir`, `logFile`, `platform`, `arch`, `env`, `nextTick`.
- **`"nsh/i18n"`**: `t(key, opts?)`, `setLocale(tag | null)`, `availableLocales()`, `addTranslations({ en: {...}, zh: {...} })`.
- **`"nsh/mobile"`**:
  - `isAvailable: boolean` (true on iOS & Android)
  - `TabBar`: `<TabBar items={[{ title, icon, selectedIcon, badge }]} selectedIndex={i()} onChange={(e) => setI(e.index)} />`
  - `Icon`: `<Icon symbol="house" />` or `<Icon svg={markup} />`
  - `Haptics`: `Haptics.selection()`, `Haptics.impact("light" | "medium" | "heavy")`, `Haptics.notification("success" | "warning" | "error")`
  - `BackHandler`: `BackHandler.on("press", () => boolean | void)`, `BackHandler.exitApp()`
  - `AppSettings`: `AppSettings.available()`, `AppSettings.open()`
  - `InputAccessoryView`
- **`"nsh/desktop"`**:
  - `Window`: `<Window id="main" title="Kivio" defaultSize={{ width: 1180, height: 780 }}>{App}</Window>`
  - `Menu`: `Menu.setApplicationMenu(...)`, `Menu.popup(items, e.pagePosition)`

---

### 2.3 Unstyled Native Components (`import { ... } from "nsh/base"`)

> `nsh/base` components own native behavior, gestures, keyboard navigation, and accessibility, and leave visual styling to your Tailwind `class` / `style` props (e.g., `bg-card text-foreground border-border`).

| Component / API | Verified Exact Props & Usage |
|---|---|
| `Button` | `disabled?`, `selected?`, `busy?`, `expanded?`, `hasPopup?`, `hitSlop?`, `accessibilityLabel?`, `class?`, `style?`, `onPress?: () => void`, `children` |
| `Input` | `value?`, `defaultValue?`, `placeholder?`, `masked?`, `multiline?`, `readonly?`, `autoFocus?`, `keyboardType?`, `returnKeyType?`, `submitBehavior?: "submit" \| "blurAndSubmit" \| "newline"`, `onChange?: (e: { value: string }) => void`, `onSubmit?: (e: { text: string }) => void`, `onKeyPress?: (e: { key: string }) => void`, `onPaste?: (e: PasteEvent) => void`, `onCaretMove?: (e: CaretEvent) => void`, `onContentSizeChange?: (e: { size: Size }) => void`, `ref?: InputRef` (`focus()`, `blur()`, `insertText()`, `commitComposition()`) |
| `Switch` | `checked?`, `disabled?`, `trackClass?`, `thumbClass?`, `thumb?`, `accessibilityLabel?`, `onChange?: (e: { checked: boolean }) => void` |
| `Collapsible` | `open?`, `reveal?` (native height spring!), `content?: JSX.Element`, `children?: JSX.Element` (trigger/header) |
| `Tabs` / `Tab` | `<Tabs orientation="horizontal" indicatorClass="..."><Tab selected={...} onPress={...}>Label</Tab></Tabs>` |
| `createNavStack` / `NavStack` / `NavPage` | `const stack = createNavStack<Route>([initial]);` `<NavStack state={stack}>{(route, idx) => <NavPage title="..." header={...} headerVisible={...}>{...}</NavPage>}</NavStack>` (`stack.push`, `pop`, `popToRoot`, `replace`, `setRoutes`, `routes()`) |
| `SplitView` | `<SplitView columnVisibility={...} sidebarWidth={280} sidebar={<NavStack .../>} detail={<NavStack .../>} onColumnVisibilityChange={...} />` — automatic responsive phone vs tablet/desktop! |
| `Sheet` | `<Sheet open={open()} onOpenChange={(e) => setOpen(e.open)} side="bottom" closeOnSwipe detents={["medium", "large"]} grabber popupClass="..." backdropClass="..." footer={...}>{children}</Sheet>` |
| `Dialog` | `<Dialog open={open()} onOpenChange={(e) => setOpen(e.open)} animation="fade" class="..." backdropClass="...">{children}</Dialog>` |
| `AlertDialog` | `await AlertDialog.show({ title, description, presentation?: "alert" \| "actionSheet", input?: { defaultValue?, placeholder? }, actions: [{ id, label, role?: "default" \| "cancel" \| "destructive" }] })` => `{ action: string \| null, value: string \| null }` |
| `TextView` | **Native streaming Markdown & HTML viewer!** `<TextView markdown={text()} options={{ streaming: isStreaming(), math: true, alerts: true, links: true }} selectable codeBlockActions={[{ id: "copy" }]} streamingCaret={...} classes={...} onLinkPress={(e) => ...} onCodeBlockAction={(e) => ...} onSelectionChange={(e) => ...} />` + static `TextView.parse()`, `TextView.plainText()` |
| `DiffView` | **Native syntax-highlighted unified/split diff viewer!** `<DiffView patch={unifiedDiff()} layout="unified" inline="wordAlt" indicators="bars" lineNumbers softWrap selectLineOnPress renderFileHeader={...} onLineNumberPress={...} ref={diffRef} />` (ref has `hunks()`, `stats()`, `files()`, `goToHunk()`, `toggleFile()`, `selectedText()`) |
| `Terminal` | **Native VT100/ANSI terminal emulator!** `<Terminal readOnly={false} scrollback={1000} onData={(e) => ...} onResize={(e) => ...} ref={termRef} />` (ref has `write(data)`, `reset()`, `text()`, `focus()`) |
| `Editor` / `DataTable` / `Tree` | Native code editor (`Editor`), virtualized sortable table (`DataTable`), collapsible file tree (`Tree`) |
| `Popover` / `Menu` / `ContextMenu` / `MenuButton` / `Select` / `Combobox` / `Command` | Native popovers, menus, dropdowns, command palette |
| `Toast` / `ToastStack` / `ToastManager` | Native animated toast stack (`new ToastManager()`, `manager.push(id, value)`, `manager.dismiss(id)`) |
| `Avatar` / `AvatarGroup` / `Progress` / `Checkbox` / `RadioGroup` / `Slider` / `TitleBar` / `Accordion` | Standard unstyled controls |

---

### 2.4 Rust `nshm` Crate Syntax (`nsh/ext/kivio-native/src/lib.rs`)

Verified directly from `nsh-macros 0.10.0` & `nsh-core 0.10.0`:

```rust
use nsh_core::prelude::*;

#[native_module("kivio-native")]
fn native(registry: &mut Registry) {
    registry
        .module::<KivioTransport>()
        // optional: .class::<...>() .register::<...>()
        ;
}

/// Native Kivio transport bridge (HTTPS/DPoP, WebSocket stream, LAN mDNS, proxy, vault).
#[module]
pub struct KivioTransport;

#[module]
impl KivioTransport {
    /// Async JSON-RPC bridge call. Returns JSON string `{ "value": ... }` or `{ "error": ..., "status"?: ..., "retryAfter"?: ... }`.
    /// An `async fn` runs as a task and becomes `Promise<string>` in TypeScript!
    pub async fn request(action: String, input: String) -> Result<String, String> {
        // Use background/tokio or async tasks without blocking UI thread
        Ok(r#"{"value":null}"#.to_owned())
    }

    /// Subscribe to server WebSocket frames: `#[args(...)]` names callback args in generated `.d.ts`.
    /// Call `listener.post((id, generation, frame_json))` from engine thread / spawned task to deliver to JS!
    pub fn on_frame(
        #[args(id, generation, frame)]
        listener: Callback<(String, String, String), ()>,
    ) -> u64 {
        // store listener in thread-local / registry, return subscription id
        1
    }

    /// Unsubscribe a frame listener.
    pub fn off_frame(subscription_id: u64) {
        let _ = subscription_id;
    }
}
```

**Important Rust `nshm` Rules:**
1. Doc comments MUST go on the `struct`, **NOT** on the `#[module] impl` or `#[class] impl` block (`no_block_doc` compiler error otherwise!).
2. Never name a parameter a JS reserved word (`default`, `new`, `delete`, `in`, `type` -> use `default_value`, `kind`, etc.).
3. `pub fn` without context runs synchronously in the JS call; `pub async fn` runs as a task and returns a JS `Promise`; `Result<T, E>` rejects/throws on `Err`.
4. `Callback<A, R>` is NOT `Send` (it lives on the engine thread). Deliver frames from background WS/network tasks to the engine thread via `nsh_core::prelude::spawn(async move { ... })` + async channels (e.g. `tokio::sync::mpsc` / `async_channel`), then call `cb.post((id, gen, frame_json))`.
5. `nsh check` automatically compiles `ext/kivio-native` and regenerates `nsh/.nsh/types/kivio-native.d.ts`!

---

### 2.5 Headless Testing API (`import { describe, expect, open, test } from "nsh/test"`)

```ts
import { describe, expect, open, test } from "nsh/test";

test("opens app and navigates", async () => {
  const app = await open("./App.tsx", {
    width: 390,              // Phone layout (compact); use width: 1180 for Tablet/Desktop SplitView!
    height: 844,
    colorScheme: "light",    // or "dark"
    platform: "ios",         // or "macos", "android", "web"
    storage: { /* initial Storage key-values */ },
    network: { /* "GET https://..." : { status: 200, body: {...} } */ },
    modules: {
      // Optional native module stand-in for headless tests without live network:
      "kivio-native": {
        "KivioTransport.request": async (action: string, input: string) => JSON.stringify({ value: null }),
        "KivioTransport.onFrame": () => 1,
        "KivioTransport.offFrame": () => {},
      },
    },
  });

  expect(app.shows("id:home-tab")).toBe(true);
  expect(app.texts()).toContain("Kivio");
  await app.press("id:workspace-tab");
  await app.type("id:composer-input", "Hello Kivio");
  await app.submit("id:composer-input");
  await app.waitFor("text:Hello Kivio");
});
```

**Selectors:** `"id:<testID>"`, `"label:<accessibilityLabel>"`, `"text:<text>"`, or bare string (matches testID, then label, then text).
**Inspection:** `app.texts()`, `app.shows(sel)`, `app.count(sel)`, `app.enabled(sel)`, `app.value(sel)`, `app.layout(sel)`, `app.layoutTree()`, `app.accessibility(sel?)`, `app.viewStyle(sel)`, `app.storage()`.

---

## 3. Verification Loop

Every worker MUST verify their changes before reporting done:
```sh
cd nsh && nsh check && nsh test
```
- `nsh check`: runs `cargo check` on `ext/kivio-native`, regenerates `.nsh/types/kivio-native.d.ts`, and runs TypeScript 7 (`tsgo`) across `nsh/**/*.ts(x)`.
- `nsh test`: runs `cargo test` for `ext/kivio-native` and runs all `*.test.ts` / `*.test.tsx` headless tests in `nsh/`.
