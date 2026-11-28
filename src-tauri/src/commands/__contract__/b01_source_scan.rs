// Shared by the B01 contract modules (`include!`d by each of them): reads a
// batch file from disk and cuts it into what the IPC checks need (command
// signatures, function bodies, the handler list). Kept free of any name from
// the code under test. See docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md.

#[allow(dead_code)]
fn b01_read(rel: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(rel);
    std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()))
        .replace("\r\n", "\n")
}

/// The file without anything gated by a column-zero `#[cfg(test)]` (test
/// modules and test helpers). An item ends at its own line when it is a
/// `...;` declaration, otherwise at the first `}` in column zero.
#[allow(dead_code)]
fn b01_production(source: &str) -> String {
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

/// Index of the line that declares `fn <name>` at column zero (any of
/// `fn`, `pub fn`, `async fn`, `pub(crate) fn`, ...).
#[allow(dead_code)]
fn b01_fn_line(lines: &[&str], name: &str) -> Option<usize> {
    lines.iter().position(|l| {
        if l.starts_with(' ') || l.starts_with('\t') {
            return false;
        }
        let Some(at) = l.find("fn ") else { return false };
        let head = &l[..at];
        if !head.split_whitespace().all(|w| matches!(w, "pub" | "pub(crate)" | "async")) {
            return false;
        }
        let rest = &l[at + 3..];
        rest.starts_with(name) && matches!(rest[name.len()..].chars().next(), Some('(') | Some('<'))
    })
}

/// Text of `fn <name>` from its declaration line to the closing `}` in column zero.
#[allow(dead_code)]
fn b01_fn_text(source: &str, name: &str) -> String {
    let lines: Vec<&str> = source.lines().collect();
    let start = b01_fn_line(&lines, name).unwrap_or_else(|| panic!("fn {name} not found"));
    let mut out = String::new();
    for line in &lines[start..] {
        out.push_str(line);
        out.push('\n');
        if *line == "}" {
            break;
        }
    }
    out
}

/// `true` when `fn <name>` carries `#[tauri::command]` (or `#[tauri::command(...)]`)
/// among the attributes right above it.
#[allow(dead_code)]
fn b01_is_command(source: &str, name: &str) -> bool {
    let lines: Vec<&str> = source.lines().collect();
    let Some(start) = b01_fn_line(&lines, name) else { return false };
    let mut i = start;
    while i > 0 {
        i -= 1;
        let l = lines[i].trim();
        if l.starts_with("#[tauri::command") {
            return true;
        }
        if !(l.starts_with("#[") || l.starts_with("///") || l.starts_with("//")) {
            return false;
        }
    }
    false
}

/// `(is_async, [(arg, type)])` of `fn <name>`, without whitespace inside types.
#[allow(dead_code)]
fn b01_signature(source: &str, name: &str) -> (bool, Vec<(String, String)>) {
    let text = b01_fn_text(source, name);
    let decl_end = text.find('{').unwrap_or(text.len());
    let decl = &text[..decl_end];
    let is_async = decl[..decl.find("fn ").unwrap()].contains("async");
    let open = decl.find('(').expect("params");
    let mut depth = 0i32;
    let mut close = open;
    for (i, c) in decl[open..].char_indices() {
        match c {
            '(' | '<' | '[' => depth += 1,
            ')' | '>' | ']' => {
                depth -= 1;
                if depth == 0 && c == ')' {
                    close = open + i;
                    break;
                }
            }
            _ => {}
        }
    }
    let inner = &decl[open + 1..close];
    let mut args = Vec::new();
    let mut depth = 0i32;
    let mut current = String::new();
    for c in inner.chars().chain(std::iter::once(',')) {
        match c {
            '(' | '<' | '[' => depth += 1,
            ')' | '>' | ']' => depth -= 1,
            _ => {}
        }
        if c == ',' && depth == 0 {
            let part: String = current.split_whitespace().collect::<Vec<_>>().join(" ");
            if let Some((n, t)) = part.split_once(':') {
                let n = n.trim().trim_start_matches("mut ").to_string();
                let t: String = t.chars().filter(|c| !c.is_whitespace()).collect();
                args.push((n, t));
            }
            current.clear();
        } else {
            current.push(c);
        }
    }
    (is_async, args)
}

/// The IPC arguments of a command: everything except the injected
/// `State`/`AppHandle`/`Window` parameters.
#[allow(dead_code)]
fn b01_ipc_args(source: &str, name: &str) -> Vec<(String, String)> {
    b01_signature(source, name)
        .1
        .into_iter()
        .filter(|(_, t)| !(t.starts_with("tauri::State") || t.starts_with("State<") || t.contains("AppHandle") || t.contains("Window")))
        .collect()
}

/// The text of `lib.rs`'s `generate_handler![...]` list.
#[allow(dead_code)]
fn b01_handler_list() -> String {
    let lib = b01_read("lib.rs");
    let start = lib.find("generate_handler![").expect("generate_handler");
    let end = start + lib[start..].find("])").expect("end of the handler list");
    lib[start..end].to_string()
}

#[allow(dead_code)]
fn b01_registered(name: &str) -> bool {
    b01_handler_list().lines().any(|l| {
        let l = l.trim().trim_end_matches(',');
        l == name || l.ends_with(&format!("::{name}"))
    })
}
