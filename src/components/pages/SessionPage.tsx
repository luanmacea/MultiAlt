import { useTr } from "../../i18n/text";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useStore } from "../../store";
import { Activity, Bookmark, ChartColumn, History, SlidersHorizontal, WandSparkles } from "lucide-react";
import { useCurrentSessions } from "../../hooks/useCurrentSessions";
import { presetDraftFromRunning } from "../../utils/presets";
import { SessionPanel } from "../session/SessionPanel";
import { PageShell } from "./PageShell";
import { Button } from "../ui/Button";
import { ProBadge } from "../../pro/ProBadge";
import { isWindowsPlatform as runsOnWindows } from "../../utils/platform";
import { AwayDigestCard } from "../session/AwayDigest";
import { SessionSettingsTab } from "../session/SessionSettingsTab";
import { SessionPreviewGrid } from "../session/preview/SessionPreviewGrid";
import { SessionViewSwitch } from "../session/preview/SessionViewSwitch";
import { ShowMinimizedToggle } from "../session/preview/ShowMinimizedToggle";
import { SESSION_VIEW_SETTING, readSessionView } from "../session/preview/previewLayout";
import { SessionHistorySection } from "../session/SessionHistorySection";
import { DropReasonsView } from "../session/DropReasonsView";
import { ReportProblemButton } from "../dialogs/ReportProblemDialog";
import { SessionOverviewLine } from "../session/SessionOverviewLine";
import { AccountsOverTime } from "../session/AccountsOverTime";
import { useSessionTally } from "../../hooks/useSessionTally";
import {
  SESSION_TABS,
  SESSION_TAB_EVENT,
  readSessionTab,
  saveSessionTab,
  type SessionTab,
} from "../session/sessionTab";

/**
 * "Save running as preset" (ideia 81, 02/12/2026): remonta a sessão de agora num clique depois. Abre o diálogo de
 * presets já preenchido com as contas que estão no jogo com mais contas e com esse jogo; a pessoa confere e salva.
 */
function SaveRunningAsPreset() {
  const t = useTr();
  const store = useStore();
  const sessions = useCurrentSessions(true);
  return (
    <Button
      size="sm"
      variant="ghost"
      data-testid="session-save-running-preset"
      title={t("Save the accounts in game now, with their game, as a preset")}
      onClick={() => {
        const { draft, elsewhere } = presetDraftFromRunning(sessions.values());
        if (!draft) {
          store.addToast(t("No account is in a game right now."), "info");
          return;
        }
        store.openPresetsDialog(draft);
        if (elsewhere > 0) {
          store.addToast(t("{{count}} accounts in other games were left out. Save them as another preset.", { count: elsewhere }), "info");
        }
      }}
    >
      <Bookmark size={14} strokeWidth={1.8} aria-hidden="true" />
      {t("Save running as preset")}
    </Button>
  );
}

/**
 * As abas da página (pedido do dono, 14/11/2026): "Now" é o que roda agora
 * (listas, alertas e a trilha de ajustes, como sempre foi); "History" são as
 * sessões de jogo; "Drop report" é o relatório de quedas (PRO, com o selo na
 * aba; a grátis o vê borrado). History e Drop report só no Windows (é o
 * monitor de quedas que grava o histórico).
 */
export type { SessionTab };
/**
 * Página Session, o centro de quem joga com muitas contas: as listas da sessão
 * (faixa de números, Entrando, Em jogo agrupado por jogo e servidor) são a área
 * principal, e os cartões de ajuste — o que aconteceu enquanto a pessoa estava
 * fora, quem mantém as contas no jogo, gravações e teto de memória — moram numa
 * trilha (`session-rail`). A página rola inteira: as listas não têm rolagem
 * própria aqui (`contained={false}`).
 *
 * A trilha nunca deixa buraco (pedido do dono, 12/11/2026: com a janela larga
 * os cartões de alturas diferentes deixavam vãos em cima e entre eles). Quem
 * decide é a largura da página (container `session`, index.css): estreita, a
 * trilha vai para baixo das listas; larga, fica ao lado numa coluna; muito
 * larga, dois cartões por fileira. Os cartões crescem até fechar a fileira e
 * esticam até a altura do vizinho — o atalho de cada um desce para o pé.
 *
 * Janela grande (monitor 4K, pedido de 11/10/2026): as listas não têm teto de
 * largura — ocupam o que sobra, e as linhas do "Em jogo" viram colunas pela
 * largura da lista (SessionPanel, `@container/ingame`).
 *
 * Abas (14/11/2026): tudo isso é a aba "Now"; o histórico de sessões e o
 * relatório de quedas, que ficavam embaixo do "In game", viraram as abas
 * "History" e "Drop report".
 */
