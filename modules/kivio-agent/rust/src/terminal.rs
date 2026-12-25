//! In-memory terminal emulator for the phone's native canvas. PTY bytes are
//! data only: no URL handling, clipboard control or synthetic key replies.
use jni::{
    objects::{JByteArray, JObject},
    sys::{jboolean, jint, jlong, jstring},
    JNIEnv,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    num::NonZeroU16,
    panic::{catch_unwind, AssertUnwindSafe},
    sync::{LazyLock, Mutex},
};

const HISTORY: usize = 1800;
const MAX_CHUNK: usize = 4 * 1024 * 1024;

fn size(value: i32, min: u16, max: u16) -> NonZeroU16 {
    NonZeroU16::new(value.clamp(min.into(), max.into()) as u16).unwrap()
}

fn color(value: vt100::Color) -> i32 {
    match value {
        vt100::Color::Default => -1,
        vt100::Color::Idx(n) => n.into(),
        vt100::Color::Rgb(r, g, b) => {
            0x1000000 | (i32::from(r) << 16) | (i32::from(g) << 8) | i32::from(b)
        }
    }
}

// Column interval [start,end), foreground, background, flags, displayed cells.
// Trim *only* empty default cells at line ends. Styled spaces matter to TUIs.
#[derive(Serialize, Debug)]
struct Span(u16, u16, i32, i32, u8, String);
#[derive(Serialize, Debug)]
struct Display {
    cols: u16,
    rows: u16,
    x: u16,
    y: u16,
    cursor: bool,
    wrapped: bool,
    alternate: bool,
    bracketed: bool,
    application: bool,
    offset: usize,
    total: usize,
    wraps: Vec<bool>,
    lines: Vec<Vec<Span>>,
}

fn spans(screen: &vt100::Screen, row: u16, start: u16, stop: u16) -> Vec<Span> {
    let mut line: Vec<Span> = Vec::new();
    for source in start..stop {
        let Some(cell) = screen.cell(row, source) else {
            continue;
        };
        if cell.is_wide_continuation() {
            continue;
        }
        let col = source - start;
        let fg = color(cell.fgcolor());
        let bg = color(cell.bgcolor());
        let flags = (cell.bold() as u8)
            | ((cell.dim() as u8) << 1)
            | ((cell.italic() as u8) << 2)
            | ((cell.underline() as u8) << 3)
            | ((cell.inverse() as u8) << 4);
        if !cell.has_contents() && bg == -1 && flags == 0 {
            continue;
        }
        let end = (col + if cell.is_wide() { 2 } else { 1 }).min(stop - start);
        let text = if cell.has_contents() {
            cell.contents()
        } else {
            " "
        };
        if let Some(last) = line.last_mut() {
            if last.1 == col && last.2 == fg && last.3 == bg && last.4 == flags {
                last.1 = end;
                last.5.push_str(text);
                continue;
            }
        }
        line.push(Span(col, end, fg, bg, flags, text.to_owned()));
    }
    line
}

/// Read-only window into a wider PTY. Source rows and cells never move in
/// the VT parser. That matters on Windows, where resizing a wrapped PSReadLine
/// prompt can leave the shell editing at the old column.
#[derive(Copy, Clone)]
struct Slice {
    source: usize,
    start: u16,
    end: u16,
    continued: bool,
}

fn segments(
    screen: &vt100::Screen,
    row: u16,
    source: usize,
    width: u16,
    caret: Option<u16>,
) -> Vec<Slice> {
    let cols = screen.size().1.get();
    let mut end = cols;
    while end > 0
        && screen.cell(row, end - 1).is_none_or(|cell| {
            !(cell.has_contents()
                || cell.is_wide_continuation()
                || color(cell.bgcolor()) != -1
                || cell.inverse()
                || cell.underline())
        })
    {
        end -= 1;
    }
    if let Some(col) = caret {
        end = end.max(col.saturating_add(1).min(cols))
    }
    let mut start = 0;
    let mut out = Vec::new();
    loop {
        let mut right = (start + width).min(end);
        // A wide glyph belongs to exactly one line, including when it
        // occupies the last available column and the following column.
        if right < end
            && screen
                .cell(row, right)
                .is_some_and(|c| c.is_wide_continuation())
        {
            right -= 1;
        }
        out.push(Slice {
            source,
            start,
            end: right,
            continued: right < end || screen.row_wrapped(row),
        });
        if right >= end {
            break;
        }
        start = right;
    }
    out
}

