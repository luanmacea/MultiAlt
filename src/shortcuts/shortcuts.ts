/*
 * Atalhos de teclado do app (06/12/2026, lote de referência).
 * Doc: docs/features/shortcuts.md.
 *
 * Só dentro da janela do MultiAlt (um listener de `keydown` na própria
 * janela, `useAppShortcuts`): nenhum atalho global, nenhum gancho no sistema.
 * Cada atalho pode ser trocado ou desligado em Settings › Shortcuts, que grava
 * em `[Shortcuts] <id>=<combinação>` no RAMSettings.ini (sem a chave = o
 * padrão; vazio = desligado).
 *
 * Formato canônico: `Ctrl+Shift+Alt+Tecla`, modificadores nessa ordem. A tecla
 * vem do `code` do evento (a posição física), igual em qualquer layout.
 */

export type ShortcutId =
  | "page.accounts"
  | "page.session"
  | "page.windows"
  | "page.afk"
  | "page.console"
  | "page.settings"
  | "action.chooseGame"
  | "action.arrangeWindows"
  | "action.openAfk"
  | "action.showShortcuts";

export const SHORTCUTS_SECTION = "Shortcuts";

export const SHORTCUT_IDS: readonly ShortcutId[] = [
  "page.accounts",
  "page.session",
  "page.windows",
  "page.afk",
  "page.console",
  "page.settings",
  "action.chooseGame",
  "action.arrangeWindows",
  "action.openAfk",
  "action.showShortcuts",
];

export const DEFAULT_SHORTCUTS: Record<ShortcutId, string> = {
  "page.accounts": "Ctrl+1",
  "page.session": "Ctrl+2",
  "page.windows": "Ctrl+3",
  "page.afk": "Ctrl+4",
  "page.console": "Ctrl+5",
  "page.settings": "Ctrl+,",
  "action.chooseGame": "Ctrl+G",
  "action.arrangeWindows": "Ctrl+Shift+W",
  "action.openAfk": "Ctrl+Shift+A",
  "action.showShortcuts": "Ctrl+/",
};

/** O nome de cada atalho na tela (em inglês; quem mostra traduz). */
export const SHORTCUT_LABELS: Record<ShortcutId, string> = {
  "page.accounts": "Go to Accounts",
  "page.session": "Go to Session",
  "page.windows": "Go to Window management",
  "page.afk": "Go to AFK Mode",
  "page.console": "Go to Console",
  "page.settings": "Go to Settings",
  "action.chooseGame": "Choose Game with the selected accounts",
  "action.arrangeWindows": "Arrange the windows in a grid now",
  "action.openAfk": "Open AFK Mode (doesn't start it)",
  "action.showShortcuts": "Show the shortcuts",
};

export interface ReadOnlyShortcut {
  combo: string;
  label: string;
  /** Atalho de uma função PRO (o selo aparece ao lado). */
  pro?: boolean;
}

/** Os atalhos que já existiam: listados, mas não dá para trocar. */
export const READ_ONLY_SHORTCUTS: readonly ReadOnlyShortcut[] = [
  { combo: "Ctrl+F", label: "Search the accounts" },
  { combo: "Ctrl+K", label: "Search the accounts" },
  { combo: "Ctrl+A", label: "Select every account in the list" },
  { combo: "Alt+Left", label: "Back" },
  { combo: "Alt+Right", label: "Forward" },
  { combo: "Esc", label: "Close the dialog or menu" },
  { combo: "Ctrl+Shift+O", label: "Show or hide the overlay (works outside the app too)", pro: true },
];

/** Combinações que o Windows, o WebView ou o próprio app já usam. */
const RESERVED = new Set<string>([
  ...READ_ONLY_SHORTCUTS.map((s) => s.combo),
  "Ctrl+W",
  "Ctrl+R",
  "Ctrl+Q",
  "F5",
  "Alt+F4",
  "Ctrl+Shift+I",
]);

const NAMED_KEYS: Record<string, string> = {
  escape: "Esc",
  esc: "Esc",
  arrowleft: "Left",
  left: "Left",
  arrowright: "Right",
  right: "Right",
  arrowup: "Up",
  up: "Up",
  arrowdown: "Down",
  down: "Down",
  enter: "Enter",
  space: "Space",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
};

