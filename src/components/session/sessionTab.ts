// A aba da página Session (Now, History, Drop report, Session settings),
// lembrada enquanto o app está aberto (sessionStorage). Fica num arquivo
// próprio para outra tela abrir uma aba certa (06/12/2026: o "View" da linha
// "eventos enquanto você estava fora" do Modo AFK leva à aba History, que é
// onde a lista mora agora).

export type SessionTab = "now" | "history" | "drops" | "settings";
export const SESSION_TABS: readonly SessionTab[] = ["now", "history", "drops", "settings"];
/** A aba fica lembrada enquanto o app está aberto (sessionStorage), não para sempre. */
export const TAB_KEY = "multialt.session.tab";
/** Evento da janela que a página Session ouve para trocar de aba já montada. */
export const SESSION_TAB_EVENT = "multialt:session-tab";

export function readSessionTab(): SessionTab {
  try {
    const saved = sessionStorage.getItem(TAB_KEY);
    return (SESSION_TABS as readonly string[]).includes(saved ?? "") ? (saved as SessionTab) : "now";
  } catch {
    return "now";
  }
}

export function saveSessionTab(tab: SessionTab): void {
  try {
    sessionStorage.setItem(TAB_KEY, tab);
  } catch {
    // sem sessionStorage: só não lembra
  }
}

/** Pede a aba: grava (para a página que ainda vai montar) e avisa a que já está montada. */
export function requestSessionTab(tab: SessionTab): void {
  saveSessionTab(tab);
  window.dispatchEvent(new CustomEvent<SessionTab>(SESSION_TAB_EVENT, { detail: tab }));
}
