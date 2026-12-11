import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../store";
import { useTr } from "../i18n/text";
import { useConfirm } from "./usePrompt";
import { useJoinOnlineWarning } from "./useJoinOnlineWarning";
import { launchForJoinTarget } from "../components/ChooseGameScreen";
import type { JoinTarget } from "../types";

/** O link mais longo que se aceita colado ou pela linha de comando. */
const JOIN_LINK_MAX = 2048;

/**
 * Parece um link de entrada do Roblox (o que o `resolve_join_link` aceita, docs/features/join-links.md)? Filtro da
 * tela antes de perguntar: link de perfil, de grupo ou texto qualquer colado fora de um campo não abre pergunta
 * nenhuma. Quem decide de verdade é o backend.
 */
export function looksLikeJoinLink(raw: string): boolean {
  const text = raw.trim();
  if (!text || text.length > JOIN_LINK_MAX || /\s/.test(text)) return false;
  if (/^vip:[A-Za-z0-9_-]+$/i.test(text)) return true;
  if (/^roblox(-player)?:\/\//i.test(text)) return true;
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (host === "ro.blox.com") return url.pathname.length > 1;
  if (host !== "roblox.com" && !host.endsWith(".roblox.com")) return false;
  const path = url.pathname.toLowerCase();
  return /^\/games\/(\d+|start)/.test(path) || path === "/share" || path.startsWith("/share/") || url.searchParams.has("privateServerLinkCode");
}

/** Um campo de texto (onde colar é digitar, não um pedido de entrar). */
function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Entrar por um link com estas contas: o mesmo caminho do campo Join link (resolve uma vez com a primeira conta,
 * pergunta antes de derrubar uma conta que está online e lança todas). Nunca recusa à toa: o que falhar vira aviso.
 */
export function useJoinFromLink() {
  const store = useStore();
  const t = useTr();
  const confirmJoinOnline = useJoinOnlineWarning();
  const ref = useRef({ store, t, confirmJoinOnline });
  ref.current = { store, t, confirmJoinOnline };
  return useCallback(async (link: string, userIds: number[]): Promise<boolean> => {
    const { store, t, confirmJoinOnline } = ref.current;
    if (userIds.length === 0) return false;
    try {
      const target = await invoke<JoinTarget>("resolve_join_link", { userId: userIds[0], link: link.trim() });
      if (!(await confirmJoinOnline(userIds))) return false;
      const launch = launchForJoinTarget(target);
      await store.launchMultiple(userIds, { placeId: String(launch.placeId), jobId: launch.jobId, ...launch.extras });
      return true;
    } catch (err) {
      store.addToast(t("Could not join with this link: {{error}}", { error: err instanceof Error ? err.message : String(err) }), "error");
      return false;
    }
  }, []);
}

/**
 * O link de um arraste vindo de fora (navegador, atalho): a primeira linha do `text/uri-list` que não é comentário,
 * senão o `text/plain`.
 */
export function droppedLink(data: Pick<DataTransfer, "getData"> | null | undefined): string {
  if (!data) return "";
  const uriList = data.getData("text/uri-list") ?? "";
  const first = uriList
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("#"));
  return (first ?? data.getData("text/plain") ?? "").trim();
}

/** O arraste traz texto ou link (e não, por exemplo, só arquivos)? */
function carriesText(data: Pick<DataTransfer, "types"> | null | undefined): boolean {
  const types = Array.from(data?.types ?? []);
  return types.includes("text/uri-list") || types.includes("text/plain");
}

/**
 * Colar um link do Roblox em qualquer lugar do app, fora de um campo de texto (ideia 80, 02/12/2026; um usuário
 * escreveu um AutoHotkey só para isso): pergunta "Entrar com as N contas selecionadas?" e entra. Sem conta
 * selecionada, diz como fazer.
 *
 * **Arrastar** o link para a janela faz o mesmo, com a mesma checagem (onda 3 do lote RAM+). Os lugares que já
 * tratam o seu próprio soltar (lista de contas, Import) vêm antes (`defaultPrevented`) e ficam como estão. Um link
 * solto na janela nunca a faz navegar para ele (com `dragDropEnabled: false` o WebView2 abriria a página).
 */
export function useJoinLinkPaste() {
  const store = useStore();
  const t = useTr();
  const confirm = useConfirm();
  const join = useJoinFromLink();
  const ref = useRef({ store, t, confirm, join });
  ref.current = { store, t, confirm, join };
  const asking = useRef(false);

  useEffect(() => {
    async function askAndJoin(text: string, how: "paste" | "drop") {
      const { store, t, confirm, join } = ref.current;
      const userIds = store.selectedAccounts.map((a) => a.UserID);
      if (userIds.length === 0) {
        store.addToast(
          how === "drop" ? t("Select the accounts first, then drop the link again.") : t("Select the accounts first, then paste the link again."),
          "warn"
        );
        return;
      }
      asking.current = true;
      try {
        const ok = await confirm(t("Join this link with the {{count}} selected accounts?", { count: userIds.length }), false, {
          details: [text.trim().slice(0, 200)],
          confirmLabel: t("Join"),
        });
        if (ok) await join(text, userIds);
      } finally {
        asking.current = false;
      }
    }

    async function onPaste(event: ClipboardEvent) {
      if (isEditable(event.target) || isEditable(document.activeElement)) return;
      const text = event.clipboardData?.getData("text") ?? "";
      if (!looksLikeJoinLink(text)) return;
      const { store } = ref.current;
      if (store.appLocked || asking.current) return;
      event.preventDefault();
      await askAndJoin(text, "paste");
    }

    function onDragOver(event: DragEvent) {
      if (event.defaultPrevented || isEditable(event.target)) return;
      if (!Array.from(event.dataTransfer?.types ?? []).includes("text/uri-list")) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    }

    async function onDrop(event: DragEvent) {
      if (event.defaultPrevented || isEditable(event.target) || !carriesText(event.dataTransfer)) return;
      // Qualquer link solto aqui para: a janela nunca navega para ele.
      event.preventDefault();
      const text = droppedLink(event.dataTransfer);
      if (!looksLikeJoinLink(text)) return;
      const { store } = ref.current;
      if (store.appLocked || asking.current) return;
      await askAndJoin(text, "drop");
    }

    document.addEventListener("paste", onPaste);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      document.removeEventListener("paste", onPaste);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, []);
}
