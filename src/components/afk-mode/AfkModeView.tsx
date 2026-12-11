import { lazy, Suspense, useRef, useState, type KeyboardEvent } from "react";
import { Clapperboard, MousePointer2, MousePointerClick, Repeat, X, type LucideIcon } from "lucide-react";
import { useStore, type AfkModeTab } from "../../store";
import { useTr } from "../../i18n/text";
import { RejoinTab } from "./RejoinTab";
import { ClicksTab } from "./ClicksTab";
import { AutoClickerTab } from "./AutoClickerTab";
import { useAutoClickerStatus } from "./autoClicker";
type ShakeStopNotice = any; const ShakeStopNotice: any = undefined;
import { AwayDigestLine } from "../session/AwayDigest";
type recordingsTabHint = any; const recordingsTabHint: any = undefined;
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProBadge } from "../../pro/ProBadge";
import { ProLockedPage } from "../../pro/ProLockedPage";

// A aba Recordings é PRO: carregada sob demanda e só criada na build PRO, para
// a grátis nem levar o código dela.
const RecordingsTab = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.RecordingsTab })))
  : null;

export interface AfkModeViewProps {
  /** `modal`: dentro do `AfkModeDialog`. `page`: página inteira da navegação. */
  variant: "modal" | "page";
  initialTab?: AfkModeTab;
  /** Contas de quem abriu (o "Em jogo"); sem isto, a seleção da lista. */
  targetUserIds?: number[];
  /** As contas já estão em jogo: o Auto Rejoin adota, sem relançar. */
  adoptRunning?: boolean;
  /** Jogo escolhido na abertura (clique direito num jogo). */
  initialPlaceId?: string | null;
  /** Só no modal: o X do cabeçalho. */
  onClose?: () => void;
}

/**
 * Modo AFK: as duas formas de deixar as contas no jogo sem você — o **Auto
 * Rejoin** (fecha e reabre o cliente das alts de tempo em tempo) e os **cliques
 * AFK** (uma tecla ou clique de tempo em tempo, sem fechar nada). Antes eram
 * dois diálogos separados.
 *
 * Cada aba mostra se o modo dela está ligado, na própria aba e na barra de
 * estado do topo, com ligar/parar sempre à vista.
 *
 * Precisa de um pai com altura definida (o modal tem; a página deve dar
 * `h-full`): as abas rolam por dentro, e a barra de estado fica parada.
 */
