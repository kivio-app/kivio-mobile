# Kivio Mobile — NSH Rebuild Feature Parity & UX Checklist

> **Target**: `>= 80%` objective parity (aiming for **`>= 90%` core UX quality**) against the production React Native + native transport reference (`src/`, `modules/kivio-transport/`, `App.tsx`).  
> **Source of Truth**: Verified directly from `modules/kivio-transport/ios/*.swift`, `modules/kivio-transport/index.ts`, `src/ui/palette.ts`, `src/ui/kit.tsx`, `src/ui/codeHighlight.ts`, `src/core/*.ts`, `src/development/*.ts(x)`, and `src/ui/*.tsx`.

---

## Objective Parity Scoring Rubric (100 Points Total)

| Track | Module | Weight | Min Pass (80% bar) | Target (90%+ bar) |
| :--- | :--- | :---: | :---: | :---: |
| **Track A** | Native Rust Transport (`nsh/ext/kivio-native/`) | **20 pts** | 16 pts | 18+ pts |
| **Track B** | Reusable UI Library (`nsh/packages/kivio-ui/`) | **18 pts** | 15 pts | 17+ pts |
| **Track C** | Reusable AI Chat & Dev Library (`nsh/packages/kivio-ai-chat/`) | **22 pts** | 18 pts | 20+ pts |
| **Track D** | Core Signals Engine (`nsh/src/core/`) | **18 pts** | 14 pts | 16+ pts |
| **Track E** | All 7 Core Screens (`nsh/src/screens/`) | **22 pts** | 17 pts | 20+ pts |
| **Total** | | **100 pts** | **80 pts** | **91+ pts** |

**Verifier Scoring Rules**:
- Each checklist item (`[A1]`…`[E7]`) has an explicit point value and concrete pass/fail acceptance criteria.
- Award **full points** only when both functional behavior and visual/protocol fidelity meet the acceptance criteria (verified via `nsh check`, `nsh test`, and UI/Demo inspection).
- Award **half points** for partial implementation (e.g., UI renders cleanly in Demo mode but misses edge-case actions or secondary controls).
- **Hard Release Gates (must be 100% green regardless of score)**:
  1. `nsh check` and `nsh test` pass with zero errors.
  2. Rich **Demo Mode** works end-to-end offline (Home, Bots, Workspace, Conversation with streaming/approvals/tools/diff/composer, Development, Tasks, Settings) with zero live host required.
  3. Zero credential leakage in logs, errors, or exported diagnostics reports.

---

## Track A · Native Rust Transport (`nsh/ext/kivio-native/`) — 20 Points

### Reference Protocol & Wire Specification

#### 1. HTTP Headers, Security & Error Whitelist (`Wire.swift`, `error.ts`)
- **Mandatory HTTPS**: Reject non-`https://` bases with `HTTPS`. Normalize host to lowercase, strip trailing `/` and default `:443`, disallow userinfo/query/fragment/`..`/`//`.
- **Standard Request Headers**: `X-Remote-Client: 1`, `Accept: application/json`, `Content-Type: application/json` (for POST). Max request body `16 MiB`; max response `32 MiB`. No cookies, no redirects (`3xx` → `REDIRECT`), no HTTP caching.
- **Authorization Headers**:
  - Link relay endpoints: `Authorization: Bearer <linkAccessToken>`
  - Host endpoints (Direct or Link tunnel `/t/<envId>`): `Authorization: DPoP <hostAccessToken>` + `DPoP: <es256-jwt>`
- **Whitelisted Error Codes**:
  `HTTPS`, `INVALID`, `NETWORK`, `REDIRECT`, `PROXY_AUTH` (407), `RATE_LIMITED` (429 + `Retry-After` clamped 1..300s), `CONFLICT` (409), `STALE_RUN` (409 finished/expired or 400 inactive automation run), `REQUEST_REJECTED` (400 `"Command previously rejected"`), `CLOCK` (`dpopFailureReason == "clock_skew"`), `REVOKED` (`environment_link_not_found` / `session_revoked`), `SESSION` (`session_expired_or_revoked` / `invalid_or_expired_token` / `session_expired`), `PROOF`, `PENDING`, `SLOW`, `APPROVAL`, `PAIRING`, `EXPIRED`, `DENIED`, `LOGIN`, `REJECTED`, `MISMATCH`, `UPGRADE`, `STALE`, `TOO_LARGE`, `STORAGE`.

#### 2. DPoP P-256 Cryptography (`Vault.swift`)
- Each paired/discovered host route owns an independent local authorization UUID (`id`) and EC **P-256 (secp256r1)** private key (stored raw 32-byte Base64 in private vault).
- **JWK**: `{"crv":"P-256","kty":"EC","x":"<b64url-32B>","y":"<b64url-32B>"}` (keys sorted, no escaping slashes).
- **Thumbprint (`subjectId`)**: `Base64URL(SHA-256(canonicalJwkJson))` (no padding).
- **Verification Code (`verificationCode`)**: Map first 8 chars of `subjectId` (`A-Za-z0-9-_` index `% 32`) into Crockford-like alphabet `23456789ABCDEFGHJKLMNPQRSTUVWXYZ` formatted as `XXXX-XXXX`.
- **DPoP Proof JWT**:
  - Header: `{"typ":"dpop+jwt","alg":"ES256","jwk":{...}}`
  - Payload: `{"htu":"<url-without-query-or-fragment>","htm":"GET|POST","iat":<epochSec>,"jti":"<uuid>", "ath":"<b64url(sha256(token))>"}` (`ath` included whenever `token` is present).
  - Signature: IEEE P1363 raw 64-byte `(r || s)` Base64URL-encoded.