fn projected(screen: &mut vt100::Screen, width: u16, rows: u16, requested: usize) -> Display {
    screen.set_scrollback(0);
    let height = rows as usize;
    let history = screen.scrollback_len();
    let (cy, cx) = screen.cursor_position();
    let cx = cx.min(screen.size().1.get() - 1);
    let mut live = Vec::new();
    let mut caret = (0usize, 0u16);
    let mut last = 0usize;
    for row in 0..screen.size().0.get() {
        let parts = segments(
            screen,
            row,
            history + row as usize,
            width,
            (row == cy).then_some(cx),
        );
        if row == cy {
            for (i, s) in parts.iter().enumerate() {
                if (s.start..s.end).contains(&cx) {
                    caret = (live.len() + i, cx - s.start)
                }
            }
        }
        live.extend(parts);
        if row == cy || live.last().is_some_and(|s| s.end != 0) {
            last = live.len()
        }
    }
    // Ignore unused blank lines below a short prompt. Preserve the caret
    // if a terminal application also paints below it.
    let mut top = last.saturating_sub(height);
    if !screen.hide_cursor() {
        top = top.min(caret.0)
    }
    let mut earlier = Vec::new();
    let mut unread = history;
    // The common case reads no scrollback. Only measure enough older rows
    // to cover this drag. The total is a lower bound until we reach the top.
    // When the keyboard closes, a taller viewport can use recent history
    // above the logical screen instead of showing an empty lower half.
    let gap = height.saturating_sub(last);
    while requested.saturating_add(gap) > top + earlier.len() && unread > 0 {
        unread -= 1;
        screen.set_scrollback(history - unread);
        earlier.extend(segments(screen, 0, unread, width, None).into_iter().rev());
    }
    let fill = gap.min(earlier.len());
    let available = top + earlier.len() - fill;
    let offset = requested.min(available);
    let skip = offset + fill;
    let total = available + unread;
    let mut lines = Vec::with_capacity(height);
    let mut wraps = Vec::with_capacity(height);
    for i in 0..height {
        let pos = top + i;
        let part = if pos < skip {
            earlier.get(skip - pos - 1)
        } else {
            live.get(pos - skip)
        };
        if let Some(s) = part {
            screen.set_scrollback(history.saturating_sub(s.source));
            let row = s.source.saturating_sub(history) as u16;
            lines.push(spans(screen, row, s.start, s.end));
            wraps.push(s.continued);
        } else {
            lines.push(Vec::new());
            wraps.push(false);
        }
    }
    screen.set_scrollback(0);
    Display {
        cols: width,
        rows,
        x: caret.1,
        y: ((caret.0 + fill).saturating_sub(top).min(height - 1)) as u16,
        cursor: offset == 0 && !screen.hide_cursor(),
        wrapped: offset > 0 || is_wrapped(screen),
        alternate: false,
        bracketed: screen.bracketed_paste(),
        application: screen.application_cursor(),
        offset,
        total,
        wraps,
        lines,
    }
}

fn is_wrapped(screen: &vt100::Screen) -> bool {
    let y = screen.cursor_position().0;
    let cols = screen.size().1.get();
    !screen.alternate_screen()
        && y > 0
        && (screen.scrollback() != 0
            || screen.row_wrapped(y - 1)
            || screen
                .cell(y - 1, cols - 1)
                .is_some_and(|c| c.is_wide_continuation() || !c.contents().trim().is_empty()))
}

fn frame(screen: &vt100::Screen) -> Display {
    let (rows, cols) = screen.size();
    let (rows, cols) = (rows.get(), cols.get());
    let (y, x) = screen.cursor_position();
    let lines = (0..rows).map(|row| spans(screen, row, 0, cols)).collect();
    let alternate = screen.alternate_screen();
    let at_end = screen.scrollback() == 0;
    let wrapped = is_wrapped(screen);
    Display {
        cols,
        rows,
        x: x.min(cols - 1),
        y: y.min(rows - 1),
        cursor: at_end && !screen.hide_cursor(),
        wrapped,
        alternate,
        bracketed: screen.bracketed_paste(),
        application: screen.application_cursor(),
        offset: screen.scrollback(),
        total: screen.scrollback_len(),
        wraps: (0..rows).map(|row| screen.row_wrapped(row)).collect(),
        lines,
    }
}

