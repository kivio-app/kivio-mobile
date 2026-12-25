use crate::desktop::Desktop;
use crate::gateway::LinkState;
use crate::session::{self, Card};
use std::{
    ffi::OsString,
    os::windows::ffi::OsStringExt,
    path::PathBuf,
    ptr::{null, null_mut},
    sync::mpsc,
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    Security::{
        GetLengthSid, GetTokenInformation, IsValidSid, TokenSessionId, TokenUser, TOKEN_QUERY,
        TOKEN_USER,
    },
    System::{Diagnostics::ToolHelp::*, LibraryLoader::GetModuleHandleW, Threading::*},
    UI::{
        Controls::{DRAWITEMSTRUCT, ODS_DISABLED, ODS_FOCUS, ODS_SELECTED},
        HiDpi::*,
        Input::KeyboardAndMouse::EnableWindow,
        WindowsAndMessaging::*,
    },
};

unsafe fn process_identity(process: HANDLE) -> Option<(u32, Vec<u8>)> {
    let mut token: HANDLE = null_mut();
    if OpenProcessToken(process, TOKEN_QUERY, &mut token) == 0 || token.is_null() {
        return None;
    }
    let mut session_id = 0u32;
    let mut session_len = 0u32;
    let has_session = GetTokenInformation(
        token,
        TokenSessionId,
        (&mut session_id as *mut u32).cast(),
        std::mem::size_of::<u32>() as u32,
        &mut session_len,
    ) != 0;
    let mut needed = 0u32;
    let _ = GetTokenInformation(token, TokenUser, null_mut(), 0, &mut needed);
    let result = if has_session && (1..=4096).contains(&needed) {
        let mut buf = vec![0u8; needed as usize];
        if GetTokenInformation(
            token,
            TokenUser,
            buf.as_mut_ptr().cast(),
            needed,
            &mut needed,
        ) != 0
        {
            let user = &*(buf.as_ptr() as *const TOKEN_USER);
            if !user.User.Sid.is_null() && IsValidSid(user.User.Sid) != 0 {
                let len = GetLengthSid(user.User.Sid) as usize;
                let sid = std::slice::from_raw_parts(user.User.Sid as *const u8, len).to_vec();
                Some((session_id, sid))
            } else {
                None
            }
        } else {
            None
        }
    } else {
        None
    };
    CloseHandle(token);
    result
}

fn local_canonical_executable(raw: &PathBuf, expected_name: &str) -> Option<PathBuf> {
    let canonical = std::fs::canonicalize(raw).ok()?;
    let text = canonical.to_str()?;
    let stripped = text.strip_prefix(r"\\?\").unwrap_or(text);
    let bytes = stripped.as_bytes();
    if stripped.starts_with(r"\\")
        || stripped
            .get(..4)
            .is_some_and(|p| p.eq_ignore_ascii_case(r"UNC\"))
        || bytes.len() < 4
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1] != b':'
        || bytes[2] != b'\\'
    {
        return None;
    }
    let clean = PathBuf::from(stripped);
    clean
        .file_name()
        .is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(expected_name))
        .then_some(clean)
}

fn host_executable() -> Result<Desktop, String> {
    // Do not run an executable from the working directory or from PATH.
    // Use only the installed desktop image running in our own session & user SID.
    let mut paths: Vec<PathBuf> = Vec::new();
    let mut seen_keys = std::collections::HashSet::new();
    unsafe {
        let current_identity =
            process_identity(GetCurrentProcess()).ok_or("无法核验当前 Windows 会话与账号。")?;
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return Err("无法读取正在运行的 Kivio。".into());
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of_val(&entry) as u32;
        let mut more = Process32FirstW(snapshot, &mut entry);
        while more != 0 {
            let len = entry
                .szExeFile
                .iter()
                .position(|&x| x == 0)
                .unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..len]).to_lowercase();
            if matches!(
                name.as_str(),
                "kivio.exe" | "kivio desktop.exe" | "kivio-desktop.exe"
            ) {
                let process =
                    OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, entry.th32ProcessID);
                if !process.is_null() {
                    if process_identity(process).as_ref() == Some(&current_identity) {
                        let mut text = vec![0u16; 32768];
                        let mut count = text.len() as u32;
                        if QueryFullProcessImageNameW(process, 0, text.as_mut_ptr(), &mut count)
                            != 0
                        {
                            let raw =
                                PathBuf::from(OsString::from_wide(&text[..count as usize]));
                            if let Some(clean) = local_canonical_executable(&raw, &name) {
                                let key = clean.to_string_lossy().to_lowercase();
                                if seen_keys.insert(key) {
                                    paths.push(clean);
                                }
                            }
                        }
                    }
                    CloseHandle(process);
                }
            }
            more = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
    }
    if paths.len() > 1 {
        return Err("检测到多个版本的 Kivio，请只保留要连接的版本。".into());
    }
    Ok(Desktop {
        binary: paths
            .pop()
            .ok_or("请先打开 Kivio 电脑版，然后点「重新连接」。")?,
        #[cfg(test)]
        fixture: None,
    })
}

