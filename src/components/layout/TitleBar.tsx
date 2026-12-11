import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { Copy, Github, Minus, Square, X } from "lucide-react";
import { useTr } from "../../i18n/text";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { IS_PRO_BUILD } from "../../pro/edition";
import { REPO_URL } from "../../repo";
import { TEST_BUILD_LABEL, appTitle, titleVersion } from "../../buildInfo";
import { Tooltip } from "../ui/Tooltip";
import { AppMark } from "./AppMark";
import { SessionStrip } from "./titlebar/SessionStrip";
import { AppLinks } from "./titlebar/AppLinks";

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
  sessionStrip = false,
  appLinks = false,
}: {
  controlsHidden?: boolean;
  readTraySetting?: boolean;
  showRepoButton?: boolean;
  /**
   * Faixa com as contas em jogo, CPU/RAM do PC, Anti-AFK e Organizar janelas
   * (06/12/2026). Só a barra da janela principal; some junto com os controles.
   */
  sessionStrip?: boolean;
  /**
   * Atalhos do app (PRO/Plans, What's new, Help, Discord, GitHub com a estrela),
   * que saíram do rodapé da barra lateral (07/12/2026). Só a janela principal já
   * aberta: tela de senha e carregamento ficam só com o GitHub.
   */
  appLinks?: boolean;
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
  const name = appTitle(TEST_BUILD_LABEL);

  // Só a build de teste muda o título do SO (a release segue com o do tauri.conf.json).
  useEffect(() => {
    if (name === "MultiAlt") return;
    void getCurrentWindow()
      .setTitle(IS_PRO_BUILD ? `${name} PRO` : name)
      .catch(() => {});
  }, [name]);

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
    // Coluna da marca com mínimo = o próprio conteúdo: o nome nunca quebra em
    // duas linhas nem é empurrado pela faixa do meio (que encolhe e corta o
    // texto). Estreita, somem primeiro o subtítulo (< 1400 px desde 07/12/2026, quando os atalhos do app vieram para a direita) e o rótulo de
    // build de teste (< 1100 px; o nome já diz TESTE).
    // A coluna dos botões também tem como mínimo o próprio conteúdo (07/12/2026, quando os atalhos do app vieram para
    // cá): estreita, quem encolhe é a faixa do meio, nunca minimizar/maximizar/fechar.
    <header dir="ltr" className="theme-titlebar relative z-40 grid h-9 shrink-0 select-none grid-cols-[minmax(min-content,1fr)_minmax(0,auto)_minmax(min-content,1fr)] items-stretch border-b">
      <div data-window-drag="" onMouseDown={dragWindow} className="flex min-w-0 items-center gap-2 overflow-hidden ps-3 pe-2">
        <AppMark size={20} />
        <span data-testid="titlebar-name" className="text-[15px] font-extrabold tracking-tight shrink-0 whitespace-nowrap text-[color:var(--titlebar-ink)]">{name}</span>
        {IS_PRO_BUILD ? (
          <span data-testid="titlebar-pro" className="ui-pro-mark">
            PRO
          </span>
        ) : null}
        {shownVersion ? (
          <span
            data-testid="titlebar-version"
            className={`shrink-0 whitespace-nowrap text-[12px] tabular-nums opacity-80 ${
              TEST_BUILD_LABEL ? "max-[68.75rem]:hidden" : ""
            }`}
          >
            {shownVersion}
          </span>
        ) : null}
        <span aria-hidden="true" data-testid="titlebar-sep" className="hidden shrink-0 text-[12px] opacity-50 min-[87.5rem]:inline">
          ·
        </span>
        <span data-testid="titlebar-subtitle" className="hidden min-w-0 truncate whitespace-nowrap text-[12px] opacity-80 min-[87.5rem]:inline">
          Roblox Account Manager
        </span>
      </div>

      {/* O meio é da faixa (centralizada na janela); sem ela a coluna fica vazia. */}
      {/* `overflow-hidden`: numa janela estreita a faixa é cortada, nunca passa por cima dos ícones da direita. O relatório
          de uso é `position: fixed` e não é cortado. */}
      <div className="flex min-w-0 items-stretch justify-center overflow-hidden">
        {sessionStrip && !controlsHidden ? <SessionStrip /> : null}
      </div>

      <div className="flex min-w-0 items-stretch justify-end">
      <div data-window-drag="" onMouseDown={dragWindow} className="min-w-[24px] flex-1" />

      <div
        className={`flex items-stretch overflow-hidden transition-[max-width,opacity] duration-200 ${
          controlsHidden ? "pointer-events-none max-w-0 opacity-0" : "max-w-[480px] opacity-100"
        }`}
      >
        {appLinks ? (
          <>
            <AppLinks version={version} unreachable={controlsHidden} />
            <span aria-hidden="true" className="my-2.5 me-1 ms-0.5 w-px bg-[var(--hairline)]" />
          </>
        ) : showRepoButton ? (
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
      </div>
    </header>
  );
}