struct Terminal {
    parser: vt100::Parser,
    viewport_offset: usize,
}
type Screens = HashMap<jlong, Terminal>;
static SCREENS: LazyLock<Mutex<Screens>> = LazyLock::new(Default::default);

fn update(
    screens: &mut Screens,
    key: jlong,
    logical: (jint, jint),
    viewport: (jint, jint),
    offset: jint,
    reset: bool,
    bytes: &[u8],
) -> Option<Display> {
    if key <= 0 || bytes.len() > MAX_CHUNK {
        return None;
    }
    let rows = size(logical.0, 3, 125);
    let cols = size(logical.1, 10, 240);
    let height = size(viewport.0, 3, 125).get();
    let visible = size(viewport.1, 10, 240).get().min(cols.get());
    if reset {
        screens.remove(&key);
    }
    if !screens.contains_key(&key) && screens.len() >= 8 {
        return None;
    }
    let term = screens.entry(key).or_insert_with(|| Terminal {
        parser: vt100::Parser::new(rows, cols, HISTORY),
        viewport_offset: 0,
    });
    let parser = &mut term.parser;
    if parser.screen().size() != (rows, cols) {
        parser.set_size(rows, cols);
    }
    let history = parser.screen().scrollback_len();
    if !bytes.is_empty() {
        parser.process(bytes);
    }
    if (visible < cols.get() || height != rows.get()) && !parser.screen().alternate_screen() {
        let prior = term.viewport_offset.max(parser.screen().scrollback());
        let requested = if offset >= 0 {
            offset as usize
        } else if prior == 0 {
            0
        } else {
            prior + parser.screen().scrollback_len().saturating_sub(history)
        };
        let shown = projected(parser.screen_mut(), visible, height, requested);
        term.viewport_offset = shown.offset;
        return Some(shown);
    }
    if offset >= 0 || term.viewport_offset != 0 {
        let scroll = if offset >= 0 {
            offset as usize
        } else {
            term.viewport_offset
        };
        parser.screen_mut().set_scrollback(scroll);
    }
    term.viewport_offset = 0;
    Some(frame(parser.screen()))
}

#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeGrid_draw(
    env: JNIEnv,
    _: JObject,
    id: jlong,
    rows: jint,
    cols: jint,
    visible: jint,
    height: jint,
    offset: jint,
    reset: jboolean,
    bytes: JByteArray,
) -> jstring {
    let value = catch_unwind(AssertUnwindSafe(|| {
        if env.get_array_length(&bytes).ok()? as usize > MAX_CHUNK {
            return None;
        }
        let data = env.convert_byte_array(bytes).ok()?;
        let picture = {
            let mut all = SCREENS.lock().unwrap_or_else(|p| p.into_inner());
            update(
                &mut all,
                id,
                (rows, cols),
                (height, visible),
                offset,
                reset != 0,
                &data,
            )?
        };
        serde_json::to_string(&picture).ok()
    }))
    .ok()
    .flatten();
    if env.exception_check().unwrap_or(false) {
        let _ = env.exception_clear();
    }
    value
        .and_then(|s| env.new_string(s).ok())
        .map(|s| s.into_raw())
        .unwrap_or_default()
}

