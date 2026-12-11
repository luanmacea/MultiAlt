import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Globe,
  House,
  Info,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  MoreHorizontal,
  RotateCw,
  Sun,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useStore } from "../../store";
import type { Account } from "../../types";
import { accountLabel } from "../../utils/accountName";
import { tr, useTr } from "../../i18n/text";
import { useEscapeStack, useEscapeStackDepth } from "../../hooks/useEscapeStack";
import { useConfirm } from "../../hooks/usePrompt";
import { Button } from "../ui/Button";
import { FloatingMenu } from "../menus/FloatingMenu";
import {
  clampZoom,
  clipRect,
  darkModeEnabled,
  isPlainPlay,
  launchCall,
  loadExpanded,
  loadZoom,
  nextTabMount,
  noticeNote,
  physicalBounds,
  preloadEnabled,
  PRELOAD_KEY,
  PRELOAD_SECTION,
  readOpenState,
  saveExpanded,
  saveZoom,
  shouldShowWebview,
  stepZoom,
  ZOOM_MAX,
  ZOOM_MIN,
  type NoteTone,
  type RobloxWebNotice,
  type RobloxWebOpenTimes,
  type WebviewBounds,
} from "./robloxWeb";

type LaunchAll = (
  userIds: number[],
  placeId: number,
  jobId?: string,
  onStarted?: () => void,
  options?: { launchData?: string; joinVip?: boolean; linkCode?: string; followUserId?: number }
) => Promise<{ ok: boolean; error?: string }>;

/** `expired`: o Roblox recusou a sessão guardada da conta (o backend conferiu, sem refresh). */
type Status =
  | { kind: "opening" }
  | { kind: "open" }
  | { kind: "expired" }
  | { kind: "error"; message: string };

const EMPTY_BOUNDS: WebviewBounds = { x: 0, y: 0, width: 0, height: 0 };

/**
 * O retângulo da área do site, cortado pela área visível de quem rola a aba
 * (o pai do `.wv-pane`): a janela nativa não é cortada pelo HTML.
 */
function measure(element: HTMLElement | null): WebviewBounds {
  if (!element) return EMPTY_BOUNDS;
  // O pai do `.wv-pane` é o `.wv-anchor` (display: contents, sem caixa) na
  // vista normal e o `.theme-app` na ampliada.
  let scroller = element.closest(".wv-pane")?.parentElement ?? null;
  if (scroller?.classList.contains("wv-anchor")) scroller = scroller.parentElement;
  const rect = clipRect(element.getBoundingClientRect(), scroller ? scroller.getBoundingClientRect() : null);
  return physicalBounds(rect, window.devicePixelRatio || 1);
}

/**
 * Aba Webview da Choose Game (grátis desde 03/12/2026): o roblox.com dentro do MultiAlt, logado na
 * **primeira conta selecionada**. O site roda numa janela nativa (filha da
 * principal) posta em cima de `.wv-viewport`; esta tela só manda o retângulo,
 * esconde a janela quando algo abre por cima e lança pelo `launchAll` da
 * Choose Game o que o site pedir (Join num servidor, privado, seguir). O "Jogar"
 * puro abre a nossa página do jogo (`onOpenGame`). Ver docs/features/roblox-webview.md.
 */