export function AfkModeView({
  variant,
  // Os cliques AFK são o padrão e a primeira aba (pedido do dono, 03/10/2026).
  initialTab = "clicks",
  targetUserIds,
  adoptRunning,
  initialPlaceId = null,
  onClose,
}: AfkModeViewProps) {
  const t = useTr();
  const store = useStore();
  const [tab, setTab] = useState<AfkModeTab>(initialTab);
  const autoClicker = useAutoClickerStatus();
  const tabRefs = useRef<Record<AfkModeTab, HTMLButtonElement | null>>({ rejoin: null, clicks: null, recordings: null, autoClicker: null });
  const page = variant === "page";
  // A linha "quando a gravação toca" vai na barra da aba Recordings (antes,
  // em 11 px embaixo do nome da aba, cortava em janela estreita).
  const recordingsHint = IS_PRO_BUILD ? recordingsTabHint(t, store.settings) : "";

  const tabs: {
    id: AfkModeTab;
    label: string;
    Icon: LucideIcon;
    running: boolean;
  }[] = [
    {
      id: "clicks",
      label: t("AFK clicks"),
      Icon: MousePointerClick,
      running: store.afkStatus?.active === true,
    },
    {
      // Gravações (docs/features/recordings.md): o que tocam fica nesta aba;
      // o "rodando" é o do Modo AFK no modo gravação.
      id: "recordings",
      label: t("Recordings"),
      Icon: Clapperboard,
      running: IS_PRO_BUILD && store.afkStatus?.active === true && store.afkStatus?.mode === "recording",
    },
    {
      // Auto clicker (onda 10): grátis com um ponto; posições e revezar são PRO.
      id: "autoClicker",
      label: t("Auto clicker"),
      Icon: MousePointer2,
      running: autoClicker?.running === true,
    },
    {
      id: "rejoin",
      label: t("Auto Rejoin"),
      Icon: Repeat,
      running: !!store.bottingStatus?.active,
    },
  ];

  function onTabKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    const order = tabs.map((it) => it.id);
    const at = order.indexOf(tab);
    let next: AfkModeTab | null = null;
    if (e.key === "Home") next = order[0];
    else if (e.key === "End") next = order[order.length - 1];
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      // No árabe a tela espelha: a seta da direita anda para trás.
      const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
      const forward = (e.key === "ArrowRight") !== rtl;
      next = order[(at + (forward ? 1 : order.length - 1)) % order.length];
    }
    if (!next) return;
    e.preventDefault();
    setTab(next);
    tabRefs.current[next]?.focus();
  }

  const tabList = (
    <div role="tablist" aria-label={t("AFK Mode")} data-tour="afk-tabs" className="afk-tabs shrink-0">
      {tabs.map(({ id, label, Icon, running }) => {
        const selected = tab === id;
        return (
          <button
            key={id}
            ref={(el) => {
              tabRefs.current[id] = el;
            }}
            type="button"
            role="tab"
            id={`afk-mode-tab-${id}`}
            data-tour={`afk-tab-${id}`}
            aria-selected={selected}
            aria-controls={`afk-mode-panel-${id}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => setTab(id)}
            onKeyDown={onTabKeyDown}
            className="afk-tab"
          >
            {/* O estado em ponto (verde ligado, vazado parado), com o nome
                dele para o leitor de tela e no tooltip. */}
            <span
              data-testid={`afk-mode-tab-state-${id}`}
              title={running ? t("Running") : t("Stopped")}
              className="inline-flex items-center"
            >
              <span className="afk-state-dot" data-on={running ? "true" : "false"} aria-hidden />
              <span className="sr-only">{running ? t("Running") : t("Stopped")}</span>
            </span>
            <Icon size={15} strokeWidth={1.8} aria-hidden />
            <span>{label}</span>
            {id === "recordings" ? <ProBadge feature="recordings" /> : null}
          </button>
        );
      })}
    </div>
  );

  const title = (
    <div className="min-w-0 shrink-0">
      <h2 className="text-[16px] font-semibold tracking-tight text-[var(--panel-fg)]">{t("AFK Mode")}</h2>
      <p className="mt-0.5 text-[12px] theme-muted">{t("Keep your accounts in the game while you are away.")}</p>
    </div>
  );

  return (
    <div data-testid="afk-mode-view" data-variant={variant} className="afk-view flex h-full min-h-0 flex-col">
      {page ? (
        // Na página o título e a descrição são do PageShell (AfkPage): aqui as
        // abas, alinhadas com o título, e a linha que separa do conteúdo.
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b theme-border px-6 pb-4">
          {tabList}
          {/* "N events while you were away · View": quedas, reconexões e
              falhas de envio desde a última olhada na página Session. */}
          <AwayDigestLine onNavigate={onClose} />
        </div>
      ) : (
        // No modal, título, abas e o X dividem uma linha: a altura vai para a
        // lista ao vivo, não para cabeçalho.
        <header className="flex shrink-0 items-start gap-3 border-b theme-border px-5 pb-3 pt-4">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-5 gap-y-3">
            {title}
            {tabList}
            <AwayDigestLine onNavigate={onClose} />
          </div>
          {onClose ? (
            <button
              onClick={onClose}
              aria-label={t("Close")}
              title={t("Close")}
              type="button"
              className="shrink-0 rounded-lg p-1.5 theme-muted transition-colors hover:bg-[var(--panel-soft)] hover:text-[var(--panel-fg)]"
            >
              <X size={16} strokeWidth={1.75} aria-hidden />
            </button>
          ) : null}
        </header>
      )}

      {/* Parada de emergência por chacoalhar o mouse: a aba de cliques diz na
          barra dela; a das gravações, aqui. */}
      {IS_PRO_BUILD && tab === "recordings" ? (
        <div className="shrink-0 px-6 pt-3 empty:hidden">
          <ShakeStopNotice />
        </div>
      ) : null}

      {/* As abas ficam montadas: trocar de aba não perde o que foi marcado na
          outra (contas, tecla, rascunho do ciclo). */}
      <div
        role="tabpanel"
        id="afk-mode-panel-rejoin"
        aria-labelledby="afk-mode-tab-rejoin"
        hidden={tab !== "rejoin"}
        className="min-h-0 flex-1"
      >
        <RejoinTab targetUserIds={targetUserIds} adoptRunning={adoptRunning} initialPlaceId={initialPlaceId} />
      </div>
      <div
        role="tabpanel"
        id="afk-mode-panel-clicks"
        aria-labelledby="afk-mode-tab-clicks"
        hidden={tab !== "clicks"}
        className="min-h-0 flex-1"
      >
        <ClicksTab targetUserIds={targetUserIds} onNavigate={onClose} />
      </div>
      <div
        role="tabpanel"
        id="afk-mode-panel-autoClicker"
        aria-labelledby="afk-mode-tab-autoClicker"
        hidden={tab !== "autoClicker"}
        className="min-h-0 flex-1"
      >
        <AutoClickerTab targetUserIds={targetUserIds} />
      </div>
      <div
        role="tabpanel"
        id="afk-mode-panel-recordings"
        aria-labelledby="afk-mode-tab-recordings"
        hidden={tab !== "recordings"}
        className="min-h-0 flex-1"
      >
        {RecordingsTab ? (
          <Suspense fallback={null}>
            <RecordingsTab hint={recordingsHint} />
          </Suspense>
        ) : (
          <ProLockedPage feature="recordings" />
        )}
      </div>
    </div>
  );
}