const REFRESH: i32 = 101;
const ADAPTER: i32 = 102;
const W: i32 = 384;
const H: i32 = 550;
const INK: u32 = 0x201e1c;
const SUB: u32 = 0x706961;
const BLUE: u32 = 0xed6832;
const PAPER: u32 = 0xf9fafb;
const WHITE: u32 = 0xffffff;
const MINT: u32 = 0x527609;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}
fn px(n: i32, dpi: u32) -> i32 {
    (n * dpi as i32 + 48) / 96
}
fn bounds(x: i32, y: i32, w: i32, h: i32, dpi: u32) -> RECT {
    RECT {
        left: px(x, dpi),
        top: px(y, dpi),
        right: px(x + w, dpi),
        bottom: px(y + h, dpi),
    }
}

struct State {
    tx: Option<mpsc::Sender<bool>>,
    rx: mpsc::Receiver<Result<Card, String>>,
    worker: Option<std::thread::JoinHandle<()>>,
    card: Option<Card>,
    busy: bool,
    error: Option<String>,
    last: (LinkState, bool, u64),
    automatic_code: bool,
}

impl Drop for State {
    fn drop(&mut self) {
        // Close inbox first so the worker unregisters mDNS before process exit.
        self.tx.take();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

impl State {
    fn start() -> Self {
        let (tx, inbox) = mpsc::channel();
        let (results, rx) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            let mut session = None;
            while let Ok(switch) = inbox.recv() {
                let result = session::prepare(&mut session, switch, host_executable);
                if result.is_err() {
                    session = None;
                }
                if results.send(result).is_err() {
                    break;
                }
            }
        });
        let mut state = Self {
            tx: Some(tx),
            rx,
            worker: Some(worker),
            card: None,
            busy: false,
            error: None,
            last: (LinkState::Waiting, false, 0),
            automatic_code: true,
        };
        state.ask(false);
        state
    }
    fn ask(&mut self, switch: bool) {
        if self.busy {
            return;
        }
        self.busy = self.tx.as_ref().is_some_and(|tx| tx.send(switch).is_ok());
        if let Some(card) = &self.card {
            card.presence.clear_grant();
        }
        self.error = None;
        self.card = None;
        self.last = (LinkState::Waiting, false, 0);
        if !self.busy {
            self.error = Some("请重新打开 Kivio 直连。".into());
        }
    }
    fn view(&self) -> (LinkState, bool, u64) {
        let Some(card) = &self.card else {
            return (LinkState::Waiting, false, 0);
        };
        let state = card.presence.state();
        let seconds = card
            .pairing
            .expires_ms
            .saturating_sub(crate::desktop::now_ms())
            .div_ceil(1000);
        if state != LinkState::DesktopOffline && seconds != 0 && card.presence.pairing() {
            (state, true, seconds)
        } else {
            (state, false, 0)
        }
    }
    fn title(&self) -> &'static str {
        let (link, valid, _) = self.last;
        match link {
            _ if self.busy => "Kivio 直连 · 正在准备",
            _ if self.error.is_some() => "Kivio 直连 · 请重试",
            _ if valid => "Kivio 直连 · 扫码连接",
            LinkState::Connected => "Kivio 直连 · 手机已连接",
            LinkState::Reconnecting => "Kivio 直连 · 等待重连",
            LinkState::DesktopOffline => "Kivio 直连 · 电脑端未响应",
            LinkState::Waiting => "Kivio 直连",
        }
    }
    fn update(&mut self) -> bool {
        let mut changed = false;
        if let Ok(value) = self.rx.try_recv() {
            self.busy = false;
            changed = true;
            match value {
                Ok(info) => self.card = Some(info),
                Err(reason) => self.error = Some(reason),
            }
        }
        if let Some(card) = &self.card {
            // On startup an already-paired phone can reconnect while the
            // first QR is being drawn. Never leave that unused code exposed.
            // Explicit "Connect another phone" remains available.
            if self.automatic_code && card.presence.pairing() {
                card.presence.retire_startup_code();
            }
            if card.presence.state() == LinkState::DesktopOffline {
                card.presence.clear_grant();
            }
        }
        let view = self.view();
        if self.last != view {
            self.last = view;
            changed = true;
        }
        changed
    }
    fn actions(&self) -> (&'static str, bool) {
        if self.busy {
            return ("正在准备…", false);
        }
        let (link, valid, _) = self.last;
        let live = link == LinkState::Connected;
        let primary = if self.error.is_some() || link == LinkState::DesktopOffline {
            "重新连接"
        } else if valid {
            "刷新二维码"
        } else if live {
            "连接另一台手机"
        } else {
            "重新生成直连码"
        };
        let choose = !live && self.card.as_ref().is_some_and(|card| card.more);
        (primary, choose)
    }
}
thread_local! {static SCREEN:std::cell::RefCell<Option<State>>=const {std::cell::RefCell::new(None)};}

