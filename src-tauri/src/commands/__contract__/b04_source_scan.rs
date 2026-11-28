// Shared by the B04 contract modules (`include!`d by each of them): reads a
// batch file from disk and cuts it into what the scans need. Kept free of any
// name from the code under test.

#[allow(dead_code)]
fn b04_read(rel: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(rel);
    std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()))
        .replace("\r\n", "\n")
}

/// The file without its `#[cfg(test)] mod name { ... }` blocks (they quote
/// the very strings the scans look for). A block ends at the first `}` in
/// column zero after it.
#[allow(dead_code)]
fn b04_production(source: &str) -> String {
    let mut out = String::with_capacity(source.len());
    let mut rest = source;
    loop {
        let Some(at) = rest.find("#[cfg(test)]\nmod ") else {
            out.push_str(rest);
            break;
        };
        let after = &rest[at..];
        let header_end = after.find('\n').map(|i| i + 1).unwrap_or(after.len());
        let decl = &after[header_end..];
        let line_end = decl.find('\n').unwrap_or(decl.len());
        if decl[..line_end].trim_end().ends_with(';') {
            // `mod x;` declared from a file: keep scanning after it.
            out.push_str(&rest[..at + header_end + line_end]);
            rest = &rest[at + header_end + line_end..];
            continue;
        }
        out.push_str(&rest[..at]);
        match after.find("\n}\n") {
            Some(end) => rest = &after[end + 3..],
            None => break,
        }
    }
    out
}

/// Body of the first `fn <name>(` (signature included), up to the `}` in
/// column zero that closes it.
#[allow(dead_code)]
fn b04_fn_body<'a>(source: &'a str, name: &str) -> &'a str {
    let start = source
        .find(&format!("fn {name}("))
        .unwrap_or_else(|| panic!("fn {name} is missing"));
    let rest = &source[start..];
    let end = rest.find("\n}\n").map(|i| i + 2).unwrap_or(rest.len());
    &rest[..end]
}

/// Parameters of `fn <name>(...)` (first occurrence) as `(name, type)` with
/// whitespace removed and a leading `_` dropped from the name, plus the
/// return type text. Asserts the function is a `#[tauri::command]`.
#[allow(dead_code)]
fn b04_command(source: &str, name: &str) -> (Vec<(String, String)>, String) {
    let start = source
        .find(&format!("fn {name}("))
        .unwrap_or_else(|| panic!("fn {name} is missing"));
    let head = &source[..start];
    let window = &head[head.len().saturating_sub(300)..];
    assert!(window.contains("#[tauri::command]"), "{name} must stay a #[tauri::command]");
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
    (params, ret)
}

/// The arguments the screen sends by name (injected `AppHandle`/`State` out).
#[allow(dead_code)]
fn b04_ipc(params: &[(String, String)]) -> Vec<(String, String)> {
    params
        .iter()
        .filter(|(_, t)| !t.contains("AppHandle") && !t.contains("State<"))
        .cloned()
        .collect()
}

/// String literals of a Rust source, comments skipped.
#[allow(dead_code)]
fn b04_literals(source: &str) -> Vec<String> {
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

/// `needle` as a whole word (letters, digits and `_` glue words together).
#[allow(dead_code)]
fn b04_whole_word(text: &str, needle: &str) -> bool {
    let glued = |c: char| c.is_alphanumeric() || c == '_';
    let mut from = 0usize;
    while let Some(pos) = text[from..].find(needle) {
        let at = from + pos;
        let end = at + needle.len();
        let free_before = text[..at].chars().next_back().map_or(true, |c| !glued(c));
        let free_after = text[end..].chars().next().map_or(true, |c| !glued(c));
        if free_before && free_after {
            return true;
        }
        from = end;
    }
    false
}

/// Calls that close Roblox clients, touch the Roblox channel in the registry,
/// or hand the launch to the raw protocol handler. None of the B04 files may
/// use them: versions, client settings, window helpers and optimization never
/// close a client, never write the channel and never open the Roblox
/// installer (CLAUDE.md, launch rules).
#[allow(dead_code)]
const B04_FORBIDDEN: &[&str] = &[
    "kill_all_roblox",
    "kill_roblox_except",
    "kill_process(",
    "close_roblox_singleton_handles",
    "TerminateProcess",
    "taskkill",
    "killAllRobloxProcesses",
    "KILL_ON_JOB_CLOSE",
    "WM_CLOSE",
    "RegSetValue",
    "RegCreateKey",
    "RegDeleteKey",
    "RegDeleteTree",
    "RegDeleteValue",
    "set_player_channel",
    "roblox-player:",
    "RobloxPlayerLauncher",
    "RobloxPlayerInstaller",
];

/// The source without whole-line comments (`//`, `///`, `//!`): the scans
/// look at code and string literals, not at the prose that explains them.
#[allow(dead_code)]
fn b04_code_only(source: &str) -> String {
    source
        .lines()
        .filter(|l| !l.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Fails with the offending word when `code` uses anything in `B04_FORBIDDEN`.
#[allow(dead_code)]
fn b04_assert_no_forbidden(file: &str, code: &str) {
    for word in B04_FORBIDDEN {
        assert!(!code.contains(word), "{file} must not use {word}");
    }
}