export function RobloxWebviewTab({
  account,
  launchAll,
  onLaunchStarted,
  goTo = null,
  onGoToDone,
  onOpenGame,
}: {
  account: Account | undefined;
  launchAll: LaunchAll;
  onLaunchStarted: () => void;
  /**
   * Página para abrir assim que o site estiver aberto (o perfil de alguém,
   * clicado no cartão do amigo). Vai uma vez: `onGoToDone` avisa para a
   * Choose Game esquecer o pedido (voltar à aba não reabre o perfil).
   */
  goTo?: { url: string } | null;
  onGoToDone?: () => void;
  /**
   * "Jogar" puro no site (só o place): abre a nossa página do jogo em vez de
   * entrar (item 1). Link de servidor, privado ou "seguir" entra direto.
   */
  onOpenGame?: (placeId: number) => void;
}) {
  const t = useTr();
  const store = useStore();
  const userId = account?.UserID ?? 0;
  const [status, setStatus] = useState<Status>({ kind: "opening" });
  const [retry, setRetry] = useState(0);
  const confirm = useConfirm();
  // Sessão morta: o mesmo "entrar de novo" do menu da conta; depois abre o site outra vez.
  async function signInAgain() {
    const ok = await confirm(
      t(
        "{{count}} account(s) need to sign in again. A browser window opens for each one, one at a time, with the username and password filled in when they are saved. You solve the CAPTCHA, and the new session goes into the same account.",
        { count: 1 }
      )
    );
    if (!ok) return;
    await store.reloginAccounts([userId]);
    setRetry((n) => n + 1);
  }
  const [address, setAddress] = useState("");
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState<{ tone: NoteTone; text: string } | null>(null);
  // Modo do site na aba: escolha local do MultiAlt (`Webview.DarkMode`, sem a
  // chave = escuro). `darkPicked`: o clique, na hora, antes de as settings
  // recarregarem.
  const [darkPicked, setDarkPicked] = useState<boolean | null>(null);
  const dark = darkPicked ?? darkModeEnabled(store.settings);
  // A página já mostrou conteúdo (antes disso a janela nativa fica escondida
  // e aqui aparece o "abrindo"). `openTimes`: onde foi o tempo, para medir.
  const [siteReady, setSiteReady] = useState(false);
  const [openTimes, setOpenTimes] = useState<RobloxWebOpenTimes | null>(null);
  // O que está sendo digitado na barra (`null` = mostra o endereço atual).
  const [draft, setDraft] = useState<string | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  // Número desta montagem da aba: o backend ignora o mover e o sair de uma
  // montagem que já saiu (o site pré-carregado não aparece em outra aba).
  const tabRef = useRef(0);
  if (!tabRef.current) tabRef.current = nextTabMount();
  const tab = tabRef.current;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  // Vista ampliada: o site ocupa a janela inteira do MultiAlt (abaixo da barra
  // de título). Lembrada entre aberturas.
  const [expanded, setExpandedState] = useState(loadExpanded);
  const [zoom, setZoomState] = useState(loadZoom);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  // Para onde a vista ampliada vai: o `.theme-app` (fica `inert` com o app
  // trancado). Dentro da Choose Game não dá: o `transform` da animação de
  // entrada prenderia o `position: fixed` nela.
  const [overlayHost, setOverlayHost] = useState<{ host: HTMLElement; top: number } | null>(null);

  const setExpanded = (next: boolean) => {
    setExpandedState(next);
    saveExpanded(next);
  };
  // Esc (e o Voltar do mouse) sai da vista ampliada. Fica na pilha do Escape
  // acima da Choose Game: o Esc não fecha a tela inteira.
  useEscapeStack(expanded, () => setExpanded(false));
  // Quantas entradas da própria aba estão na pilha **agora**: a do Escape
  // entra e sai num efeito, um render depois do estado (sem isto a janela
  // piscaria ao sair da vista ampliada).
  const ownEntries = useRef(0);
  useEffect(() => {
    ownEntries.current = expanded ? 1 : 0;
  }, [expanded]);

  useEffect(() => {
    const app = anchorRef.current?.closest<HTMLElement>(".theme-app") ?? document.body;
    const bar = app.querySelector<HTMLElement>(".theme-titlebar");
    setOverlayHost({ host: app, top: bar ? Math.max(0, Math.round(bar.getBoundingClientRect().bottom)) : 0 });
  }, []);

  // Algo abriu por cima (diálogo, popover, tranca)? A janela nativa some.
  const escapeDepth = useEscapeStackDepth();
  const baseEscapeDepth = useRef(escapeDepth);
  const visible = shouldShowWebview({
    escapeDepth,
    baseEscapeDepth: baseEscapeDepth.current,
    documentHidden: typeof document !== "undefined" && document.visibilityState === "hidden",
    appLocked: store.appLocked,
    ownEscapeEntries: ownEntries.current,
  });
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  // O que os avisos do site usam: sempre o valor de agora.
  const latest = useRef({ userId, launchAll, onLaunchStarted, store, onOpenGame });
  latest.current = { userId, launchAll, onLaunchStarted, store, onOpenGame };

  // Abre (ou troca de conta). Trocar a primeira conta = outro webview.
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    setStatus({ kind: "opening" });
    setAddress("");
    setNote(null);
    setSiteReady(false);
    setOpenTimes(null);
    invoke("roblox_web_open", {
      userId,
      bounds: measure(viewportRef.current),
      visible: visibleRef.current,
      zoom: zoomRef.current,
      tab,
    })
      .then((answer) => {
        if (cancelled) return;
        setStatus({ kind: "open" });
        // Site pré-carregado: o `ready` e o endereço passaram antes de a aba
        // montar; vêm na resposta.
        const opened = readOpenState(answer);
        if (opened.address) setAddress(opened.address);
        if (opened.ready) {
          setSiteReady(true);
          if (opened.times) {
            setOpenTimes(opened.times);
            console.info("[roblox-web] open times (ms)", opened.times);
          }
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setStatus({ kind: "error", message: String(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [userId, retry]);

  // Saiu da aba: com o pré-carregar ligado o site fica escondido (volta na
  // hora); desligado, o webview e o cookie dele somem. Fechar a Choose Game
  // fecha tudo (`roblox_web_cool`).
  useEffect(
    () => () => {
      void invoke("roblox_web_leave", { tab }).catch(() => {});
    },
    [tab]
  );

  // Acompanha o retângulo da aba a cada quadro (redimensionar, zoom da UI,
  // monitor com outra escala, a dica de cima mudando de altura) e manda só
  // quando muda.
  useEffect(() => {
    let frame = 0;
    let last = "";
    const tick = () => {
      const bounds = measure(viewportRef.current);
      const show = visibleRef.current;
      const key = `${bounds.x},${bounds.y},${bounds.width},${bounds.height},${show}`;
      if (key !== last) {
        last = key;
        void invoke("roblox_web_set_bounds", { bounds, visible: show, tab }).catch(() => {});
      }
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [tab]);

  // O que o site fez: launch, aviso, página nova.
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listen<RobloxWebNotice>("roblox-web", (event) => {
      const notice = event.payload;
      const now = latest.current;
      // Aviso de um webview que já fechou (outra conta): ignora.
      if (!notice || notice.userId !== now.userId) return;
      if (notice.kind === "page") {
        setAddress(notice.address);
        setLoading(notice.loading);
        return;
      }
      if (notice.kind === "ready") {
        setSiteReady(true);
        setOpenTimes(notice.times);
        console.info("[roblox-web] open times (ms)", notice.times);
        return;
      }
      if (notice.kind === "sessionExpired") {
        // O site já fechou do lado do backend; a aba para de dizer "Signed in as".
        setStatus({ kind: "expired" });
        setSiteReady(false);
        setAddress("");
        setLoading(false);
        return;
      }
      if (notice.kind === "zoom") {
        // Ctrl+roda / Ctrl+= / Ctrl+- dentro do site: o backend já limitou.
        const next = clampZoom(notice.factor);
        setZoomState(next);
        saveZoom(next);
        return;
      }
      if (notice.kind === "launch") {
        if (now.onOpenGame && isPlainPlay(notice.target)) {
          now.onOpenGame(notice.target.placeId);
          return;
        }
        const call = launchCall(notice.target);
        setNote({ tone: "accent", text: tr("Opening the game through MultiAlt...") });
        void now
          .launchAll([now.userId], call.placeId, call.jobId, now.onLaunchStarted, call.extras)
          .then((result) => {
            if (!result.ok && result.error) setNote({ tone: "danger", text: result.error });
          });
        return;
      }
      setNote(noticeNote(notice));
    }).then((stop) => {
      if (alive) unlisten = stop;
      else stop();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  // O pedido da Choose Game (perfil clicado): só com o site já aberto, senão o
  // `roblox_web_go` responde "roblox.com is not open". O `go` é definido mais
  // abaixo (depois do retorno da tranca); o efeito lê o da vez pela ref.
  const goToRef = useRef<{ go: (url: string) => void; onGoToDone?: () => void }>({ go: () => {} });
  useEffect(() => {
    if (!goTo || status.kind !== "open") return;
    goToRef.current.go(goTo.url);
    goToRef.current.onGoToDone?.();
  }, [goTo, status.kind]);

  const name = account ? accountLabel(account, store) : "";
  const nav = (action: "back" | "forward" | "reload" | "home") => {
    void invoke("roblox_web_nav", { action }).catch(() => {});
  };
  const applyZoom = (target: number) => {
    const next = clampZoom(target);
    setZoomState(next);
    saveZoom(next);
    void invoke<number>("roblox_web_set_zoom", { factor: next })
      .then((applied) => {
        if (typeof applied === "number") setZoomState(clampZoom(applied));
      })
      .catch(() => {});
  };
  const go = (typed: string) => {
    invoke<string>("roblox_web_go", { url: typed }).catch((error: unknown) => {
      const message = String(error);
      setNote({
        tone: "warn",
        text: message.startsWith("Only web addresses")
          ? tr("Only web addresses open from here: roblox.com in this tab, other sites in your browser.")
          : message,
      });
    });
  };
  goToRef.current = { go, onGoToDone };
  // Instantâneo e sem rede: o backend grava a escolha e a aplica na página.
  const toggleTheme = () => {
    const next = !dark;
    setDarkPicked(next);
    invoke<boolean>("roblox_web_set_theme", { dark: next })
      .then(() => store.reloadSettings())
      .catch((error: unknown) => {
        setDarkPicked(!next);
        setNote({ tone: "danger", text: String(error) });
      });
  };
  const preload = preloadEnabled(store.settings);
  const togglePreload = () => {
    setMenu(null);
    void invoke("update_setting", { section: PRELOAD_SECTION, key: PRELOAD_KEY, value: preload ? "false" : "true" })
      .then(() => store.reloadSettings())
      .catch((error: unknown) => setNote({ tone: "danger", text: String(error) }));
  };
  const zoomPercent = `${Math.round(zoom * 100)}%`;
  const expandedHost = expanded ? overlayHost : null;
  const isExpanded = expandedHost !== null;

  const pane = (
    <div
      className="wv-pane"
      data-testid="roblox-webview-tab"
      data-expanded={isExpanded || undefined}
      data-open-ms={openTimes ? openTimes.firstContentMs : undefined}
      data-open-warm={openTimes ? String(openTimes.warm) : undefined}
      data-open-preloaded={openTimes ? String(openTimes.preloaded === true) : undefined}
      data-open-wait-ms={openTimes?.tabWaitMs ?? undefined}
      style={expandedHost ? { top: expandedHost.top } : undefined}
    >
      <div className="wv-bar">
        <div className="wv-nav" role="group" aria-label={t("Website navigation")}>
          <Button variant="ghost" size="sm" iconOnly aria-label={t("Back")} title={t("Back")} onClick={() => nav("back")}>
            <ArrowLeft size={15} strokeWidth={2} aria-hidden="true" />
          </Button>
          <Button variant="ghost" size="sm" iconOnly aria-label={t("Forward")} title={t("Forward")} onClick={() => nav("forward")}>
            <ArrowRight size={15} strokeWidth={2} aria-hidden="true" />
          </Button>
          <Button variant="ghost" size="sm" iconOnly aria-label={t("Reload")} title={t("Reload")} onClick={() => nav("reload")}>
            <RotateCw size={14} strokeWidth={2} aria-hidden="true" />
          </Button>
          <Button variant="ghost" size="sm" iconOnly aria-label={t("Home")} title={t("Home")} onClick={() => nav("home")}>
            <House size={14} strokeWidth={2} aria-hidden="true" />
          </Button>
        </div>
        <div className="wv-address" title={address || undefined}>
          {loading ? (
            <Loader2 size={13} className="animate-spin shrink-0" aria-hidden="true" />
          ) : (
            <Globe size={13} strokeWidth={2} className="shrink-0" aria-hidden="true" />
          )}
          <input
            className="wv-address-input"
            aria-label={t("Address")}
            placeholder="roblox.com"
            spellCheck={false}
            autoComplete="off"
            value={draft ?? address}
            disabled={status.kind !== "open"}
            onFocus={(event) => {
              setDraft(address);
              event.currentTarget.select();
            }}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => setDraft(null)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                const typed = (draft ?? "").trim();
                event.currentTarget.blur();
                if (typed) go(typed);
              } else if (event.key === "Escape") {
                // Só desfaz o que foi digitado (não sai da tela cheia nem da Choose Game).
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
          />
        </div>
        {name && status.kind !== "expired" && (
          <span className="wv-account" title={t("The account signed in to roblox.com here. Pick another in the selected accounts list.")}>
            {t("Signed in as {{name}}", { name })}
          </span>
        )}
        <div className="wv-zoom" role="group" aria-label={t("Page zoom")}>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            aria-label={t("Zoom out")}
            title={t("Zoom out")}
            disabled={zoom <= ZOOM_MIN}
            onClick={() => applyZoom(stepZoom(zoom, -1))}
          >
            <ZoomOut size={14} strokeWidth={2} aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="wv-zoom-value"
            aria-label={t("Reset zoom ({{percent}})", { percent: zoomPercent })}
            title={t("Reset zoom. Ctrl + mouse wheel also zooms while the site has focus.")}
            onClick={() => applyZoom(1)}
          >
            {zoomPercent}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            aria-label={t("Zoom in")}
            title={t("Zoom in")}
            disabled={zoom >= ZOOM_MAX}
            onClick={() => applyZoom(stepZoom(zoom, 1))}
          >
            <ZoomIn size={14} strokeWidth={2} aria-hidden="true" />
          </Button>
        </div>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          aria-pressed={dark === true}
          aria-label={t("Dark mode on roblox.com")}
          // O ícone mostra o modo atual (pedido do dono, 14/11/2026: lua =
          // escuro, sol = claro); a dica diz o que o clique faz.
          title={
            dark
              ? t("Switch roblox.com to light mode in this tab. Your Roblox account settings are not changed.")
              : t("Switch roblox.com to dark mode in this tab. Your Roblox account settings are not changed.")
          }
          disabled={status.kind !== "open"}
          onClick={toggleTheme}
        >
          {dark ? (
            <Moon size={14} strokeWidth={2} aria-hidden="true" />
          ) : (
            <Sun size={14} strokeWidth={2} aria-hidden="true" />
          )}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          aria-pressed={isExpanded}
          aria-label={isExpanded ? t("Exit full view") : t("Full view")}
          title={isExpanded ? t("Exit full view (Esc)") : t("Full view: the site fills the MultiAlt window")}
          onClick={() => setExpanded(!isExpanded)}
        >
          {isExpanded ? (
            <Minimize2 size={14} strokeWidth={2} aria-hidden="true" />
          ) : (
            <Maximize2 size={14} strokeWidth={2} aria-hidden="true" />
          )}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          aria-haspopup="menu"
          aria-expanded={menu !== null}
          aria-label={t("Webview options")}
          title={t("Webview options")}
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setMenu(menu ? null : { x: box.right - 240, y: box.bottom + 4 });
          }}
        >
          <MoreHorizontal size={15} strokeWidth={2} aria-hidden="true" />
        </Button>
      </div>
      {menu && (
        <FloatingMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} testId="webview-options-menu">
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={preload}
            className="ui-menu-item"
            data-testid="webview-preload-toggle"
            title={t(
              "Loads roblox.com for the first selected account in the background while Choose Game is open, so this tab opens instantly. Uses more memory, and the account shows as Online on Roblox while it is loaded."
            )}
            onClick={togglePreload}
          >
            <span className="ui-menu-icon" aria-hidden="true">
              {preload ? <Check size={14} strokeWidth={2.2} /> : null}
            </span>
            <span className="ui-menu-label">{t("Preload when Choose Game opens")}</span>
          </button>
        </FloatingMenu>
      )}

      {note && (
        <div className="cg-note wv-note" data-tone={note.tone} role="status">
          {note.tone === "accent" ? (
            <Info size={15} strokeWidth={1.8} aria-hidden="true" className="cg-note-icon" />
          ) : (
            <AlertTriangle size={15} strokeWidth={1.8} aria-hidden="true" className="cg-note-icon" />
          )}
          <span className="cg-note-body break-words">{note.text}</span>
          <Button variant="ghost" size="sm" onClick={() => setNote(null)} className="cg-note-action">
            {t("Dismiss")}
          </Button>
        </div>
      )}

      {/* A janela nativa do site fica exatamente em cima disto. O que está
          aqui dentro só aparece enquanto ela não está (abrindo, erro, diálogo
          por cima). */}
      <div className="wv-frame">
        <div ref={viewportRef} className="wv-viewport" data-testid="roblox-webview-viewport">
          {!account ? (
            <p className="wv-placeholder">{t("Select an account to browse roblox.com with it.")}</p>
          ) : status.kind === "expired" ? (
            <div className="wv-placeholder">
              <p className="break-words">{t("Roblox ended this session. Sign in again to use the account.")}</p>
              <Button variant="secondary" size="sm" onClick={() => void signInAgain()}>
                {t("Sign in again")}
              </Button>
            </div>
          ) : status.kind === "error" ? (
            <div className="wv-placeholder">
              <p className="break-words">{status.message}</p>
              <Button variant="secondary" size="sm" onClick={() => setRetry((n) => n + 1)}>
                {t("Try again")}
              </Button>
            </div>
          ) : status.kind === "opening" || (!siteReady && visible) ? (
            <p className="wv-placeholder">
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              {t("Opening roblox.com...")}
            </p>
          ) : !visible ? (
            <p className="wv-placeholder">{t("roblox.com comes back when the window on top closes.")}</p>
          ) : null}
        </div>
      </div>
    </div>
  );

  return (
    <div ref={anchorRef} className="wv-anchor">
      {expandedHost ? createPortal(pane, expandedHost.host) : pane}
    </div>
  );
}
