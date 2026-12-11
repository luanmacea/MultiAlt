/**
 * Captura da tecla do Modo AFK (20/11/2026, pedido do dono: a lista fechada saiu).
 * A pessoa clica no campo, ele fica "esperando", e a primeira tecla que ela
 * apertar — sozinha ou com Ctrl, Shift e Alt segurados — vira a tecla do modo.
 * O comportamento segue o campo de atalho do AutoClicker do dono:
 *
 * - modificador sozinho **espera** a tecla principal; soltá-lo sem ela grava o
 *   modificador sozinho (Shift e Ctrl; Alt sozinho abre o menu da janela e é
 *   recusado). Soltar um modificador com outro ainda segurado continua esperando;
 * - dois ou mais modificadores segurados juntos sem tecla principal (Ctrl+Shift)
 *   são "só modificadores": soltá-los é recusado e a captura continua esperando
 *   — nunca vira o último modificador sozinho;
 * - Esc cancela e mantém a tecla de antes (Esc nunca é tecla do modo: é o menu
 *   do Roblox);
 * - a tecla do Windows é recusada (abriria o menu Iniciar por cima do jogo);
 * - tecla que o backend não sabe mandar é **recusada com o motivo**, e a captura
 *   continua esperando outra — nunca se grava algo que não daria em nada.
 *
 * A captura é só do DOM, dentro da janela do app: nada de gancho global de
 * teclado (o exe é varrido por antivírus, e o backend só **envia** tecla).
 *
 * As regras de `checkAfkKey` são as mesmas de `afk_key_check` no Rust; os dois
 * lados rodam os casos de `afkKeyCases.json` nos testes.
 */

/** Por que a tecla não pode ser a do modo. `windowsKey` só existe na captura. */
export type AfkKeyRefusal = "empty" | "unsupported" | "closesClient" | "reserved" | "modifiersOnly" | "windowsKey";

export type AfkKeyCheck = { ok: true; key: string } | { ok: false; reason: AfkKeyRefusal };

/**
 * Atalhos ao lado do campo: o F13 (item 12 da referência — tecla que o Windows
 * conhece, mas que teclado comum não tem e o jogo ignora) e os pares de setas
 * que se anulam (ideia 24).
 */
export const AFK_KEY_PRESETS = ["F13", "Right+Left", "Up+Down"] as const;

/** Na ordem em que o nome canônico os escreve (e o backend os pressiona). */
const MODIFIERS = ["Ctrl", "Shift", "Alt"] as const;
type Modifier = (typeof MODIFIERS)[number];