#### 3. Exact HTTP & OAuth Endpoints (`Wire.swift`, `Accounts.swift`, `Transport.swift`)
- **Default Link Relay**: `https://link.kivio-desktop.xyz`
- **Link Auth & Discovery**:
  - `GET /api/v1/status` → `{ ok, passwordAuthEnabled, oauthProviders: [{ id: "github"|"google", enabled }] }`
  - `POST /oauth/device` body `{ client_id: "kivio-mobile", scope: "environment:connect environment:status" }` → `{ device_code, user_code, verification_uri_complete, expires_in, interval }`
  - `POST /oauth/token` (device poll) body `{ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code }`
  - `POST /oauth/token` (link refresh) body `{ grant_type: "refresh_token", refresh_token }`
  - `GET /api/v1/auth/me` (Bearer) → `{ user: { id, email } }`
  - `POST /api/v1/auth/login` body `{ email, password }` → `{ user, access_token|accessToken, refresh_token?, expires_in? }`
  - `GET /api/v1/environments` (Bearer) → `{ ok, environments: [{ environmentId, label, status: "online"|"offline", endpoint: { httpBaseUrl, wsBaseUrl }, descriptor? }] }`. Tunnel base validated as `<relay>/t/<environmentId>`.
  - `POST /api/v1/environments/<envId>/connect` (Bearer + DPoP) body `{ clientProofKeyThumbprint }` → `{ environmentId, endpoint, credential }`.
- **Direct HTTPS Probe, Pair, Token Exchange & Renewal**:
  - Pairing URL parser (`parsePairingUrl`): `<https-origin-and-optional-subpath>#pair=<code-16-or-24-base64url-chars>` (secret stays in fragment, never sent in query).
  - `GET /api/v1/descriptor` → `{ environmentId, label, serverVersion, protocolVersion: 1, platform: { os, arch, machine }, capabilities }` (reject `protocolVersion != 1` with `UPGRADE`).
  - `POST /oauth/token` (bootstrap pair / Link connect exchange):
    - `grant_type: "urn:ietf:params:oauth:grant-type:token-exchange"`
    - `subject_token_type: "urn:kivio:params:oauth:token-type:environment-bootstrap"`
    - `subject_token: <code-or-credential>`
    - `requested_token_type: "urn:ietf:params:oauth:token-type:access_token"`
    - `client_label: "Kivio Mobile"`, `client_device_type`, `client_os`
    - Note: Also support `/api/v1/pair` compatibility alias only if explicitly configured, while defaulting to the verified Desktop Kivio `/oauth/token` bootstrap flow.
  - `POST /oauth/token` (direct DPoP renewal):
    - `grant_type: "urn:kivio:params:oauth:grant-type:dpop-renewal"`
    - `subject_token_type: "urn:ietf:params:oauth:token-type:access_token"`
    - `subject_token: <currentAccessToken>` (with `Authorization: DPoP <token>` + `DPoP` header).
  - Host key pinning: `POST /api/v1/rpc` `{ cmd: "device_push_key", args: {} }` → validate 87-char Base64URL uncompressed P-256 public key → pin `hostKeyId = "p256:" + Base64URL(SHA-256(publicKey))`. Conflict against existing same-environment pin → `MISMATCH`.
  - Revocation: `POST /api/v1/auth/logout` (DPoP) `{}`.
- **RPC, Shell HTTP & Signed Preview**:
  - `POST /api/v1/rpc` (DPoP) body `{ cmd, args, commandId? }` (supports JSON and `application/octet-stream` → `{ __rawBase64 }`).
  - `GET /api/v1/shell?resumeFrom=<seq>&omitOlderSettled=false` (DPoP).
  - `GET /api/v1/preview/signed/<...>` (`fetchPreview`, max 16 MiB UTF-8 HTML/text).

#### 4. WebSocket Stream Framing & Heartbeat (`Stream.swift`)
- **Ticket**: `POST /api/v1/auth/ws-ticket` (DPoP) `{}` → `{ ticket }`.
- **Connect URL**: `wss://<host-base>/ws/v1?ticket=<ticket>&dpop=<proof>&ackWindow=16&frameParts=1` (DPoP signed with `GET` against `https://<host-base>/ws/v1` with `ath = hash(ticket)`). Max message size `24 MiB`.
- **Handshake**: Wait up to `14s` for `{"type":"hello","environmentId":...,"sessionId":...,"protocolVersion":1,"workspaceWatch"?:bool}`. Verify `environmentId`, `sessionId`, `protocolVersion == 1`.
- **Post-Hello Event Subscriptions**: Send `{"type":"listen","event":"<name>"}` for all 7 events:
  `device-notifications-changed`, `bots-changed`, `scheduled-tasks-changed`, `automation-run`, `automation-changed`, `bot-peer-changed`, `bot-direct-message-changed`.
- **Client → Server Control Frames**:
  - `{"type":"subscribe_shell","ackWindow":16,"chunkBytes":131072,"resumeFrom"?:seq,"afterSequence"?:seq,"omitOlderSettled"?:false}`
  - `{"type":"shell_ack","sequence":<seq>}`
  - `{"type":"workspace_watch","id":<watchId>,"workdir":<dir>,"paths":[...]}` / `{"type":"workspace_unwatch"}` (only when `hello.workspaceWatch === true`)
  - Heartbeat probe: `{"_tag":"ServerProbe","type":"probe","probeId":"<n>","id":"<n>"}`
- **Server → Client Frames**:
  - Chunk reassembly: `shell_chunk` (`chunkId`, `index`, `total`, `data`) and `_tag: "FramePart"` (`partId`, `chunk`, `final`), bounded to `24 MiB` / max 8 active buffers.
  - Forwarded types: `shell_snapshot`, `shell_events`, `shell_changes`, `shell_ancestor_backfill`, `shell_event`, `shell_reset`, `shell_error`, `chat_protocol`, `workspace_activity`, `tauri_event` (whitelisted events above), synthetic `{ type: "disconnected" | "session_revoked" }`.
  - Heartbeat ack: `_tag == "ServerProbeAck"` or `type == "probe_ack"` matching current `probeId`.