struct Canvas {
    dc: HDC,
    dpi: u32,
}
impl Canvas {
    fn at(&self, x: i32, y: i32, w: i32, h: i32) -> RECT {
        bounds(x, y, w, h, self.dpi)
    }
    fn fill(&self, rect: RECT, color: u32) {
        unsafe {
            let brush = CreateSolidBrush(color);
            FillRect(self.dc, &rect, brush);
            DeleteObject(brush);
        }
    }
    fn pill(&self, rect: RECT, r: i32, color: u32, edge: u32) {
        unsafe {
            let brush = CreateSolidBrush(color);
            let pen = CreatePen(PS_SOLID, 1, edge);
            let old = SelectObject(self.dc, brush);
            let line = SelectObject(self.dc, pen);
            let radius = px(2 * r, self.dpi);
            RoundRect(
                self.dc,
                rect.left,
                rect.top,
                rect.right,
                rect.bottom,
                radius,
                radius,
            );
            SelectObject(self.dc, line);
            SelectObject(self.dc, old);
            DeleteObject(pen);
            DeleteObject(brush);
        }
    }
    fn label(&self, rect: RECT, text: &str, size: i32, bold: bool, color: u32) {
        let mut rect = rect;
        let font = wide("Microsoft YaHei UI");
        let value = wide(text);
        unsafe {
            let handle = CreateFontW(
                -px(size, self.dpi),
                0,
                0,
                0,
                if bold { 600 } else { 400 },
                0,
                0,
                0,
                DEFAULT_CHARSET as u32,
                0,
                0,
                CLEARTYPE_QUALITY as u32,
                0,
                font.as_ptr(),
            );
            let old = SelectObject(self.dc, handle);
            SetTextColor(self.dc, color);
            SetBkMode(self.dc, TRANSPARENT as i32);
            DrawTextW(
                self.dc,
                value.as_ptr(),
                -1,
                &mut rect,
                DT_CENTER | DT_VCENTER | DT_NOPREFIX | DT_SINGLELINE | DT_END_ELLIPSIS,
            );
            SelectObject(self.dc, old);
            DeleteObject(handle);
        }
    }
    fn center(&self, top: i32, height: i32, s: &str, size: i32, bold: bool, color: u32) {
        self.label(self.at(18, top, W - 36, height), s, size, bold, color);
    }
    fn qr(&self, qr: &qrcodegen::QrCode) {
        // No fractional QR modules or interpolation. Keep the full four-module quiet zone.
        let n = qr.size();
        let unit = px(250, self.dpi) / (n + 8);
        let left = (px(W, self.dpi) - unit * n) / 2;
        let top = px(226, self.dpi) - unit * n / 2;
        unsafe {
            let brush = CreateSolidBrush(INK);
            for y in 0..n {
                for x in 0..n {
                    if qr.get_module(x, y) {
                        let x = left + x * unit;
                        let y = top + y * unit;
                        let rect = RECT {
                            left: x,
                            top: y,
                            right: x + unit,
                            bottom: y + unit,
                        };
                        FillRect(self.dc, &rect, brush);
                    }
                }
            }
            DeleteObject(brush);
        }
    }
    fn computer(&self, ok: bool) {
        let color = if ok { MINT } else { BLUE };
        self.pill(
            self.at(136, 153, 112, 112),
            56,
            if ok { 0xe8f4e3 } else { 0xffeee5 },
            WHITE,
        );
        self.pill(self.at(161, 183, 62, 43), 7, color, color);
        self.pill(self.at(165, 187, 54, 35), 4, WHITE, WHITE);
        self.pill(self.at(190, 225, 4, 12), 1, color, color);
        self.pill(self.at(178, 236, 28, 4), 2, color, color);
        if ok {
            self.pill(self.at(174, 197, 36, 16), 8, MINT, MINT);
            self.pill(self.at(184, 202, 4, 6), 2, WHITE, WHITE);
            self.pill(self.at(196, 202, 4, 6), 2, WHITE, WHITE);
        }
    }
    fn paint(&self, state: &State) {
        self.fill(self.at(0, 0, W, H), PAPER);
        let (link, valid, secs) = state.last;
        let live = link == LinkState::Connected;
        if state.busy {
            self.computer(false);
            self.center(283, 33, "正在连接 Kivio…", 20, true, INK);
        } else if let Some(message) = &state.error {
            self.computer(false);
            self.center(279, 36, "暂时无法连接", 21, true, INK);
            // Two lines are available for long action hints, including large display scaling.
            let bottom = message
                .char_indices()
                .nth(23)
                .map(|(i, _)| i)
                .unwrap_or(message.len());
            self.center(323, 23, &message[..bottom], 13, false, SUB);
            self.center(346, 23, &message[bottom..], 13, false, SUB);
        } else if let Some(info) = &state.card {
            if valid {
                self.center(23, 38, "用手机扫码连接", 23, true, INK);
                self.center(63, 23, "Kivio 手机端  /  电脑  /  扫码连接", 14, false, SUB);
                self.pill(self.at(65, 99, 254, 254), 24, WHITE, 0xe8e6e4);
                self.qr(&info.pairing.qr);
                self.center(
                    360,
                    33,
                    &format!("核对码   {}", info.pairing.fingerprint),
                    17,
                    true,
                    INK,
                );
                self.center(
                    396,
                    22,
                    &format!("仅供一次配对  ·  {}:{:02} 后过期", secs / 60, secs % 60),
                    13,
                    false,
                    SUB,
                );
            } else {
                self.computer(live);
                let (heading, hint, detail) = match link {
                    LinkState::Connected => (
                        "手机已连接",
                        "保持此窗口开启，最小化后仍可使用。",
                        "关闭窗口即可断开局域网直连。",
                    ),
                    LinkState::Reconnecting => (
                        "等待手机重连",
                        "回到手机端「电脑」即可重连。",
                        "已经配对，无需重新扫码。",
                    ),
                    LinkState::DesktopOffline => (
                        "电脑端未响应",
                        "请确认 Kivio 电脑版仍在运行。",
                        "如果电脑端已重启，请点「重新连接」。",
                    ),
                    LinkState::Waiting => (
                        "等待手机连接",
                        "已配对的手机可自动重连。",
                        "首次连接或二维码失效时，请重新生成。",
                    ),
                };
                self.center(281, 37, heading, 23, true, if live { MINT } else { INK });
                self.center(326, 23, hint, 14, false, SUB);
                self.center(357, 22, detail, 13, false, SUB);
            }
            self.center(
                420,
                29,
                &format!("{}  ·  {}  ·  {}", info.host, info.network, info.ip),
                12,
                false,
                SUB,
            );
        }
    }
    fn button(&self, rect: RECT, kind: i32, caption: &str, flags: u32) {
        let more = kind == ADAPTER;
        let pressed = flags & ODS_SELECTED != 0;
        self.fill(rect, PAPER);
        let bg = if more {
            if pressed {
                0xe7e7e5
            } else {
                WHITE
            }
        } else if flags & ODS_DISABLED != 0 {
            0xeae8e7
        } else if pressed {
            0xc34f27
        } else {
            BLUE
        };
        let fg = if flags & ODS_DISABLED != 0 {
            SUB
        } else if more {
            INK
        } else {
            WHITE
        };
        let outline = if flags & ODS_FOCUS != 0 {
            INK
        } else if more {
            0xd9d7d3
        } else {
            bg
        };
        self.pill(rect, 14, bg, outline);
        self.label(rect, caption, 14, true, fg);
    }
}