const PUNCTUATION = new Set([",", ".", "/", ";", "-", "=", "[", "]", "'", "`", "\\"]);

const CODE_PUNCTUATION: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Quote: "'",
  Backquote: "`",
  Backslash: "\\",
};

function normalizeKey(raw: string): string | null {
  if (raw.length === 1) {
    if (/^[a-z0-9]$/i.test(raw)) return raw.toUpperCase();
    return PUNCTUATION.has(raw) ? raw : null;
  }
  const lower = raw.toLowerCase();
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower.toUpperCase();
  return NAMED_KEYS[lower] ?? null;
}

function isFunctionKey(key: string): boolean {
  return /^F\d{1,2}$/.test(key);
}

function build(ctrl: boolean, shift: boolean, alt: boolean, key: string): string | null {
  // Tecla sozinha (ou só com Shift) dispararia enquanto a pessoa digita em
  // qualquer lugar: só as teclas F podem ir sem Ctrl/Alt.
  if (!ctrl && !alt && !isFunctionKey(key) && key !== "Esc") return null;
  return [ctrl ? "Ctrl" : "", shift ? "Shift" : "", alt ? "Alt" : "", key].filter(Boolean).join("+");
}

/** A combinação na forma canônica, ou `null` se não serve. */
export function parseCombo(text: string): string | null {
  const raw = text.trim();
  if (!raw) return null;
  // "Ctrl++" não existe; "+" sozinho no fim seria a tecla, que não aceitamos.
  const parts = raw.split("+").map((p) => p.trim());
  if (parts.some((p) => p === "")) return null;
  const key = normalizeKey(parts[parts.length - 1]);
  if (!key) return null;
  let ctrl = false;
  let shift = false;
  let alt = false;
  for (const mod of parts.slice(0, -1)) {
    const m = mod.toLowerCase();
    if ((m === "ctrl" || m === "control" || m === "cmd") && !ctrl) ctrl = true;
    else if (m === "shift" && !shift) shift = true;
    else if ((m === "alt" || m === "option") && !alt) alt = true;
    else return null;
  }
  return build(ctrl, shift, alt, key);
}

export interface ComboEventLike {
  code: string;
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

function keyFromCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (CODE_PUNCTUATION[code]) return CODE_PUNCTUATION[code];
  if (code === "Escape") return "Esc";
  if (code.startsWith("Arrow")) return code.slice(5);
  if (code === "NumpadEnter") return "Enter";
  return normalizeKey(code);
}

/** A combinação de um evento de teclado (Cmd conta como Ctrl), ou `null`. */
export function comboFromEvent(e: ComboEventLike): string | null {
  const key = keyFromCode(e.code) ?? normalizeKey(e.key);
  if (!key) return null;
  return build(e.ctrlKey || e.metaKey, e.shiftKey, e.altKey, key);
}

/** Os atalhos em uso: os do INI por cima dos padrões. `""` = desligado. */
export function resolveShortcuts(ini: Record<string, string> | undefined): Record<ShortcutId, string> {
  const out = { ...DEFAULT_SHORTCUTS };
  for (const id of SHORTCUT_IDS) {
    const saved = ini?.[id];
    if (saved === undefined) continue;
    if (saved.trim() === "") {
      out[id] = "";
      continue;
    }
    const combo = parseCombo(saved);
    // Valor quebrado no INI: fica o padrão, nunca um atalho estranho.
    if (combo && !RESERVED.has(combo)) out[id] = combo;
  }
  return out;
}

export function isReservedCombo(combo: string): boolean {
  return RESERVED.has(combo);
}

/** Quem já usa `combo` (fora o próprio `id`), `"reserved"` ou `null`. */
export function findConflict(map: Record<ShortcutId, string>, id: ShortcutId, combo: string): ShortcutId | "reserved" | null {
  if (RESERVED.has(combo)) return "reserved";
  for (const other of SHORTCUT_IDS) {
    if (other !== id && map[other] === combo) return other;
  }
  return null;
}

/** O atalho de cada combinação, para despachar um evento. */
export function shortcutForCombo(map: Record<ShortcutId, string>, combo: string): ShortcutId | null {
  for (const id of SHORTCUT_IDS) {
    if (map[id] && map[id] === combo) return id;
  }
  return null;
}