- **Heartbeat Cadence**: Tick every `5s`. If idle `>= 5s` (or clock jump `>= 15s` / `checkConnection`), send `ServerProbe`. Reply timeout: `18s` (Direct) / `30s` (Link). Serial per-host token renewal `120s` before expiry.

#### 5. LAN mDNS, Network Proxy & Private Vault (`LanDiscovery.swift`, `Wire.swift`, `Vault.swift`)
- **LAN Discovery**: Browse `_kivio._tcp.local.` (clamped `500..5000ms`, default `1600ms`), read TXT keys `env_id`, `label`, `os`, `machine`, `version`, `ts_https`. Return `DiscoveredLanHost[]` sorted with `lan+tailscale` (`https://` `ts_https`) first, then alphabetical `label`.
- **Network Proxy**: Modes `system | none | custom`. Parse `http://`, `https://`, `socks5://`, `socks5h://` with optional `user:pass@`, IPv4/IPv6/hostname/port. Bypass rules: loopback (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`, `::ffff:127.0.0.0/104`), `*`, CIDR (IPv4/IPv6), `*.suffix`, `.domain`, exact host. `networkProxySet` saves to vault, rebuilds HTTP/WS client, and drops active sessions. `networkProxyTest` measures latency in ms against `/api/v1/status` or `/api/v1/descriptor`.
- **Private Storage Vault**: Atomic write (`tmp` → `fsync` → `rename` → dir `fsync`), `0700` dirs / `0600` files, partitioned into `auth/` (`authorizations.json`, `network-proxy.json`) and `data/<sha256-b64url(key)>.json`.

### Track A Checklist

| ID | Feature | Pts | Concrete Acceptance Criteria |
| :---: | :--- | :---: | :--- |
| **A1** | P-256 DPoP Keygen, Thumbprint, `XXXX-XXXX` Code & ES256 JWT Signing | **3** | Unit tests verify canonical JWK thumbprint, `verificationCode` format, ES256 JWT header/claims (`typ:"dpop+jwt"`, `htu`, `htm`, `iat`, `jti`, `ath`), and signature verification with P-256 public key. |
| **A2** | Private Atomic File Vault (`read`/`write`/`removeFile` + auth store) | **3** | Atomic temp-file rename persistence, `0600`/`0700` perms, key-hashed `data/` partition separate from `auth/`, survives restart, zero secret leakage in errors. |
| **A3** | Direct HTTPS Probe, Pairing URL Parser, Bootstrap Pair & Renewal | **3** | `parsePairingUrl` validates `#pair=` & rejects HTTP; `probe` validates `protocolVersion == 1`; `pair` exchanges bootstrap code via `/oauth/token` with DPoP, pins `hostKeyId` via `device_push_key`, rejects `MISMATCH`; supports renewal & `remove(id, revoke)`. |
| **A4** | Link OAuth Device Auth, Password Login & Environment Discovery | **3** | `linkStatus`, `startDeviceAuth` → `pollDeviceAuth` (`pending`/`slow_down`/`approved`) → `cancelDeviceAuth`, `login`, `logout` (retaining Direct hosts), `refreshLink` (`/api/v1/environments`) with `/t/<envId>` validation and `/connect` exchange. |
| **A5** | Authenticated WebSocket Stream, Chunking, Heartbeat & RPC | **4** | `ws-ticket` → `wss://.../ws/v1` with `hello` validation, 7 `listen` events, `subscribe_shell`/`shell_ack`/`workspace_watch`, `shell_chunk` & `FramePart` reassembly, `ServerProbe`/`ServerProbeAck` (18s/30s timeouts), `/api/v1/rpc` with `commandId`, `/api/v1/shell`, `fetchPreview`. |
| **A6** | LAN mDNS `_kivio._tcp.local.` Discovery | **2** | `discoverLanHosts(timeoutMs)` discovers services & parses TXT (`env_id`, `label`, `os`, `machine`, `version`, `ts_https`), sorts Tailscale HTTPS hosts first, handles empty/timeout cleanly. |
| **A7** | HTTP/HTTPS/SOCKS5 Proxy Config, Bypass Matcher & Latency Test | **2** | `getNetworkProxy`, `setNetworkProxy`, `testNetworkProxy`; validates URL/credentials/IPv6; bypasses loopback + CIDR + wildcard domains; redacts credentials in summaries; applies to HTTP & WS clients. |

---

## Track B · Reusable UI Library (`nsh/packages/kivio-ui/`) — 18 Points

### Exact Palette Tokens (`src/ui/palette.ts`)

| Token | Light (`light`) | Dark (`night`) | Purpose |
| :--- | :--- | :--- | :--- |
| `bg` | `#fcfbf9` | `#0c0c0e` | Primary page canvas (warm paper / deep obsidian) |
| `card` | `#ffffff` | `#131317` | Elevated cards, composer capsule, surfaces |
| `elevated` | `#ffffff` | `#141418` | Sheets & dialogs |
| `surface` | `#f4f3ef` | `#1b1b20` | Soft stone secondary containers, pills, inputs |
| `hover` | `#ebe9e4` | `#25252c` | Pressed / hovered row & button fill |
| `bubble` | `#eeede8` | `#1c1c24` | User message bubble fill |
| `text` | `#1c1c1e` | `#f2f2f5` | Primary ink |
| `secondary` | `#48484e` | `#cbcdd6` | Secondary prose, previews |
| `muted` | `#63636b` | `#a6a8b3` | Metadata, timestamps, subtitles |
| `strong` | `#7c7c85` | `#828490` | Drag handle, strong outlines |
| `border` | `#e6e4df` | `#27272f` | Hairline borders & dividers |
| `accent` | `#2457d6` | `#85adff` | Primary brand interactive blue |
| `accentTop` | `#3566e6` | `#9ec0ff` | Accent highlight |
| `onAccent` | `#ffffff` | `#0c0c0e` | Text/icon on accent fill |
| `soft` | `#edf2ff` | `#1c2740` | Selected row / active pill tint |
| `softLine` | `#d6e1fb` | `#2d3c5e` | Selected row / active pill border |
| `softDeep` | `#e5ecff` | `#18223a` | Pressed selected state |
| `prominent` | `#1c1c1e` | `#f2f2f5` | Primary CTA pill button fill (ink-inverted) |
| `onProminent` | `#fcfbf9` | `#0c0c0e` | Primary CTA button text |
| `danger` | `#b42e1e` | `#ff877a` | Destructive / error / diff delete ink |
| `dangerSoft` | `rgba(180, 46, 30, 0.10)` | `rgba(255, 135, 122, 0.14)` | Danger pill & banner fill |
| `success` | `#0b6e50` | `#6fdca3` | Online / completed / diff add ink |
| `successSoft` | `rgba(11, 110, 80, 0.11)` | `rgba(111, 220, 163, 0.14)` | Success tint |
| `warning` | `#b45309` | `#f59e0b` | Approval / amber badge ink |
| `warningSoft` | `rgba(180, 83, 9, 0.12)` | `rgba(245, 158, 11, 0.15)` | Warning tint |
| `sky` | `#0369a1` | `#38bdf8` | Running tool / subagent active ink |
| `skySoft` | `rgba(3, 105, 161, 0.13)` | `rgba(56, 189, 248, 0.15)` | Running tool tint |
| `indigo` | `#4338ca` | `#818cf8` | Question / compaction ink |
| `indigoSoft` | `rgba(67, 56, 202, 0.13)` | `rgba(129, 140, 248, 0.15)` | Question tint |
| `glass` | `rgba(252, 251, 249, 0.88)` | `rgba(19, 19, 23, 0.86)` | Floating dock & FAB backdrop |
| `glassBorder` | `rgba(28, 28, 30, 0.08)` | `rgba(255, 255, 255, 0.09)` | Floating dock hairline border |
| `dockActive` | `#ffffff` | `rgba(255, 255, 255, 0.11)` | Active floating dock pill |
| `scrim` | `rgba(12, 12, 15, 0.44)` | `rgba(0, 0, 0, 0.64)` | Modal/sheet backdrop |

#### Deterministic Identity Palettes
- **Project Monogram Tints (`TINTS`, 14% light / 18% dark alpha wash)**:
  - Blue: `#2563eb` / `#60a5fa` (`37, 99, 235`)
  - Violet: `#6d58c9` / `#a78bfa` (`109, 88, 201`)
  - Teal: `#0d8a72` / `#34d399` (`13, 138, 114`)
  - Amber: `#b45309` / `#fbbf24` (`180, 83, 9`)
  - Rose: `#be2e24` / `#f87171` (`190, 46, 36`)
  - Cyan: `#0e7490` / `#38bdf8` (`14, 116, 144`)
- **Bot Momo Inks (`BOT_INKS`, 8 harmonized inks)**:
  `#2f63d4`/`#5c8df7` (cobalt), `#1b836a`/`#35b293` (sage), `#6d58c9`/`#9482e8` (iris), `#c46a3b`/`#e08858` (terracotta), `#3f8454`/`#63b07a` (moss), `#187c96`/`#43aac4` (ocean), `#b84b6e`/`#de7395` (berry), `#4f627a`/`#7d93ae` (slate).
- **Device Emblems (`DEVICE_PALETTE`, 8 FNV-1a deterministic colors + collision avoidance matching Desktop `DeviceGlyph.tsx`)**:
  0. `#3B82F6` (4-point star) · 1. `#10B981` (hexagon + dot) · 2. `#F59E0B` (2×2 rounded grid) · 3. `#8B5CF6` (bullseye ring) · 4. `#EC4899` (rounded triangle) · 5. `#06B6D4` (4-dot clover) · 6. `#F97316` (stacked dual pills) · 7. `#6366F1` (rounded square + core).

#### Typography, Spacing, Radii & Responsive Shell (`kit.tsx`, `routes.ts`)
- **Typography Scale**:
  - `headline`: `23px / 30px`, `600`, `-0.4` tracking
  - `title`: `16px / 23px`, `600`, `-0.15` tracking
  - `body`: `15.5px / 23px`, `400`
  - `label`: `14.5px / 20px`, `500`
  - `meta`: `12.5px / 17px`, tabular-nums
  - `mono`: `12.5px / 19px`, monospace (`Menlo` / system mono)
- **Radii & Spacing**: Horizontal baseline `20px`; touch target `>= 44px`; `SurfaceCard` radius `20px` (squircle/continuous); `Field` & `SearchBar` radius `14px`; `Row` inset margin `8px`, radius `14px`; `Button` & `FilterPill` & `Toast` radius `999px`; `Sheet` top radius `28px` (mobile) / `24px` dialog (`width >= 680 && height >= 560`).
- **Responsive Breakpoints (`layoutFor`)**:
  - **Phone (`width < 600`)**: Floating pill Bottom Dock (`Home`, `Bots`, `Tasks`, `Settings` + floating Compose FAB; auto-hides in detail screens & setup-only mode).
  - **Tablet / Desktop (`width >= 600`)**: Left Sidebar Rail (`78px`, `96px` at large fontScale) with `Home`, `Workspace`, `Bots`, `Tasks`, `Settings`, Compose button, Sidebar collapse toggle, and `⌘K` Quick Switcher button.
  - **Master-Detail Split Pane (`width >= 800` or iPad with `available >= 300`)**: Persistent master list sidebar (`300–348px`) + detail pane (`READING_MAX_WIDTH = 720px` centered reading column).

### Track B Checklist

| ID | Component / Capability | Pts | Concrete Acceptance Criteria |
| :---: | :--- | :---: | :--- |
| **B1** | Theme Engine (Light/Dark/System) + Exact Palette Tokens + i18n (`zh`/`en`) | **3** | Exports every `light` & `night` hex/rgba token above, `projectTint`, `botTint`, `ThemeProvider`/`useTheme`, instant Light↔Dark switching, bilingual `t(zh, en)` support. |
| **B2** | Typography (`Txt`), `SurfaceCard`, `Section`, `Button`, `IconButton`, `Toggle`, `Field` | **3** | All 6 `Txt` variants, 4 `Button` variants (`primary`/`secondary`/`danger`/`plain` with busy/disabled states), `IconButton` (normal + compact), `SurfaceCard` (`r=20`), `Section` (count + collapsible chevron + right action), `Field` (focus ring). |
| **B3** | `Header` (Root & Detail + Inline Search), `Row`, `SearchBar`, `Segments`, `FilterPill` | **3** | `Header` with back/sidebar toggle, leading slot, subtitle + status dot, tappable title, inline animated search mode. `Row` supports `title`, `preview`, `subtitle`/`context`, `leading`, `unread` bolding, `selected` (`soft`/`softLine`), `right`, `secondary`, `chevron`, `onLongPress`, aligned hairline divider. `Segments` supports both `tabs` (underline) and `pill` variants. |
| **B4** | `Sheet`/`Dialog`, `Toast`/`Notice`, `Empty`, `Loading` & Skeletons (`TopSyncBar`, `ChatSkeleton`, `ThinkingOrb`, `ShimmerLabel`) | **3** | `Sheet` renders bottom sheet on narrow viewports & centered dialog on `>= 680px`, ESC/backdrop dismiss. `Toast` floats below header, auto-dismisses after `4.8s`, tap to dismiss. `Empty` + `Loading` + `TopSyncBar` hairline + `ChatSkeleton` + `ThinkingOrb`. |
| **B5** | Brand & Identity Widgets (`Logo`, `DeviceEmblem`, `DeviceColorDot`, `BotFace`/`Avatar`, `ProjectBadge`, `ConnectionStatus`, `RunStatus`) | **3** | `DeviceEmblem` implements exact FNV-1a + collision-free 8-color/8-shape resolution; `BotFace` renders image dataURL, emoji, or Momo avatar with harmonized ink; `ProjectBadge` renders 14%/18% monogram & faded settled state; `ConnectionStatus` covers all 8 host statuses (`online`, `connecting`, `offline`, `approval`, `upgrade`, `login`, `revoked`, `mismatch`). |
| **B6** | Responsive Navigation Shell (Phone Floating Dock vs Tablet/Desktop Rail + Split Pane + `⌘K` Quick Switcher) | **3** | Automatically switches between Phone Bottom Dock (4 tabs + Compose FAB + unread badge) and Desktop/Tablet Left Rail (5 tabs + Compose + Collapse + `⌘K`) + Master-Detail Split Pane (`>= 800px`), with `⌘K` Quick Switcher modal searching threads, bots, projects, tasks & pages. |

---

## Track C · Reusable AI Chat & Dev Library (`nsh/packages/kivio-ai-chat/`) — 22 Points

### Reference Styling & Syntax Colors (`codeHighlight.ts`, `development/index.tsx`, `conversationWorkState.tsx`)
- **Syntax Highlight Colors**:
  - Light: comment `#787d8a`, string `#0b7a53`, keyword `#1d4ed8`, literal `#b45309`, type `#6d28d9`, number `#c2410c`
  - Dark: comment `#8b91a1`, string `#6fdca3`, keyword `#7cb2ff`, literal `#f5b856`, type `#c69bff`, number `#ff9f6e`
- **Unified Diff Row Washes**:
  - Add (`+`): text `success`, bg `rgba(11, 110, 80, 0.09)` (light) / `rgba(111, 220, 163, 0.13)` (dark)
  - Delete (`-`): text `danger`, bg `rgba(180, 46, 30, 0.09)` (light) / `rgba(255, 135, 122, 0.13)` (dark)
  - Hunk header (`@@`): text `accent`, bg `surface`
  - Selected hunk/line range: bg `soft`

### Track C Checklist

| ID | Component / Capability | Pts | Concrete Acceptance Criteria |
| :---: | :--- | :---: | :--- |
| **C1** | `UserMessageBody` (Bubble + Clickable Mentions, Commands & Envelope Stripping) | **3** | Renders user bubble (`c.bubble`), strips internal `<kivio_instructions>`/`<user_request>`/`<kivio_bot_live_work>` wrappers, parses and renders highlighted clickable chips for `@file` (opens `FilePreviewSheet`), `@[Title](chat:id)` (navigates to conversation), `/command`, and `$skill`, plus attachment previews & inline delivery status (`queued` Undo / `rejected` Edit/Dismiss). |
| **C2** | Streaming Assistant Markdown (`MarkdownStream` / `Reply` + Highlighted Code Blocks) | **4** | Renders headings (H1–H3), bold/italic/strike, inline code, ordered/unordered/task lists, blockquotes, tables, horizontal rules, clickable `https://` links (with confirm), clickable file links (`path:L10-L20`), inline images/lightbox, and fenced code cards with language label, syntax highlighting (Light/Dark tokens above), wrap toggle, and 1-tap Copy with Check feedback. Smooth streaming cursor without flicker. |
| **C3** | Collapsible Reasoning (`ThinkingPill`) & Unified `TurnWorkLog` Tool Timeline | **3** | Live streaming shows `ThinkingOrb` + shimmer `"Thinking"` + 3-line rolling reasoning tail + elapsed timer; settles into compact fold (`"Thought · N steps ›"`). Expanding shows reasoning excerpt + per-tool rows (contextual icon: Terminal/FileCode/FileText/Search/Globe/Wrench, verb + concise arg detail, status badge, expandable JSON args + scrollable output with Copy + error highlight). Includes `DeliverableDiffCard` when `diffId` exists. |
| **C4** | `SubagentResultCard` & Delegation / IRC Cards | **2** | Parses `<task-result>`, `<delegated_task_result>`, `<irc>`, `<system-reminder>`, and live `Subagent[]` projection. Shows status badge (`running`/`completed`/`failed`/`aborted`/`waitingForInput`), duration, expandable Markdown output + merge summary + Copy, "Open child thread" pill, and Cancel pill when `cancellable`. |
| **C5** | Inline Approval (1-Tap Approve/Reject) & Multi-Choice Question Prompt Cards | **3** | Renders pending `approval`/`consent` cards (title, target, sensitivity, details, 1-tap Approve & Deny buttons) and `input` question cards (single-select, multi-select with `minItems`/`maxItems` validation via `canAnswer`, optional custom text & secret input, multi-question stepper/submit). |
| **C6** | `WorkProgressStrip`, `ContextUsageCard` & `CompactionDivider` | **2** | Horizontal `WorkProgressStrip` pills for active Todos (`done/total · current`), Goal (`verified/total` + criteria/evidence sheet), and Plan (Markdown sheet + Copy Plan button). `ContextUsageCard` shows progress bar (accent `<70%`, warning `>=70%`, danger `>=85%`), token counts, cache read tokens, `compactionError`, and **Compact** & **Clear** buttons. `CompactionDivider` renders centered hairline pill (`before → after` tokens or `"Context cleared"`) with expandable summary card. |
| **C7** | 2-Row Composer Capsule (`/` `$` `@` Popover, Quote, Queue Bar, Stop, Attachments) | **3** | Row 1: multiline input + quoted passage preview pill + attachment chips (image thumbnails & file chips with remove/preview). Row 2: `+` attach/tools menu, `Model · Effort` chip (opens `RuntimePickerSheet`), quick `/` & `@` triggers, and right round action button (`Send` / `Queue` while busy / `Stop` interrupt). Live floating autocomplete popover for `/` (local actions `/model`, `/clear`, `/files`, `/diff`, `/terminal`, `/usage`, `/attach` + CLI commands `/plan`, `/review`, `/compact`, `/goal`), `$` (skills), and `@` (files, bots, plugins/MCP, projects, recent threads). Follow-up queue banner above composer when messages are queued. |
| **C8** | `UnifiedDiffView` & `FileBrowserView` | **2** | `UnifiedDiffView`: parses unified git patches (`parsePatch` incl. octal UTF-8 paths & binary files), file list with `+N / -M` stats, prev/next hunk nav (`1 / N`), wrap toggle, line numbers, +/- row washes, tap `@@` to select hunks or tap lines to select range, Copy & Quote-into-chat actions, optional expand 8 context lines. `FileBrowserView`: breadcrumb navigation (`~ / dir / sub`), live search bar, split list+preview on `>= 700px`, paged file reader (`continueFile`) with line numbers & selection quote. |

---

## Track D · Core Signals Engine (`nsh/src/core/`) — 18 Points

### Key RPC Names Reference (Verified Against `src/core/*.ts`)
- **Catalog & Shell**: `mobile_catalog`, `chat_get_conversation_pins`, `device_push_key`
- **Inbox & Notices**: `device_notifications`, `device_notifications_read`, `device_pending_interactions`
- **Chat Lifecycle**: `chat_get_conversation_window`, `chat_get_conversation_page`, `chat_sync_state`, `chat_get_delegation_projection`, `chat_create_conversation`, `chat_send_message`, `chat_stop_run`, `chat_consent_run`, `chat_confirm_tool_call`, `chat_submit_user_choice`, `chat_cancel_delegated_task`, `chat_set_agent_runtime`, `chat_update_conversation`, `chat_delete_conversation`, `chat_fork_conversation`, `chat_compress_context`, `chat_clear_context`, `chat_get_turn_diff`
- **Attachments & Composer**: `chat_save_pasted_image`, `chat_save_pasted_attachment`, `chat_read_attachment`, `chat_skills_list`, `chat_list_external_cli_slash_commands`, `chat_list_composer_plugins`, `chat_detect_external_agents`, `chat_detect_external_agent_models`
- **Bots & Collaboration**: `bots_open_home_chat`, `bots_create_topic_chat`, `bots_list_items`, `bots_comment_item`, `bots_answer_needs_you`, `bots_read_home_doc`, `bots_write_home_doc`, `bots_list_pages`, `bots_open_page_preview`, `remote_sign_asset_url`, `release_html_preview`, `im_snapshot`, `im_reconnect_channel`, `im_update_channel`, `bot_dm_contacts`, `bot_dm_page`, `bot_groups`, `bot_group_post`, `bots_transfer_host`
- **Tasks & Usage**: `scheduled_tasks_snapshot`, `scheduled_task_runs`, `scheduled_task_save`, `scheduled_task_run_now`, `scheduled_task_set_enabled`, `scheduled_task_cancel_run`, `automation_list`, `automation_runs_list`, `automation_run_get`, `automation_active_run`, `automation_run`, `automation_set_enabled`, `automation_cancel_run`, `usage_get_stats`
- **Development (`dock_*`)**: `dock_resolve_cwd`, `dock_capabilities`, `dock_project_repositories`, `dock_project_icon`, `dock_fs_list`, `dock_fs_search`, `dock_fs_read`, `dock_fs_page`, `dock_git_status`, `dock_git_snapshot`, `dock_git_diff`, `dock_git_log`, `dock_git_commit_diff`, `dock_git_branches`, `dock_git_diff_stat`, `dock_project_preview`, `dock_terminal_create`, `dock_terminal_read`, `dock_terminal_write`, `dock_terminal_resize`, `dock_terminal_close`
- **Idempotency Reconciliation**: `kivio_command_status`

### Track D Checklist

| ID | Engine Module | Pts | Concrete Acceptance Criteria |
| :---: | :--- | :---: | :--- |
| **D1** | Multi-Host Reactive Store (`mobile.ts` + `devices.ts`) & Per-Auth `Session` | **4** | Signals-backed reactive store managing multiple hosts/routes simultaneously; `sameDevice` / route projection (preferring online/selected route when Direct + Link exist for same `environmentId`); lifecycle `start`/`stop`/`setActive`/`probe`/`refresh`/`selectRoute`/`retry`/`remove`/`logout`; generation-scoped WS connect + exponential backoff reconnect. |
| **D2** | Chat Window, Live Stream & Sync Recovery (`chat.ts`) | **3** | Applies `chat_get_conversation_window`, `chat_get_conversation_page` (older history), `chat_sync_state`, `chat_protocol` delta events (text, reasoning, tool calls/output/artifacts, `todos`, `plan`, `goal`, `contextUsage`, `compactions`, `compactionError`, `retryStatus`, `statusNote`), and `chat_get_delegation_projection` subagents without dropping tokens or reordering messages. |
| **D3** | Directory Reducer & Pin Ordering (`directory.ts`, `shellReducer`, `conversationPins`) | **2** | Applies `shell_snapshot`, `shell_changes`, `shell_events`/`shell_event`, `shell_ancestor_backfill`; rejects sequence gaps (triggers full resync); decodes projects/sets/bots/threads; orders pinned threads first per group via `conversationPins` + `partitionPinnedFirst`; sends `shell_ack` only after valid state advance. |
| **D4** | Idempotent Outbox Journal & Receipts (`journal.ts`) | **3** | Persists drafts, upload drafts, and write intents (`queued` → `sending` → `unknown`/`accepted`/`rejected`/`paused`) bound to `(key, environmentId, subjectId)` before network send; scrubs sensitive tokens (`isPlain`); reconciles `unknown` writes via `kivio_command_status`; supports `cancel(id, restore)` and safe auto-resume (`canResume` within 60s on matching baseline). |
| **D5** | Partitioned Incremental Cache (`cache.ts`) | **2** | Schema v2 cache partitioning directory metadata (`chatIds`) from per-conversation cache entries (`readCache` / `readChatCache`); validates schema integrity; loads cached data instantly on cold start; purges cache on route removal/logout/mismatch. |
| **D6** | Work, Collaboration & Sanitized Diagnostics (`work.ts`, `collaboration.ts`, `diagnostics.ts`) | **2** | Decodes & invokes RPCs for schedules/automations/runs, bot items/memory/connectors/pages, agents/models catalog, `usage_get_stats`, bot DMs/groups/host transfers, and `formatDiagnosticsReport` (ring buffer of 120 sanitized events, URL redaction, zero secrets/chat content). |
| **D7** | Rich Offline Demo Mode (`demo.ts`) | **2** | 1-tap "Try Demo" populates a realistic multi-device/bot/project/task/inbox workspace offline: interactive simulated streaming replies with reasoning + tool work log + Markdown/code + unified diff + inline approval & multi-choice question cards + Todo/Plan/Goal strip + context compact/clear + Files/Diff/Commits/Branches/Terminal mock data so every screen can be tested with zero live server. |

---

## Track E · All 7 Core Screens (`nsh/src/screens/`) — 22 Points

### Track E Checklist

| ID | Screen & Flows | Pts | Concrete Acceptance Criteria |
| :---: | :--- | :---: | :--- |
| **E1** | **Home / Inbox** | **3** | Top bar with host/computer filter pill (`All computers ▾`), search toggle, and quick refresh; `TopSyncBar` while syncing; sections for **Needs You** (pending approvals, questions, bot `needs_you` items with priority amber/indigo tags), **Working Now** (live running threads with `RunStatus` elapsed clock), **Recent Results / Activity** (grouped & expandable unread/settled results, mark read), **Outstanding Deliveries** banner when outbox has `unknown`/`paused`/`rejected` items, and **Welcome** onboarding when zero hosts are paired. |
| **E2** | **Bots** (List + Profile + Topics + Items + Memory + Live Pages + Connectors + Collaboration) | **3** | **Bots List**: horizontal Bot Roster chips (animated working arc, needs-you badge, unread dot, tap to open home chat, long-press for profile) + host filter sheet + searchable Bot directory. **Bot Profile (`BotDetails`)**: avatar/color wash header, Home Chat CTA, Topics list + **New Topic** sheet, **Items** list (`BotItemView` with comment & multi-choice `decide` form), **MEMORY.md** editor (optimistic signature conflict check + save), **Live Pages** list (fetches signed HTML preview), **Connectors** sheet (enable/disable + reconnect), and **Collaboration / Team** view (bot DMs, groups, post question/handoff, cross-host transfer). |
| **E3** | **Workspace** (Recent / Projects / Sets + Filters + New Conversation + Thread Quick Actions) | **3** | Segmented switcher (**Recent** / **Projects** / **Sets**), inline header search + multi-facet filter sheet (host, status: working/needs-you/unread/pinned, agent), collapsible project/set groups with `ProjectBadge` & indented `ThreadRow`s, "Load older" (`hasOlder`), **ThreadQuickActionsSheet** on long-press (Rename, Pin/Unpin, Archive, Delete), and **NewConversation** flow (project/set picker sheet, Agent & Model picker sheet, reasoning effort selector, immediate composer send). |
| **E4** | **Conversation** (Timeline + All 7 Sheets) | **4** | Inverted/bottom-anchored message timeline with `ChatSkeleton`, `OlderHistorySkeleton`, scroll-to-latest jump button, deep-link message highlight, `UserMessageBody`, `Reply` streaming Markdown, `TurnWorkLog`, `SubagentResultCard`, `DeliverableDiffCard`, `CompactionDivider`, inline Approval/Question cards, `WorkProgressStrip`, and 2-row `Composer`. All sheets working: **(1) More/Info Sheet** (source, `ContextUsageCard` + Compact/Clear, live status, cwd, Bot profile link, Workspace tools links, Switch Runtime, Rename, Pin/Unpin, Fork, Refresh, Archive, Delete), **(2) RuntimePickerSheet** (agents + models + 5 reasoning levels `Default/Low/Med/High/XHigh`), **(3) RenameConversationSheet**, **(4) ForkConversationSheet** (with isolated Git Worktree toggle), **(5) FollowUpQueueSheet** (reorder up/down, edit in composer, remove, stop & send first), **(6) MessageActionsSheet + MessageSelectQuoteSheet** (copy full, select/pick passage/code block, quote, reuse in composer, fork from here), **(7) FilePreviewSheet** (rendered Markdown vs Raw toggle, line highlight `L10-L20`, copy path/content, paged read more, open in Files). |
| **E5** | **Development** (Files, Diff, Commits, Branches, Tool Output, Terminal) | **3** | 5 modes routed from Conversation/Composer (`/files`, `/diff`, `/terminal`): **Files** (`FileBrowserView` with breadcrumbs, search, split pane, paged code viewer, line selection quote/copy), **Changes/Diff** (segmented pill: Working Tree Diff / Turn Diff via `diffId` / **Commits** history via `dock_git_log` → commit diff via `dock_git_commit_diff` / **Branches** via `dock_git_branches` showing current, upstream, `↑ahead`/`↓behind`, default), **Tool Output** (read-only list of conversation tool invocations with copy), **Terminal** (session create/resume, dark `#151618` output pane, quick control keys `Esc`/`Tab`/`↑↓←→`/`Ctrl+C`/`Ctrl+D`/`Ctrl+L`/`Enter`, Copy/Paste, End session confirmation), and optional **Preview** URL input when host capability allows. |
| **E6** | **Tasks** (Schedules + Automations + Runs + Controls) | **3** | Segmented **Schedules** / **Automations** view + Run History filter + inline search; timezone-aware next/last run display (`when()` showing host timezone vs local timezone); **TaskDetails** screen with Enable/Disable toggle, **Run Now** button, **Cancel Active Run** button, daily schedule time editor (`HH:MM` → `scheduled_task_save`), full **Run History** list with expandable step outputs/handoffs/errors and deep-link to associated Conversation. |
| **E7** | **Connect & Settings** (Welcome, Demo, Link, Direct Pair + LAN mDNS, Device Details, Proxy, Preferences, Usage, Receipts, Diagnostics) | **3** | **Welcome**: Kivio logo, "Sign in with Kivio Link", "Pair Directly", and prominent **"Try Demo"** button. **Link Login**: relay URL field, OAuth Device Auth code display (`CopyCodeButton` + browser link + polling spinner + cancel) + email/password login fallback when `passwordAuthEnabled`. **Direct Pair**: LAN mDNS auto-scan list (highlighting Tailscale HTTPS + LAN hosts), paste `#pair=` URL or manual HTTPS URL → probe descriptor → enter 16/24-char code → pair (QR scan button gracefully falls back to paste/manual on desktop). **Settings & Subpages**: Account section + Sign Out (retains Direct), Computers list → **DeviceDetails** (DeviceEmblem, route switcher between Link & Direct/Tailscale HTTPS for same device, `verificationCode`, Retry, Revoke / Remove), **NetworkProxy** (System / None / Custom URL + bypass rules + Test Proxy latency ms), **Appearance** (System/Light/Dark), **Language** (System/中文/English), **Interaction** toggles (Haptics, Resume), **Usage** (`today`/`7d`/`30d` requests, failures, total/input/output tokens), **Receipts** (delivery outbox inspector + retry/reconcile/cancel), and **Sanitized Diagnostics** (Copy / Export report). |

---

## Verification Matrix for Objective Scoring

When auditing the finished NSH rebuild, the verifier should execute and record:

1. **Static & Automated Checks**:
   - `(cd nsh && nsh check)` — TypeScript & NSH manifest validation passes cleanly.
   - `(cd nsh && nsh test)` — Unit/integration tests for Rust transport (DPoP, vault, proxy parser/bypass, WS framing/chunking), Core Signals store (chat, directory, journal, cache, demo), UI tokens/emblems, and AI chat parsers (`composerTokens`, `diff`, `subagentNotice`, `markdown`).
2. **Design & Token Audit**:
   - Diff `nsh/packages/kivio-ui/` palette hex values directly against the Light & Night table in Track B (exact match on `bg`, `card`, `surface`, `bubble`, `text`, `accent`, `danger`, `success`, `warning`, `DEVICE_PALETTE`, `BOT_INKS`, `TINTS`, syntax colors).
   - Verify Phone (`< 600px`) renders Bottom Dock and Desktop/Tablet (`>= 800px`) renders Left Rail + Master-Detail Split Pane.
3. **Interactive Walkthrough (Demo Mode + Live/Mock Transport)**:
   - Launch → Welcome → Enter Demo Mode → verify Home (Needs You / Working / Recent), Bots (roster + profile + items + memory + pages + connectors + collaboration), Workspace (Recent/Projects/Sets + New Conversation + long-press quick actions), Conversation (streaming Markdown + Reasoning + TurnWorkLog + Subagent card + Inline Approval + Multi-choice Question + WorkProgressStrip + ContextUsageCard Compact/Clear + CompactionDivider + Composer `/`/`$`/`@` popover + all 7 sheets), Development (Files + Working/Turn Diff + Commits + Branches + Tool Output + Terminal), Tasks (Schedules + Automations + Run Detail + Controls), Settings (Link + Direct Pair + LAN mDNS + Device Details route switch + Proxy + Theme/Language switch + Usage + Receipts + Sanitized Diagnostics).
4. **Score Tally**: Sum earned points across `[A1..A7]`, `[B1..B6]`, `[C1..C8]`, `[D1..D7]`, `[E1..E7]` out of `100`. Target `>= 90 / 100` (hard minimum `>= 80 / 100`).