fn positions(dpi: u32, more: bool) -> (RECT, RECT) {
    if more {
        (
            bounds(153, 468, 197, 46, dpi),
            bounds(34, 468, 109, 46, dpi),
        )
    } else {
        (bounds(50, 468, 284, 46, dpi), bounds(34, 468, 109, 46, dpi))
    }
}

unsafe fn layout(hwnd: HWND) {
    let Some((primary, more, busy, title)) = SCREEN.with(|slot| {
        let screen = slot.borrow();
        let s = screen.as_ref()?;
        let (label, adapter) = s.actions();
        Some((label, adapter, s.busy, s.title()))
    }) else {
        return;
    };
    SetWindowTextW(hwnd, wide(title).as_ptr());
    let dpi = GetDpiForWindow(hwnd);
    let (main, interface) = positions(dpi, more);
    for (id, rect, text) in [(REFRESH, main, primary), (ADAPTER, interface, "切换网络")] {
        let ctl = GetDlgItem(hwnd, id);
        if ctl.is_null() {
            continue;
        }
        SetWindowTextW(ctl, wide(text).as_ptr());
        EnableWindow(ctl, (!busy) as i32);
        SetWindowPos(
            ctl,
            null_mut(),
            rect.left,
            rect.top,
            rect.right - rect.left,
            rect.bottom - rect.top,
            SWP_NOZORDER | SWP_NOACTIVATE,
        );
        ShowWindow(
            ctl,
            if more || id == REFRESH {
                SW_SHOWNA
            } else {
                SW_HIDE
            },
        );
        InvalidateRect(ctl, null(), 0);
    }
    InvalidateRect(hwnd, null(), 0);
}

