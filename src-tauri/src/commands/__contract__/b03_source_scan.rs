// Shared by the B03 contract modules (`include!`d by each of them): reads a
// batch file from disk and cuts it into what the scans need. Kept free of any
// name from the code under test. See docs/gpl-rewrite/specs/B03-isolation.md.

#[allow(dead_code)]
fn b03_read(rel: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(rel);
    std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()))
        .replace("\r\n", "\n")
}

/// The file without anything gated by a column-zero `#[cfg(test)]`: test
/// modules, test-only helpers and test-only `use` lines (they quote the very
/// strings the scans look for). An item ends at its own line when it is a
/// `...;` declaration, otherwise at the first `}` in column zero.
#[allow(dead_code)]
fn b03_production(source: &str) -> String {
    let lines: Vec<&str> = source.lines().collect();
    let mut out = String::with_capacity(source.len());
    let mut i = 0usize;
    while i < lines.len() {
        if lines[i] != "#[cfg(test)]" {
            out.push_str(lines[i]);
            out.push('\n');
            i += 1;
            continue;
        }
        i += 1;
        while i < lines.len() && lines[i].starts_with("#[") {
            i += 1;
        }
        if i < lines.len() && lines[i].trim_end().ends_with(';') {
            i += 1;
            continue;
        }
        while i < lines.len() && lines[i] != "}" {
            i += 1;
        }
        i += 1;
    }
    out
}

/// Body of the first `fn <name>(` (signature included), up to the `}` in
/// column zero that closes it.
#[allow(dead_code)]
fn b03_fn_body<'a>(source: &'a str, name: &str) -> &'a str {
    let start = source
        .find(&format!("fn {name}("))
        .unwrap_or_else(|| panic!("fn {name} is missing"));
    let rest = &source[start..];
    let end = rest.find("\n}\n").map(|i| i + 2).unwrap_or(rest.len());
    &rest[..end]
}

/// Whitespace removed: lets a scan ignore how a call is wrapped.
#[allow(dead_code)]
fn b03_squash(text: &str) -> String {
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

/// Parameters of `fn <name>(...)` (first occurrence) as `(name, type)` with
/// whitespace removed and a leading `_` dropped from the name, plus the
/// return type text and whether it is `async`. Asserts the function is a
/// `#[tauri::command]`.
#[allow(dead_code)]
fn b03_command(source: &str, name: &str) -> (Vec<(String, String)>, String, bool) {
    let start = source
        .find(&format!("fn {name}("))
        .unwrap_or_else(|| panic!("fn {name} is missing"));
    let head = &source[..start];
    let window = &head[head.len().saturating_sub(200)..];
    assert!(window.contains("#[tauri::command]"), "{name} must stay a #[tauri::command]");
    let is_async = window.trim_end().ends_with("async");
    let open = start + name.len() + 4;
    let mut depth = 1i32;
    let mut close = open;
    for (i, ch) in source[open..].char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => depth -= 1,
            _ => {}
        }
        if depth == 0 {
            close = open + i;
            break;
        }
    }
    let inner: String = source[open..close]
        .lines()
        .filter(|l| !l.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");
    let body_open = source[close..].find('{').map(|i| close + i).unwrap();
    let ret: String = source[close + 1..body_open].chars().filter(|c| !c.is_whitespace()).collect();
    let mut parts = Vec::new();
    let (mut level, mut cur) = (0i32, String::new());
    for ch in inner.chars() {
        match ch {
            '<' | '(' => level += 1,
            '>' | ')' => level -= 1,
            _ => {}
        }
        if ch == ',' && level == 0 {
            parts.push(std::mem::take(&mut cur));
        } else {
            cur.push(ch);
        }
    }
    parts.push(cur);
    let params = parts
        .into_iter()
        .map(|p| p.chars().filter(|c| !c.is_whitespace()).collect::<String>())
        .filter(|p| !p.is_empty())
        .map(|p| {
            let (n, t) = p.split_once(':').unwrap();
            (n.trim_start_matches('_').to_string(), t.to_string())
        })
        .collect();
    (params, ret, is_async)
}

/// String literals of a Rust source (escapes resolved), comments skipped.
#[allow(dead_code)]
fn b03_literals(source: &str) -> Vec<String> {
    let cs: Vec<char> = source.chars().collect();
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < cs.len() {
        if cs[i] == '/' && cs.get(i + 1) == Some(&'/') {
            while i < cs.len() && cs[i] != '\n' {
                i += 1;
            }
        } else if cs[i] == '/' && cs.get(i + 1) == Some(&'*') {
            i += 2;
            while i + 1 < cs.len() && !(cs[i] == '*' && cs[i + 1] == '/') {
                i += 1;
            }
            i += 2;
        } else if cs[i] == '\'' && cs.get(i + 2) == Some(&'\'') && cs.get(i + 1) != Some(&'\\') {
            i += 3;
        } else if cs[i] == '"' {
            i += 1;
            let mut s = String::new();
            while i < cs.len() && cs[i] != '"' {
                if cs[i] == '\\' && i + 1 < cs.len() {
                    s.push(cs[i + 1]);
                    i += 2;
                    continue;
                }
                s.push(cs[i]);
                i += 1;
            }
            i += 1;
            out.push(s);
        } else {
            i += 1;
        }
    }
    out
}

/// Calls that close Roblox clients (or any process), write the Roblox channel,
/// write the registry directly, or hand a launch to the raw protocol handler.
/// None of the B03 files may use them in production code: isolation skips
/// instead of closing, and its only registry change outside the elevated
/// script is deleting `HKCU\Software\ROBLOX Corporation` (CLAUDE.md).
#[allow(dead_code)]
const B03_FORBIDDEN: &[&str] = &[
    "TerminateProcess",
    "taskkill",
    "Stop-Process",
    "kill_all_roblox",
    "kill_roblox_except",
    "kill_process(",
    "close_roblox_singleton_handles",
    "KILL_ON_JOB_CLOSE",
    "WM_CLOSE",
    "set_player_channel",
    "RegSetValue",
    "RegCreateKey",
    "RegDeleteValue",
    "RegDeleteKey",
    "RegRenameKey",
    "roblox-player:",
    "RobloxPlayerInstaller",
];
