/**
 * Lógica pura da página Notes (docs/features/notes.md): abas e o modelo de
 * lista de trade. Nada aqui fala com o backend; os limites são os de
 * `data/notes.rs` e o backend os confere de novo.
 */

export interface NoteTab {
  id: string;
  title: string;
  text: string;
}

/** O que `notes_get` entrega. Trancado, as abas vêm sem texto. */
export interface NotesView {
  tabs: NoteTab[];
  active: string;
  pinSet: boolean;
  locked: boolean;
}

export const MAX_TABS = 50;
export const MAX_TITLE_CHARS = 40;
export const MAX_TEXT_CHARS = 200_000;

/** Modelo de lista de trade (texto que vai para o jogo/Discord, por isso sem enfeite). */
export const TRADE_TEMPLATE = [
  "TRADE LIST",
  "",
  "HAVE:",
  "- ",
  "",
  "WANT:",
  "- ",
  "",
  "Contact: ",
].join("\n");

/** Põe o modelo no fim da nota, sem apagar o que já está escrito. */
export function applyTradeTemplate(text: string): string {
  const base = text.replace(/\s+$/, "");
  return base === "" ? TRADE_TEMPLATE : `${base}\n\n${TRADE_TEMPLATE}`;
}

function freshId(tabs: NoteTab[]): string {
  const used = new Set(tabs.map((t) => t.id));
  let n = tabs.length + 1;
  while (used.has(`note-${n}`)) n++;
  return `note-${n}`;
}

function uniqueTitle(tabs: NoteTab[], wanted: string): string {
  const base = wanted.trim().slice(0, MAX_TITLE_CHARS - 3).trimEnd() || "Notes";
  const taken = new Set(tabs.map((t) => t.title));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

/** Aba nova no fim, já aberta. `null` quando bateu no limite de abas. */
export function addTab(
  tabs: NoteTab[],
  _activeId: string,
  title: string,
  text = ""
): { tabs: NoteTab[]; activeId: string } | null {
  if (tabs.length >= MAX_TABS) return null;
  const id = freshId(tabs);
  const next = [...tabs, { id, title: uniqueTitle(tabs, title), text }];
  return { tabs: next, activeId: id };
}

/** Tira uma aba. A última nunca sai: ela só é esvaziada. */
export function removeTab(
  tabs: NoteTab[],
  activeId: string,
  id: string
): { tabs: NoteTab[]; activeId: string } {
  if (tabs.length <= 1) {
    return { tabs: tabs.map((t) => (t.id === id ? { ...t, text: "" } : t)), activeId };
  }
  const index = tabs.findIndex((t) => t.id === id);
  const next = tabs.filter((t) => t.id !== id);
  if (id !== activeId) return { tabs: next, activeId };
  const neighbour = next[Math.min(Math.max(index, 0), next.length - 1)];
  return { tabs: next, activeId: neighbour.id };
}

export function renameTab(tabs: NoteTab[], id: string, title: string): NoteTab[] {
  const clean = title.trim().slice(0, MAX_TITLE_CHARS).trimEnd();
  if (!clean) return tabs;
  return tabs.map((t) => (t.id === id ? { ...t, title: clean } : t));
}

export function updateTabText(tabs: NoteTab[], id: string, text: string): NoteTab[] {
  return tabs.map((t) => (t.id === id ? { ...t, text } : t));
}