function same(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function modifierOf(name: string): Modifier | null {
  const asked = same(name, "Control") ? "Ctrl" : name;
  return MODIFIERS.find((m) => same(m, asked)) ?? null;
}

/**
 * Confere uma tecla gravada (`"Space"`, `"Ctrl+Shift+E"`, `"Right+Left"`) contra
 * o vocabulário que o backend entrega (`get_afk_keys`) e devolve o nome
 * canônico, ou o motivo da recusa.
 */
export function checkAfkKey(key: string, baseKeys: readonly string[]): AfkKeyCheck {
  if (key === "") return { ok: false, reason: "empty" };
  const preset = AFK_KEY_PRESETS.find((p) => same(p, key));
  if (preset) return { ok: true, key: preset };

  const parts = key.split("+");
  const baseAsked = parts[parts.length - 1];
  const held = new Set<Modifier>();
  for (const part of parts.slice(0, -1)) {
    const modifier = modifierOf(part);
    if (!modifier || held.has(modifier)) return { ok: false, reason: "unsupported" };
    held.add(modifier);
  }
  const base = baseKeys.find((k) => same(k, baseAsked));
  if (!base) return { ok: false, reason: "unsupported" };

  const ctrl = held.has("Ctrl");
  const alt = held.has("Alt");
  if (modifierOf(base)) {
    if (held.size > 0) return { ok: false, reason: "modifiersOnly" };
    if (base === "Alt") return { ok: false, reason: "reserved" };
  }
  if (alt && base === "F4") return { ok: false, reason: "closesClient" };
  if ((alt && (base === "Tab" || base === "Space")) || (ctrl && alt && base === "Delete") || (base === "F10" && held.size === 0)) {
    return { ok: false, reason: "reserved" };
  }
  return { ok: true, key: [...MODIFIERS.filter((m) => held.has(m)), base].join("+") };
}

/** O que a tela precisa de um evento de teclado. */
export interface AfkKeyEventLike {
  code: string;
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/**
 * Nome da tecla pelo `code` (a posição física, igual em qualquer layout), ou
 * `null` para tecla que o modo não conhece (pontuação, Caps Lock...).
 */
export function afkKeyNameFromCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return code;
  if (/^F[0-9]{1,2}$/.test(code)) return code;
  if (code.startsWith("Arrow")) return code.slice(5);
  switch (code) {
    case "NumpadEnter":
      return "Enter";
    case "ShiftLeft":
    case "ShiftRight":
      return "Shift";
    case "ControlLeft":
    case "ControlRight":
      return "Ctrl";
    case "AltLeft":
    case "AltRight":
      return "Alt";
    case "Space":
    case "Enter":
    case "Tab":
    case "Backspace":
    case "Delete":
    case "Insert":
    case "Home":
    case "End":
    case "PageUp":
    case "PageDown":
    case "Escape":
      return code;
    default:
      return null;
  }
}

function isWindowsKey(e: AfkKeyEventLike): boolean {
  return e.metaKey || e.code === "MetaLeft" || e.code === "MetaRight" || e.code === "OSLeft" || e.code === "OSRight";
}

/**
 * O que a captura guarda entre um evento e outro enquanto só há modificadores:
 * o último apertado e todos os que foram segurados juntos desde o começo.
 */
export interface AfkCapturePending {
  modifier: string;
  seen: string[];
}

/** O próximo passo da captura. `shown` é como a tecla aparece na mensagem. */
export type AfkCaptureStep =
  | ({ kind: "wait" } & AfkCapturePending)
  | { kind: "cancel" }
  | { kind: "save"; key: string }
  | { kind: "refuse"; reason: AfkKeyRefusal; shown: string };

function heldModifiers(e: AfkKeyEventLike, except?: string): Modifier[] {
  const on: Record<Modifier, boolean> = { Ctrl: e.ctrlKey, Shift: e.shiftKey, Alt: e.altKey };
  return MODIFIERS.filter((m) => on[m] && m !== except);
}

function decide(candidate: string, baseKeys: readonly string[]): AfkCaptureStep {
  const checked = checkAfkKey(candidate, baseKeys);
  return checked.ok ? { kind: "save", key: checked.key } : { kind: "refuse", reason: checked.reason, shown: candidate };
}

/** Modificadores na ordem canônica, sem repetir. */
function inOrder(names: Iterable<string>): string[] {
  const set = new Set(names);
  return MODIFIERS.filter((m) => set.has(m));
}

/**
 * Nome legível de uma tecla fora do vocabulário: caractere em caixa alta
 * (`ç` → `Ç`), nome comprido separado em palavras (`CapsLock` → `Caps Lock`).
 */
function readableKeyName(e: AfkKeyEventLike): string {
  const key = e.key && e.key.trim() ? e.key : e.code;
  if ([...key].length === 1) return key.toUpperCase();
  return key.replace(/([a-z])([A-Z])/g, "$1 $2");
}

/**
 * Tecla apertada durante a captura. `pending` é o que a espera anterior
 * guardou (para lembrar dos modificadores já segurados juntos).
 */
export function afkCaptureKeyDown(
  e: AfkKeyEventLike,
  baseKeys: readonly string[],
  pending: AfkCapturePending | null = null
): AfkCaptureStep {
  if (e.code === "Escape" || e.key === "Escape") return { kind: "cancel" };
  if (isWindowsKey(e)) return { kind: "refuse", reason: "windowsKey", shown: "Windows" };
  const name = afkKeyNameFromCode(e.code);
  if (name === null) return { kind: "refuse", reason: "unsupported", shown: readableKeyName(e) };
  if (modifierOf(name)) {
    return { kind: "wait", modifier: name, seen: inOrder([...(pending?.seen ?? []), ...heldModifiers(e), name]) };
  }
  return decide([...heldModifiers(e), name].join("+"), baseKeys);
}

/**
 * Tecla solta durante a captura. Só conta quando há modificador esperando e
 * nenhum outro continua segurado: se ele foi o único, sozinho é a tecla; se
 * outros foram segurados junto, é "só modificadores" e é recusado.
 */
export function afkCaptureKeyUp(
  e: AfkKeyEventLike,
  pending: AfkCapturePending | null,
  baseKeys: readonly string[]
): AfkCaptureStep | null {
  const name = afkKeyNameFromCode(e.code);
  if (!pending || !name || !modifierOf(name)) return null;
  const stillHeld = heldModifiers(e, name);
  const seen = inOrder([...pending.seen, ...stillHeld, name]);
  if (stillHeld.length > 0) return { kind: "wait", modifier: stillHeld[stillHeld.length - 1], seen };
  if (seen.length > 1) return { kind: "refuse", reason: "modifiersOnly", shown: seen.join("+") };
  return decide(name, baseKeys);
}