export function SessionPage({ active, onLeave }: { active: boolean; onLeave: () => void }) {
  const t = useTr();
  const store = useStore();
  const [savedTab, setSavedTab] = useState<SessionTab>(readSessionTab);
  // Outra tela pediu uma aba (sessionTab.ts): a página já montada troca.
  useEffect(() => {
    const onRequest = (event: Event) => {
      const next = (event as CustomEvent<SessionTab>).detail;
      if ((SESSION_TABS as readonly string[]).includes(next)) setSavedTab(next);
    };
    window.addEventListener(SESSION_TAB_EVENT, onRequest);
    return () => window.removeEventListener(SESSION_TAB_EVENT, onRequest);
  }, []);
  const isWindows = runsOnWindows(store.platformCapabilities ?? null);
  // Fora do Windows não há histórico: só a visão de agora, sem abas.
  const tab: SessionTab = isWindows ? savedTab : "now";
  // Os eventos "While you were away" moram na aba History (06/12/2026; fora do
  // Windows, sem abas, ficam na Now): olhar a aba é que os marca como vistos.
  const awayShown = active && (isWindows ? tab === "history" : true);
  const unreadAway = store.awayUnread ?? 0;
  const { markAwaySeen } = store;
  useEffect(() => {
    if (awayShown && unreadAway > 0) markAwaySeen?.();
  }, [awayShown, unreadAway, markAwaySeen]);
  // Os contadores "desde que o app abriu" começam a contar aqui, com a página escondida também:
  // o App a mantém montada (a linha de visão geral e as estatísticas do Modo AFK leem deles).
  useSessionTally();
  if (!active) return null;

  const chooseTab = (next: SessionTab) => {
    setSavedTab(next);
    saveSessionTab(next);
  };
  // Conta voltando sozinha (reconexão) enquanto a pessoa olha outra aba: um
  // ponto âmbar no "Now" avisa que há algo acontecendo lá.
  const reconnecting = (store.autoReconnect ?? []).some((e) => e.phase !== "gaveUp" && e.phase !== "stopped");
  // Modo da aba Now (06/12/2026, frente A): Simplificada (as listas), Detalhada
  // ou Compacta (preview ao vivo das janelas). Fora do Windows, sempre Simplificada.
  const view = readSessionView(store.settings?.[SESSION_VIEW_SETTING.section]?.[SESSION_VIEW_SETTING.key], isWindows);

  return (
    <PageShell
      title={t("Session")}
      description={t("What is running now: accounts joining and Roblox clients in game, grouped by game and server, with the ones that need you on top.")}
      onLeave={onLeave}
      dataTour="session-page"
      tour="session"
      toolbar={
        isWindows ? (
          <SessionTabs
            tab={tab}
            onChange={chooseTab}
            nowAlert={reconnecting && tab !== "now"}
            historyAlert={unreadAway > 0 && tab !== "history"}
          />
        ) : undefined
      }
      actions={
        <>
          {/* Report a problem (15/11/2026): a conta caiu e não voltou? Um clique
              monta o relatório para o dono. As duas builds, sem trava. */}
          <ReportProblemButton />
          <SaveRunningAsPreset />
          {/* Atalho para o Easy setup: "quantas contas este PC aguenta?" nasce aqui. */}
          <Button size="sm" variant="ghost" onClick={() => store.setActivePage("easySetup")} data-testid="session-easy-setup-link">
            <WandSparkles size={14} strokeWidth={1.8} aria-hidden="true" />
            {t("Easy setup")}
          </Button>
        </>
      }
    >
      <div className="session-shell">
        {tab === "now" && (
          <TabPanel tab="now" active={isWindows}>
            <SessionOverviewLine />
            <div data-testid="session-layout" className="session-now">
              {/* "While you were away" mora na aba History desde 06/12/2026 (pedido
                  do dono). Fora do Windows não há abas: fica aqui. */}
              {!isWindows && <AwayDigestCard />}
              {isWindows && (
                <div className="sp-toolbar">
                  <SessionViewSwitch
                    view={view}
                    onChange={(next) =>
                      void store.updateSetting(SESSION_VIEW_SETTING.section, SESSION_VIEW_SETTING.key, next)
                    }
                  />
                  {/* Só os modos com tela têm o que mostrar minimizado. */}
                  {view !== "simplified" && <ShowMinimizedToggle />}
                </div>
              )}
              <div data-testid="session-lists" className="min-w-0">
                {view === "simplified" ? (
                  <SessionPanel showStats contained={false} dashboard />
                ) : (
                  <div className="flex flex-col gap-3">
                    <SessionPreviewGrid view={view} />
                    {/* A fila, quem precisa de atenção e os fechados continuam; a lista
                        "In game" é a própria grade. */}
                    <SessionPanel showStats contained={false} hideInGameList />
                  </div>
                )}
              </div>
              {/* Fora do Windows não há abas: os ajustes ficam embaixo das listas. */}
              {!isWindows && <SessionSettingsTab isWindows={false} />}
            </div>
          </TabPanel>
        )}

        {/* Histórico das sessões de jogo: PRO vê todas com o detalhe de cada
            conta; a grátis, a última. */}
        {tab === "history" && (
          <TabPanel tab="history" active>
            {/* O que aconteceu enquanto ninguém olhava (quedas, reconexões,
                falhas do Modo AFK): antes um cartão na aba Now. */}
            <div className="mb-4">
              <AwayDigestCard />
            </div>
            <AccountsOverTime />
            <SessionHistorySection />
          </TabPanel>
        )}

        {tab === "drops" && (
          <TabPanel tab="drops" active>
            <DropReasonsView />
          </TabPanel>
        )}

        {/* Session settings (06/12/2026): reconectar, memória, CPU, gravações,
            desempenho e o preview das minimizadas. Tudo continua também em Settings. */}
        {tab === "settings" && (
          <TabPanel tab="settings" active>
            <SessionSettingsTab isWindows={isWindows} />
          </TabPanel>
        )}
      </div>
    </PageShell>
  );
}