#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeGrid_release(_: JNIEnv, _: JObject, id: jlong) {
    let _ = catch_unwind(|| {
        SCREENS
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&id);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    fn draw(s: &mut Screens, data: &[u8]) -> Display {
        update(s, 1, (4, 20), (4, 20), -1, false, data).unwrap()
    }
    #[test]
    fn preserves_utf8_across_pages_wide_cells_and_sgr() {
        let mut s = Screens::new();
        let data = "\x1b[1;38;2;77;200;254m甲乙\x1b[0m echo".as_bytes();
        let n = data.len() - 6;
        draw(&mut s, &data[..n]);
        let f = draw(&mut s, &data[n..]);
        assert_eq!(f.lines[0][0].5, "甲乙");
        assert_eq!(f.lines[0][0].1, 4);
        assert_eq!(f.lines[0][0].2, 0x14dc8fe);
        assert_eq!(f.lines[0][0].4, 1);
        assert_eq!(f.lines[0][1].5, " echo");
        assert_eq!(f.x, 9);
    }
    #[test]
    fn sgr_cursor_and_alternate_do_not_overwrite_main_prompt() {
        let mut s = Screens::new();
        draw(&mut s, b"main");
        let f = draw(
            &mut s,
            b"\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[?1h\x1b[2;1Hstatus",
        );
        assert!(f.alternate && !f.cursor && f.bracketed && f.application);
        assert_eq!(f.lines[1][0].5, "status");
        let f = draw(&mut s, b"\x1b[?1049l\x1b[?25h");
        assert_eq!(f.lines[0][0].5, "main");
        assert!(!f.alternate && f.cursor);
    }
    #[test]
    fn resize_scroll_reset_and_distinct_tabs() {
        let mut s = Screens::new();
        let f = draw(&mut s, b"one\r\ntwo\r\nthree\r\nfour\r\nfive");
        assert!(f.total > 0);
        let f = update(&mut s, 1, (4, 20), (4, 20), 1, false, b"").unwrap();
        assert!(!f.cursor);
        assert_eq!(f.lines[0][0].5, "one");
        let other = update(&mut s, 2, (4, 20), (4, 20), -1, false, b"separate").unwrap();
        assert_eq!(other.lines[0][0].5, "separate");
        let f = update(&mut s, 1, (4, 15), (4, 15), 0, true, b"").unwrap();
        assert!(f.lines.iter().all(Vec::is_empty));
        assert_eq!(f.total, 0);
        let f = update(&mut s, 2, (-1, i32::MAX), (-1, i32::MAX), -1, false, b"").unwrap();
        assert_eq!((f.rows, f.cols), (3, 240));
    }
    #[test]
    fn ansi_osc_is_never_input_or_a_clipboard_action() {
        let mut s = Screens::new();
        let f = draw(&mut s, b"ok\x1b]52;c;YWJj\x07\x1b]0;name\x07\x1b[6n");
        assert_eq!(f.lines[0][0].5, "ok");
        assert_eq!(f.x, 2);
    }

    fn flat(f: &Display, row: usize) -> String {
        f.lines[row].iter().map(|s| s.5.as_str()).collect()
    }

    #[test]
    fn viewport_preserves_psreadline_coordinates_across_zoom_and_new_input() {
        let mut s = Screens::new();
        let a = update(
            &mut s,
            1,
            (6, 20),
            (6, 20),
            -1,
            false,
            b"PS C:\\Projects\\long\\path> ",
        )
        .unwrap();
        assert!(a.wrapped);
        let b = update(&mut s, 1, (6, 20), (6, 10), -1, false, b"").unwrap();
        assert!(b.wrapped);
        assert_eq!((b.x, b.y, b.cols), (a.x, 2, 10));
        assert_eq!(
            flat(&b, 0) + &flat(&b, 1) + &flat(&b, 2),
            "PS C:\\Projects\\long\\path> "
        );
        let c = update(&mut s, 1, (6, 20), (6, 10), -1, false, b"Get-Date").unwrap();
        assert_eq!(flat(&c, 2) + &flat(&c, 3), "path> Get-Date");
        let d = update(&mut s, 1, (6, 20), (6, 20), -1, false, b"").unwrap();
        assert_eq!(flat(&d, 1), "path> Get-Date");
        assert_eq!(d.x, a.x + 8);
    }

    #[test]
    fn projected_wide_cells_keep_their_style_and_copy_boundary() {
        let mut s = Screens::new();
        let input = "123456789\x1b[31m中e\u{301}文\x1b[0m";
        let f = update(&mut s, 1, (5, 20), (5, 10), -1, false, input.as_bytes()).unwrap();
        assert_eq!(flat(&f, 0), "123456789");
        assert!(f.wraps[0] && !f.wraps[1]);
        assert_eq!(flat(&f, 1), "中e\u{301}文");
        let span = &f.lines[1][0];
        assert_eq!((span.0, span.1, span.2), (0, 5, 1));
        assert_eq!((f.y, f.x), (1, 5));
        assert_eq!(f.total, 0);
    }

    #[test]
    fn projected_scrollback_reaches_the_first_line_and_returns_to_live_output() {
        let mut s = Screens::new();
        let data = b"a123456789b\r\nc123456789d\r\ne123456789f\r\ng123456789h\r\ni123456789j";
        let f = update(&mut s, 1, (3, 20), (3, 10), 0, false, data).unwrap();
        assert!(f.cursor);
        assert_eq!(flat(&f, 2), "j");
        let mut actual = Vec::new();
        for i in 0..=7 {
            let p = update(&mut s, 1, (3, 20), (3, 10), i, false, b"").unwrap();
            assert_eq!(p.offset, i as usize);
            assert_eq!(p.cursor, i == 0);
            actual.push(flat(&p, 0));
        }
        assert_eq!(
            actual,
            [
                "h",
                "g123456789",
                "f",
                "e123456789",
                "d",
                "c123456789",
                "b",
                "a123456789"
            ]
        );
        let top = update(&mut s, 1, (3, 20), (3, 10), i32::MAX, false, b"").unwrap();
        assert_eq!((top.offset, top.total), (7, 7));
        let live = update(&mut s, 1, (3, 20), (3, 10), 0, false, b"-ok").unwrap();
        assert_eq!(flat(&live, 2), "j-ok");
        assert!(live.cursor);
    }

    #[test]
    fn alternate_application_keeps_logical_grid_and_resets_after_exit() {
        let mut s = Screens::new();
        update(&mut s, 1, (3, 20), (3, 10), 0, false, b"one-567890123").unwrap();
        let alt = update(
            &mut s,
            1,
            (3, 20),
            (3, 10),
            0,
            false,
            b"\x1b[?1049h\x1b[1;14Hdemo",
        )
        .unwrap();
        assert!(alt.alternate);
        assert_eq!(alt.cols, 20);
        assert_eq!(alt.lines[0][0].0, 13);
        let normal = update(&mut s, 1, (3, 20), (3, 10), 0, false, b"\x1b[?1049l").unwrap();
        assert_eq!(flat(&normal, 1), "123");
        let reset = update(&mut s, 1, (3, 20), (3, 10), -1, true, b"").unwrap();
        assert_eq!((reset.total, reset.offset), (0, 0));
    }

    #[test]
    fn ime_insets_do_not_resize_the_pty_or_lose_any_history() {
        let mut s = Screens::new();
        let lines = (1..=60)
            .map(|n| n.to_string())
            .collect::<Vec<_>>()
            .join("\r\n");
        let small = update(&mut s, 1, (37, 68), (19, 68), -1, false, lines.as_bytes()).unwrap();
        assert_eq!(flat(&small, 18), "60");
        assert_eq!(flat(&small, 0), "42");
        let old = update(&mut s, 1, (37, 68), (19, 68), 13, false, b"").unwrap();
        assert_eq!(flat(&old, 0), "29");
        let after = update(&mut s, 1, (37, 68), (33, 68), -1, false, b"").unwrap();
        assert_eq!(flat(&after, 0), "15");
        for i in 0..33 {
            assert_eq!(flat(&after, i), (15 + i).to_string());
        }
        for h in [12, 37, 28, 45, 9, 19, 60, 80, 33] {
            let f = update(&mut s, 1, (37, 68), (h, 68), 0, false, b"").unwrap();
            assert_eq!(f.rows, h as u16);
            let n = (h as usize).min(60);
            for i in 0..n {
                assert_eq!(flat(&f, i), (61 - n + i).to_string());
            }
            assert_eq!(f.y, n as u16 - 1);
            assert_eq!(s.get(&1).unwrap().parser.screen().size().0.get(), 37);
        }
        let head = update(&mut s, 1, (37, 68), (6, 10), i32::MAX, false, b"").unwrap();
        assert_eq!(flat(&head, 0), "1");
        assert_eq!(head.total, 54);
    }

    #[test]
    fn conpty_last_cell_and_implicit_wrap_are_detected() {
        let mut s = Screens::new();
        assert!(draw(&mut s, b"12345678901234567890\r\n").wrapped);
        assert!(!draw(&mut s, b"short\r\n").wrapped);
        assert!(draw(&mut s, b"123456789012345678901").wrapped);
    }
}