unsafe fn paint(hwnd: HWND) {
    let mut info: PAINTSTRUCT = std::mem::zeroed();
    let out = BeginPaint(hwnd, &mut info);
    let dpi = GetDpiForWindow(hwnd);
    let w = px(W, dpi);
    let h = px(H, dpi);
    let mem = CreateCompatibleDC(out);
    let bitmap = CreateCompatibleBitmap(out, w, h);
    let old = SelectObject(mem, bitmap);
    SCREEN.with(|slot| {
        if let Some(s) = slot.borrow().as_ref() {
            Canvas { dc: mem, dpi }.paint(s);
        }
    });
    BitBlt(out, 0, 0, w, h, mem, 0, 0, SRCCOPY);
    SelectObject(mem, old);
    DeleteObject(bitmap);
    DeleteDC(mem);
    EndPaint(hwnd, &info);
}

unsafe extern "system" fn procedure(hwnd: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        handle_message(hwnd, message, w, l)
    }))
    .unwrap_or_else(|_| DefWindowProcW(hwnd, message, w, l))
}

unsafe fn handle_message(hwnd: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match message {
        WM_ERASEBKGND => 1,
        WM_PAINT => {
            paint(hwnd);
            0
        }
        WM_COMMAND if matches!((w & 65535) as i32, REFRESH | ADAPTER) && (w >> 16) == 0 => {
            SCREEN.with(|slot| {
                if let Some(s) = slot.borrow_mut().as_mut() {
                    s.automatic_code = false;
                    s.ask(w as i32 == ADAPTER)
                }
            });
            layout(hwnd);
            0
        }
        WM_DRAWITEM if l != 0 => {
            let item = &*(l as *const DRAWITEMSTRUCT);
            let id = item.CtlID as i32;
            if matches!(id, REFRESH | ADAPTER) {
                let mut buffer = [0u16; 64];
                let len = GetWindowTextW(item.hwndItem, buffer.as_mut_ptr(), buffer.len() as i32);
                Canvas {
                    dc: item.hDC,
                    dpi: GetDpiForWindow(hwnd),
                }
                .button(
                    item.rcItem,
                    id,
                    &String::from_utf16_lossy(&buffer[..len.max(0) as usize]),
                    item.itemState,
                );
                1
            } else {
                0
            }
        }
        WM_TIMER => {
            let (changed, countdown) = SCREEN.with(|slot| {
                let mut state = slot.borrow_mut();
                let Some(s) = state.as_mut() else {
                    return (false, false);
                };
                let previous = s.last;
                let changed = s.update();
                (changed, previous.0 == s.last.0 && previous.1 && s.last.1)
            });
            if changed && countdown {
                // Keep the QR and native buttons still while the clock ticks.
                let timer = bounds(0, 394, W, 26, GetDpiForWindow(hwnd));
                InvalidateRect(hwnd, &timer, 0);
            } else if changed {
                layout(hwnd)
            }
            0
        }
        WM_DPICHANGED if l != 0 => {
            let suggested = &*(l as *const RECT);
            SetWindowPos(
                hwnd,
                null_mut(),
                suggested.left,
                suggested.top,
                suggested.right - suggested.left,
                suggested.bottom - suggested.top,
                SWP_NOZORDER | SWP_NOACTIVATE,
            );
            layout(hwnd);
            0
        }
        WM_DESTROY => {
            KillTimer(hwnd, 1);
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, message, w, l),
    }
}