function tabId(tab: SessionTab) {
  return `session-tab-${tab}`;
}

/**
 * A faixa de abas (o mesmo desenho das abas da página Avatars): setas, Home e
 * End andam entre elas e já mostram a aba (ativação automática); só a aba
 * atual entra no Tab.
 */
function SessionTabs({
  tab,
  onChange,
  nowAlert,
  historyAlert = false,
}: {
  tab: SessionTab;
  onChange: (tab: SessionTab) => void;
  nowAlert: boolean;
  /** Evento novo do "While you were away" ainda não visto (ele mora na aba History). */
  historyAlert?: boolean;
}) {
  const t = useTr();
  const refs = useRef(new Map<SessionTab, HTMLButtonElement>());
  const labels: Record<SessionTab, string> = {
    now: t("Now"),
    history: t("History"),
    drops: t("Drop report"),
    settings: t("Session settings"),
  };
  const icons: Record<SessionTab, ReactNode> = {
    now: <Activity size={14} strokeWidth={1.75} />,
    history: <History size={14} strokeWidth={1.75} />,
    drops: <ChartColumn size={14} strokeWidth={1.75} />,
    settings: <SlidersHorizontal size={14} strokeWidth={1.75} />,
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = SESSION_TABS.indexOf(tab);
    const next =
      event.key === "ArrowRight"
        ? SESSION_TABS[(index + 1) % SESSION_TABS.length]
        : event.key === "ArrowLeft"
          ? SESSION_TABS[(index - 1 + SESSION_TABS.length) % SESSION_TABS.length]
          : event.key === "Home"
            ? SESSION_TABS[0]
            : event.key === "End"
              ? SESSION_TABS[SESSION_TABS.length - 1]
              : null;
    if (!next) return;
    event.preventDefault();
    onChange(next);
    refs.current.get(next)?.focus();
  };

  return (
    <div role="tablist" aria-label={t("Session views")} className="session-tabs" onKeyDown={onKeyDown}>
      {SESSION_TABS.map((id) => {
        const selected = tab === id;
        return (
          <button
            key={id}
            ref={(el) => {
              if (el) refs.current.set(id, el);
              else refs.current.delete(id);
            }}
            type="button"
            role="tab"
            id={tabId(id)}
            aria-selected={selected}
            aria-controls={`${tabId(id)}-panel`}
            tabIndex={selected ? 0 : -1}
            data-tour={`session-tab-${id}`}
            onClick={() => onChange(id)}
            className="session-tab"
          >
            <span aria-hidden="true" className="session-tab-icon">
              {icons[id]}
            </span>
            {labels[id]}
            {/* O relatório de quedas é PRO (`drop_report`): o selo nas duas builds. */}
            {id === "drops" && <ProBadge feature="drop_report" />}
            {id === "history" && historyAlert && (
              <span data-testid="session-tab-history-alert" className="session-tab-alert" title={t("While you were away")}>
                <span className="sr-only">{t("While you were away")}</span>
              </span>
            )}
            {id === "now" && nowAlert && (
              <span data-testid="session-tab-now-alert" className="session-tab-alert" title={t("Reconnecting")}>
                <span className="sr-only">{t("Reconnecting")}</span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** O painel de uma aba; fora do Windows (sem abas) é só o conteúdo. */
function TabPanel({ tab, active, children }: { tab: SessionTab; active: boolean; children: ReactNode }) {
  if (!active) return <>{children}</>;
  return (
    <div role="tabpanel" id={`${tabId(tab)}-panel`} aria-labelledby={tabId(tab)}>
      {children}
    </div>
  );
}
