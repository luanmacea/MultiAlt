import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import { tr } from "../i18n/text";
import { useStore, type AppPage, type StoreValue } from "../store";
import { arrangeWindowsNow, gridSelection, parseGap } from "../components/window-management/arrange";
import { SHORTCUTS_SECTION, comboFromEvent, resolveShortcuts, shortcutForCombo, type ShortcutId } from "./shortcuts";

/*
 * Os atalhos de teclado (shortcuts.ts) em ação: um listener de `keydown` na
 * janela do app, montado uma vez (NavSidebar). Não age quando:
 * - o foco está numa caixa de texto (input, textarea, select, contenteditable,
 *   editor CodeMirror);
 * - o app está trancado (tela de senha);
 * - há um diálogo modal aberto (`aria-modal="true"`);
 * - a tecla está sendo segurada (repetição).
 * Nenhum atalho lança conta, liga o Modo AFK ou aplica algo: só abre telas e
 * arruma as janelas (o mesmo botão da página Window management).
 */

const PAGE_OF: Partial<Record<ShortcutId, AppPage>> = {
  "page.accounts": "accounts",
  "page.session": "session",
  "page.windows": "windows",
  "page.afk": "afk",
  "page.console": "console",
  "page.settings": "settings",
  "action.openAfk": "afk",
};

function isTextTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT") return true;
  return target.closest(".cm-editor, [contenteditable='true']") !== null;
}

function modalOpen(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null;
}

async function arrangeNow(store: StoreValue) {
  let monitors: number[] = [];
  try {
    const list = await invoke<Array<{ index: number }>>("list_display_monitors");
    if (Array.isArray(list)) monitors = list.map((m) => m.index);
  } catch {
    // Sem a lista, o backend usa o monitor principal.
  }
  const general = store.settings?.General;
  await arrangeWindowsNow(store, [...gridSelection(monitors, general?.GridMonitors)], parseGap(general?.GridGap));
}

export function runShortcut(id: ShortcutId, store: StoreValue) {
  const page = PAGE_OF[id];
  if (page) {
    store.setActivePage(page);
    return;
  }
  switch (id) {
    case "action.chooseGame":
      // O mesmo do botão Choose Game da barra de baixo, que só existe com seleção.
      if (store.selectedIds.size === 0) {
        store.addToast(tr("Select one or more accounts first"));
        return;
      }
      if (store.activePage !== "accounts") store.setActivePage("accounts");
      store.setChooseGameOpen(true);
      return;
    case "action.arrangeWindows":
      void arrangeNow(store);
      return;
    case "action.showShortcuts":
      store.openSettingsSection("shortcuts");
      return;
    default:
      return;
  }
}

export function useAppShortcuts() {
  const store = useStore();
  const storeRef = useRef(store);
  storeRef.current = store;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented) return;
      const current = storeRef.current;
      if (current.appLocked) return;
      if (isTextTarget(event.target) || isTextTarget(document.activeElement)) return;
      if (modalOpen()) return;
      const combo = comboFromEvent(event);
      if (!combo) return;
      const id = shortcutForCombo(resolveShortcuts(current.settings?.[SHORTCUTS_SECTION]), combo);
      if (!id) return;
      event.preventDefault();
      runShortcut(id, current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