pub fn run() {
    // HWNDs, painting and the UI state stay on this thread. The worker passes
    // only value types and atomics, never pointers to Windows-owned memory.
    unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let instance = GetModuleHandleW(null());
        let class = wide("KivioDirectPair");
        let wc = WNDCLASSW {
            lpfnWndProc: Some(procedure),
            hInstance: instance,
            hCursor: LoadCursorW(null_mut(), IDC_ARROW),
            lpszClassName: class.as_ptr(),
            hIcon: LoadIconW(instance, std::ptr::without_provenance(1)),
            ..Default::default()
        };
        if RegisterClassW(&wc) == 0 {
            return;
        }
        let dpi = GetDpiForSystem();
        let style = WS_OVERLAPPED | WS_CAPTION | WS_MINIMIZEBOX | WS_SYSMENU | WS_CLIPCHILDREN;
        let mut rect = bounds(0, 0, W, H, dpi);
        AdjustWindowRectExForDpi(&mut rect, style, 0, 0, dpi);
        let w = rect.right - rect.left;
        let h = rect.bottom - rect.top;
        let hwnd = CreateWindowExW(
            0,
            class.as_ptr(),
            wide("Kivio 直连").as_ptr(),
            style,
            (GetSystemMetrics(SM_CXSCREEN) - w) / 2,
            ((GetSystemMetrics(SM_CYSCREEN) - h) / 2).max(0),
            w,
            h,
            null_mut(),
            null_mut(),
            instance,
            null(),
        );
        if hwnd.is_null() {
            return;
        }
        for id in [REFRESH, ADAPTER] {
            CreateWindowExW(
                0,
                wide("BUTTON").as_ptr(),
                wide("").as_ptr(),
                WS_CHILD | WS_TABSTOP | BS_OWNERDRAW as u32,
                0,
                0,
                0,
                0,
                hwnd,
                id as usize as HMENU,
                instance,
                null(),
            );
        }
        SCREEN.with(|s| s.replace(Some(State::start())));
        layout(hwnd);
        SetTimer(hwnd, 1, 200, None);
        ShowWindow(hwnd, SW_SHOWNORMAL);
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            if IsDialogMessageW(hwnd, &msg) == 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        SCREEN.with(|s| s.replace(None));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offline_window() -> State {
        let (tx, _) = mpsc::channel();
        let (_, rx) = mpsc::channel();
        State {
            tx: Some(tx),
            rx,
            worker: None,
            card: None,
            busy: false,
            error: None,
            last: (LinkState::Waiting, false, 0),
            automatic_code: true,
        }
    }

    #[test]
    fn title_and_action_follow_the_same_verified_state() {
        let mut window = offline_window();
        for (link, showing, title, button) in [
            (LinkState::Connected, false, "手机已连接", "连接另一台手机"),
            (LinkState::Connected, true, "扫码连接", "刷新二维码"),
            (LinkState::DesktopOffline, false, "电脑端未响应", "重新连接"),
            (LinkState::Reconnecting, false, "等待重连", "重新生成直连码"),
        ] {
            window.last = (link, showing, if showing { 60 } else { 0 });
            assert!(window.title().ends_with(title));
            assert_eq!(window.actions(), (button, false));
        }
    }

    #[test]
    fn refresh_never_preserves_an_old_pairing_screen() {
        let mut window = offline_window();
        window.last = (LinkState::Waiting, true, 75);
        window.ask(false);
        assert_eq!(window.last, (LinkState::Waiting, false, 0));
        assert_eq!(window.actions(), ("重新连接", false));
        assert!(window.title().ends_with("请重试"));
    }
}
