// Shared by the B02 contract modules (`include!`d by each of them): reads the
// batch files from disk and cuts them into what the scans need. Kept free of
// any name from the code under test.

/// A file under `src-tauri/src`, with `\r\n` turned into `\n`.
#[allow(dead_code)]
fn b02_read(rel: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(rel);
    std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()))
        .replace("\r\n", "\n")
}

/// The file without its test modules: a `#[cfg(...test...)]` line followed by
/// `mod name {` is dropped up to the `}` at the same indentation that closes
/// it (nested test modules too). `mod name;` declarations are kept.
#[allow(dead_code)]
fn b02_production(source: &str) -> String {
    let lines: Vec<&str> = source.lines().collect();
    let mut out = String::with_capacity(source.len());
    let mut i = 0usize;
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim_start();
        if trimmed.starts_with("#[cfg(") && trimmed.contains("test") {
            let indent = &line[..line.len() - trimmed.len()];
            // Skip further attributes, then look at the item.
            let mut j = i + 1;
            while j < lines.len() && lines[j].trim_start().starts_with("#[") {
                j += 1;
            }
            if j < lines.len() {
                let item = lines[j].trim_start();
                if item.starts_with("mod ") && item.trim_end().ends_with('{') {
                    let closing = format!("{indent}}}");
                    let mut k = j + 1;
                    while k < lines.len() && lines[k].trim_end() != closing {
                        k += 1;
                    }
                    i = k + 1;
                    continue;
                }
            }
        }
        out.push_str(line);
        out.push('\n');
        i += 1;
    }
    out
}

/// Every `.rs` file under `src-tauri/src` (path relative to `src`, with `/`),
/// contract folders and the macOS backend left out.
#[allow(dead_code)]
fn b02_all_sources() -> Vec<(String, String)> {
    fn walk(dir: &std::path::Path, root: &std::path::Path, out: &mut Vec<(String, String)>) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            let rel = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
            if path.is_dir() {
                if rel.ends_with("__contract__") || rel == "platform/macos" {
                    continue;
                }
                walk(&path, root, out);
            } else if rel.ends_with(".rs") && !rel.contains("contract_tests") {
                let text = std::fs::read_to_string(&path).unwrap_or_default().replace("\r\n", "\n");
                out.push((rel, text));
            }
        }
    }
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut out = Vec::new();
    walk(&root, &root, &mut out);
    out.sort();
    out
}

/// From `signature` up to the line made of the signature's own indentation and
/// `}` that closes it (works for free functions and methods).
#[allow(dead_code)]
fn b02_body<'a>(source: &'a str, signature: &str) -> &'a str {
    let start = source
        .find(signature)
        .unwrap_or_else(|| panic!("`{signature}` is missing"));
    let line_start = source[..start].rfind('\n').map(|i| i + 1).unwrap_or(0);
    let indent: String = source[line_start..start].chars().take_while(|c| *c == ' ').collect();
    let closing = format!("\n{indent}}}\n");
    let rest = &source[start..];
    let end = rest.find(&closing).map(|i| i + closing.len() - 1).unwrap_or(rest.len());
    &rest[..end]
}

/// The name of the function whose body contains byte `at` (the last
/// `fn <name>(` before it).
#[allow(dead_code)]
fn b02_enclosing_fn(source: &str, at: usize) -> String {
    let head = &source[..at];
    let mut from = head.len();
    loop {
        let Some(pos) = head[..from].rfind("fn ") else { return String::new() };
        let glued = head[..pos].chars().next_back().is_some_and(|c| c.is_alphanumeric() || c == '_');
        // `pos` points at "fn "; the name follows it.
        if !glued {
            let name: String = head[pos + 3..].chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
            if !name.is_empty() && head[pos + 3 + name.len()..].starts_with(['(', '<']) {
                return name;
            }
        }
        from = pos;
    }
}

/// Text without any whitespace (to compare call shapes across line breaks).
#[allow(dead_code)]
fn b02_squash(text: &str) -> String {
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

/// Text without `//` comments (string contents are not special-cased; the
/// scans only look for code shapes).
#[allow(dead_code)]
fn b02_no_comments(text: &str) -> String {
    text.lines()
        .map(|l| match l.find("//") {
            Some(i) if !l[..i].contains('"') => &l[..i],
            _ => l,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Position of `needle` in `body` (panics with the context when missing).
#[allow(dead_code)]
fn b02_pos(body: &str, needle: &str, context: &str) -> usize {
    body.find(needle)
        .unwrap_or_else(|| panic!("`{needle}` is missing in {context}"))
}

/// Parameters of the `#[tauri::command] fn <name>(...)` (first occurrence) as
/// `(name, type)` with whitespace removed and a leading `_` dropped, plus the
/// return type text and whether it is `async`.
#[allow(dead_code)]
fn b02_command(source: &str, name: &str) -> (Vec<(String, String)>, String, bool) {
    let needle = format!("fn {name}(");
    let start = source
        .find(&needle)
        .unwrap_or_else(|| panic!("fn {name} is missing"));
    let head = &source[..start];
    let mut from = head.len().saturating_sub(400);
    while !head.is_char_boundary(from) {
        from += 1;
    }
    let window = &head[from..];
    assert!(window.contains("#[tauri::command]"), "{name} must stay a #[tauri::command]");
    let is_async = head.trim_end().ends_with("async");
    let open = start + needle.len();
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
        .filter(|(_, t)| !t.contains("AppHandle") && !t.contains("State<"))
        .collect();
    (params, ret, is_async)
}

/// Byte positions of the calls `name(` in `production`: not the definition
/// (`fn name(`) and not a longer name that ends with it (`cmd_name(`).
#[allow(dead_code)]
fn b02_calls(production: &str, name: &str) -> Vec<usize> {
    let needle = format!("{name}(");
    production
        .match_indices(&needle)
        .map(|(at, _)| at)
        .filter(|&at| {
            let before = &production[..at];
            !before.ends_with("fn ") && !before.chars().next_back().is_some_and(|c| c.is_alphanumeric() || c == '_')
        })
        .collect()
}
