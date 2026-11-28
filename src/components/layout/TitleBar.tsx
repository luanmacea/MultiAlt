import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { Copy, Github, Minus, Square, X } from "lucide-react";
import { useTr } from "../../i18n/text";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { IS_PRO_BUILD } from "../../pro/edition";
import { REPO_URL } from "../../repo";
import { TEST_BUILD_LABEL, titleVersion } from "../../buildInfo";
import { Tooltip } from "../ui/Tooltip";
import { AppMark } from "./AppMark";

/** O logotipo é o ícone do app (o mesmo do exe); mora em AppMark.tsx e segue exportado daqui. */
export { AppMark };

/** Começa a arrastar a janela (botão esquerdo). Erros da janela são ignorados. */
function dragWindow(event: MouseEvent) {
  if (event.button !== 0) return;
  void getCurrentWindow()
    .startDragging()
    .catch(() => {});
}

/**
 * Lê se a janela está maximizada (ao montar e a cada redimensionamento) e, se
 * pedido, se o X deve mandar para a bandeja. Compartilhado com a pílula de
 * janela (`ModalWindowControls`).
 */
export function useWindowFrameState(active: boolean, readTraySetting: boolean) {
  const [maximized, setMaximized] = useState(false);
  const [toTray, setToTray] = useState(false);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    let stopListening: (() => void) | undefined;
    const win = getCurrentWindow();
    const refresh = () =>
      win
        .isMaximized()
        .then((value) => {
          if (alive) setMaximized(Boolean(value));
        })
        .catch(() => {});
    void refresh();
    Promise.resolve(win.onResized(() => void refresh()))
      .then((unlisten) => {
        if (alive) stopListening = unlisten;
        else unlisten?.();
      })
      .catch(() => {});
    return () => {
      alive = false;
      stopListening?.();
    };
  }, [active]);

  useEffect(() => {
    if (!active || !readTraySetting) {
      setToTray(false);
      return;
    }
    let alive = true;
    invoke<string>("get_setting", { section: "General", key: "MinimizeToTray" })
      .then((value) => {
        if (alive) setToTray(value === "true");
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [active, readTraySetting]);

  const actions = {
    minimize: () => void getCurrentWindow().minimize().catch(() => {}),
    toggleMaximize: () => void getCurrentWindow().toggleMaximize().catch(() => {}),
    close: () => {
      const win = getCurrentWindow();
      void (toTray ? win.hide() : win.close()).catch(() => {});
    },
  };

  return { maximized, toTray, actions, dragWindow };
}

function ChromeButton({
  label,
  onClick,
  danger = false,
  unreachable = false,
  children,
}: {
  label: string;
  onClick: () => void;
  danger?: boolean;
  /** Escondido: sai também da ordem do Tab. */
  unreachable?: boolean;
  children: ReactNode;
}) {
  return (
    <Tooltip content={label} side="bottom" delayMs={500}>
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        tabIndex={unreachable ? -1 : undefined}
        className={`h-9 w-11 grid place-items-center text-[color:var(--titlebar-fg)] transition-colors ${
          danger ? "hover:bg-[#e5484d] hover:text-white" : "hover:bg-white/10 hover:text-[color:var(--titlebar-ink)]"
        }`}
      >
        {children}
      </button>
    </Tooltip>
  );
}

/** A barra de título da janela principal (a janela não tem moldura nativa). */
export function TitleBar({
  controlsHidden = false,
  readTraySetting = true,
  showRepoButton = true,
}: {
  controlsHidden?: boolean;
  readTraySetting?: boolean;
  showRepoButton?: boolean;
}) {
  const t = useTr();
  const [version, setVersion] = useState<string | null>(null);
  const { maximized, toTray, actions } = useWindowFrameState(true, readTraySetting);

  useEffect(() => {
    let alive = true;
    getVersion()
      .then((value) => {
        if (alive) setVersion(value);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const shownVersion = titleVersion(version, TEST_BUILD_LABEL);

  const openRepository = () => {
    invoke("open_repo_url").catch(() => {
      window.open(REPO_URL, "_blank");
    });
  };

  const repoLabel = t("Open the GitHub repository (docs included)");
  const sizeLabel = maximized ? t("Restore") : t("Maximize");
  const closeLabel = toTray ? t("Minimize to tray") : t("Close");

  return (
    // `dir="ltr"` fixo: no árabe o resto da tela espelha, mas a barra de título
    // segue a do Windows (marca à esquerda; minimizar, maximizar e fechar à
    // direita, nessa ordem).
    <header dir="ltr" className="theme-titlebar relative z-40 flex h-9 shrink-0 select-none items-stretch border-b">
      <div data-window-drag="" onMouseDown={dragWindow} className="flex min-w-0 items-center gap-2 ps-3 pe-2">
        <AppMark size={20} />
        <span className="text-[15px] font-extrabold tracking-tight text-[color:var(--titlebar-ink)]">MultiAlt</span>
        {IS_PRO_BUILD ? (
          <span data-testid="titlebar-pro" className="ui-pro-mark">
            PRO
          </span>
        ) : null}
        {shownVersion ? (
          <span data-testid="titlebar-version" className="text-[12px] tabular-nums opacity-80">
            {shownVersion}
          </span>
        ) : null}
        <span aria-hidden="true" data-testid="titlebar-sep" className="hidden text-[12px] opacity-50 sm:inline">
          ·
        </span>
        <span className="hidden truncate text-[12px] opacity-80 sm:inline">Roblox Account Manager</span>
      </div>

      <div data-window-drag="" onMouseDown={dragWindow} className="min-w-0 flex-1" />

      <div
        className={`flex items-stretch overflow-hidden transition-[max-width,opacity] duration-200 ${
          controlsHidden ? "pointer-events-none max-w-0 opacity-0" : "max-w-[240px] opacity-100"
        }`}
      >
        {showRepoButton ? (
          <ChromeButton label={repoLabel} onClick={openRepository} unreachable={controlsHidden}>
            <Github size={15} />
          </ChromeButton>
        ) : null}
        <ChromeButton label={t("Minimize")} onClick={actions.minimize} unreachable={controlsHidden}>
          <Minus size={16} />
        </ChromeButton>
        <ChromeButton label={sizeLabel} onClick={actions.toggleMaximize} unreachable={controlsHidden}>
          {maximized ? (
            <Copy data-testid="titlebar-restore-icon" size={13} className="-scale-x-100" />
          ) : (
            <Square data-testid="titlebar-maximize-icon" size={13} />
          )}
        </ChromeButton>
        <ChromeButton label={closeLabel} onClick={actions.close} danger unreachable={controlsHidden}>
          <X size={16} />
        </ChromeButton>
      </div>
    </header>
  );
}
