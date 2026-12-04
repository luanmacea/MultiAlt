import { useTr } from "../../i18n/text";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useStore } from "../../store";
import { Activity, Bookmark, ChartColumn, History, Keyboard, WandSparkles } from "lucide-react";
import { useCurrentSessions } from "../../hooks/useCurrentSessions";
import { presetDraftFromRunning } from "../../utils/presets";
import { SessionPanel } from "../session/SessionPanel";
import { PageShell } from "./PageShell";
import { Toggle } from "../ui/Toggle";
import { Button } from "../ui/Button";
type MemoryDefaultSelect = any; const MemoryDefaultSelect: any = undefined;
import { MEMORY_LIMIT_SETTING, memoryLimitChoice } from "../../utils/memoryLimit";
import { reconnectChoice } from "../../utils/autoReconnect";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProLockedRow } from "../../pro/ProLockedRow";
import { ProLabel } from "../../pro/ProLabel";
import { ProBadge } from "../../pro/ProBadge";
import { ProLockedSetting } from "../../pro/ProLockedSetting";
import { isWindowsPlatform as runsOnWindows } from "../../utils/platform";
type RecordingsSummaryCard = any; const RecordingsSummaryCard: any = undefined;
import { AwayDigestCard } from "../session/AwayDigest";
type CpuControlCard = any; const CpuControlCard: any = undefined;
import { SessionHistorySection } from "../session/SessionHistorySection";
import { DropReasonsView } from "../session/DropReasonsView";
import { ReportProblemButton } from "../dialogs/ReportProblemDialog";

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
export type SessionTab = "now" | "history" | "drops";
const SESSION_TABS: readonly SessionTab[] = ["now", "history", "drops"];
/** A aba fica lembrada enquanto o app está aberto (sessionStorage), não para sempre. */
const TAB_KEY = "multialt.session.tab";

function readTab(): SessionTab {
  try {
    const saved = sessionStorage.getItem(TAB_KEY);
    return (SESSION_TABS as readonly string[]).includes(saved ?? "") ? (saved as SessionTab) : "now";
  } catch {
    return "now";
  }
}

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
  const [savedTab, setSavedTab] = useState<SessionTab>(readTab);
  if (!active) return null;

  const isWindows = runsOnWindows(store.platformCapabilities ?? null);
  // Fora do Windows não há histórico: só a visão de agora, sem abas.
  const tab: SessionTab = isWindows ? savedTab : "now";
  const chooseTab = (next: SessionTab) => {
    setSavedTab(next);
    try {
      sessionStorage.setItem(TAB_KEY, next);
    } catch {
      // sem sessionStorage: só não lembra
    }
  };
  // Conta voltando sozinha (reconexão) enquanto a pessoa olha outra aba: um
  // ponto âmbar no "Now" avisa que há algo acontecendo lá.
  const reconnecting = (store.autoReconnect ?? []).some((e) => e.phase !== "gaveUp" && e.phase !== "stopped");
  // Teto de memória: PRO (13/11/2026), e só com a feature `memory-trim` no
  // binário (vem pelo `pro`).
  const memoryTrim = isWindows && store.platformCapabilities?.supportsMemoryTrim === true;

  return (
    <PageShell
      title={t("Session")}
      description={t("What is running now: accounts joining and Roblox clients in game, grouped by game and server, with the ones that need you on top.")}
      onLeave={onLeave}
      dataTour="session-page"
      tour="session"
      toolbar={
        isWindows ? <SessionTabs tab={tab} onChange={chooseTab} nowAlert={reconnecting && tab !== "now"} /> : undefined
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
            <div data-testid="session-layout" className="session-layout">
              <div data-testid="session-lists" className="min-w-0">
                <SessionPanel showStats contained={false} />
              </div>

              <aside aria-label={t("Session settings")} data-tour="session-summary" className="session-rail">
                {/* "While you were away": o que aconteceu enquanto ninguém olhava
                    (quedas, reconexões, falhas do Modo AFK). Primeiro da trilha:
                    é o que quem volta ao PC procura. */}
                <AwayDigestCard />

                <KeepInGameCard isWindows={isWindows} />

                {/* Gravações: quando tocam (Modo AFK, depois da reconexão), à vista
                    sem ir até a aba Recordings. Gravação é só Windows. */}
                {IS_PRO_BUILD && isWindows && <RecordingsSummaryCard />}

                {/* Teto de memória: PRO. Na build grátis, o cartão travado. */}
                {IS_PRO_BUILD
                  ? memoryTrim && <MemoryLimitCard />
                  : isWindows && (
                      <section className="session-card" data-testid="session-memory-limit-locked">
                        <ProLockedRow feature="memory_limit" />
                      </section>
                    )}

                {/* Controle de CPU (prioridade por peso, teto em núcleos): PRO,
                    Windows (Job do Windows). Na build grátis, o cartão travado. */}
                {isWindows &&
                  (IS_PRO_BUILD ? (
                    <CpuControlCard />
                  ) : (
                    <section className="session-card" data-testid="session-cpu-control-locked">
                      <ProLockedRow feature="cpu_control" />
                    </section>
                  ))}
              </aside>
            </div>
          </TabPanel>
        )}

        {/* Histórico das sessões de jogo: PRO vê todas com o detalhe de cada
            conta; a grátis, a última. */}
        {tab === "history" && (
          <TabPanel tab="history" active>
            <SessionHistorySection />
          </TabPanel>
        )}

        {tab === "drops" && (
          <TabPanel tab="drops" active>
            <DropReasonsView />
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
}: {
  tab: SessionTab;
  onChange: (tab: SessionTab) => void;
  nowAlert: boolean;
}) {
  const t = useTr();
  const refs = useRef(new Map<SessionTab, HTMLButtonElement>());
  const labels: Record<SessionTab, string> = { now: t("Now"), history: t("History"), drops: t("Drop report") };
  const icons: Record<SessionTab, ReactNode> = {
    now: <Activity size={14} strokeWidth={1.75} />,
    history: <History size={14} strokeWidth={1.75} />,
    drops: <ChartColumn size={14} strokeWidth={1.75} />,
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
            data-tour={tabId(id)}
            onClick={() => onChange(id)}
            className="session-tab"
          >
            <span aria-hidden="true" className="session-tab-icon">
              {icons[id]}
            </span>
            {labels[id]}
            {/* O relatório de quedas é PRO (`drop_report`): o selo nas duas builds. */}
            {id === "drops" && <ProBadge feature="drop_report" />}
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

/**
 * Quem mantém as contas no jogo agora (Auto Rejoin, Modo AFK, reconexão) e o
 * padrão de reconexão de todas as contas (`General.AutoReconnect` — o único
 * interruptor dele; Settings › Keep in game só leva até aqui). Cada conta muda
 * o seu na lista "Em jogo" (SessionPanel).
 */
function KeepInGameCard({ isWindows }: { isWindows: boolean }) {
  const t = useTr();
  const store = useStore();
  const reconnectDefault = store.settings?.General?.AutoReconnect === "true";
  const bottingOn = store.bottingStatus?.active === true;
  const afkOn = store.afkStatus?.active === true;
  // Reconexão automática em andamento (commands/reconnect.rs).
  const reconnecting = (store.autoReconnect ?? []).filter(
    (entry) => entry.phase !== "gaveUp" && entry.phase !== "stopped"
  ).length;
  // Singular à parte, como o resto do app ("1 account" / "{{count}} accounts"):
  // o catálogo não usa o plural do i18next (chave = frase em inglês).
  // Contas em jogo que a reconexão vigia (o padrão ou a escolha da própria
  // conta, a regra do chip da linha): elas também ficam no jogo. Só no PRO,
  // onde a reconexão existe (E2E de 15/11/2026).
  const watching = IS_PRO_BUILD
    ? store.accounts.filter(
        (a) => store.launchedByProgram.has(a.UserID) && reconnectChoice(a.Fields, reconnectDefault, false).effective
      ).length
    : 0;
  const rejoinCount = store.bottingStatus?.userIds.length ?? 0;
  const afkCount = store.afkStatus?.accounts.length ?? 0;
  const keepAliveText = bottingOn
    ? rejoinCount === 1
      ? t("Auto Rejoin is running for 1 account.")
      : t("Auto Rejoin is running for {{count}} accounts.", { count: rejoinCount })
    : afkOn
      ? afkCount === 1
        ? t("AFK Mode is on for 1 account.")
        : t("AFK Mode is on for {{count}} accounts.", { count: afkCount })
      : reconnecting === 1
        ? t("Auto-reconnect is bringing back 1 account.")
        : reconnecting > 1
          ? t("Auto-reconnect is bringing back {{count}} accounts.", { count: reconnecting })
          : watching === 1
            ? t("Auto-reconnect is watching 1 account.")
            : watching > 1
              ? t("Auto-reconnect is watching {{count}} accounts.", { count: watching })
              : t("Nothing is keeping accounts in game right now.");
  const keeping = bottingOn || afkOn || reconnecting > 0 || watching > 0;

  return (
    <section className="session-card">
      <div className="session-card-head">
        <span
          aria-hidden="true"
          className="ui-dot"
          style={{ ["--dot" as string]: keeping ? "var(--status-ingame)" : "var(--status-idle)" }}
        />
        <h2 className="session-card-title">{t("Keep accounts in game")}</h2>
      </div>
      <p className="session-card-text">{keepAliveText}</p>
      {isWindows && (
        <div className="session-card-body -mx-2">
          {/* PRO (`auto_reconnect`, 14/11/2026): na grátis, a opção travada no
              lugar; o padrão gravado fica como está. */}
          {IS_PRO_BUILD ? (
            <Toggle
              proFeature="auto_reconnect"
              checked={reconnectDefault}
              onChange={(v) => void store.updateSetting("General", "AutoReconnect", v ? "true" : "false")}
              label="Reconnect accounts that drop"
              description="Reopens an account in the same game after a lost connection, a kick or a crash. Only windows MultiAlt opened, never ones opened from the website. Each account can change this in its row of the In game list."
            />
          ) : (
            <ProLockedSetting
              feature="auto_reconnect"
              label="Reconnect accounts that drop"
              description="Reopens an account in the same game after a lost connection, a kick or a crash. Only windows MultiAlt opened, never ones opened from the website. Each account can change this in its row of the In game list."
            />
          )}
        </div>
      )}
      <div className="session-card-foot">
        <Button size="sm" onClick={() => store.setActivePage("afk")}>
          <Keyboard size={14} strokeWidth={1.8} aria-hidden="true" />
          {t("Open AFK Mode")}
        </Button>
      </div>
    </section>
  );
}

/**
 * O mesmo `Optimization.MemoryLimit` de Settings › Optimization, para todos os
 * clientes; cada conta muda o seu na lista "Em jogo" (SessionPanel).
 */
function MemoryLimitCard() {
  const t = useTr();
  const store = useStore();
  const memoryDefaultMb = memoryLimitChoice(
    undefined,
    store.settings?.[MEMORY_LIMIT_SETTING.section]?.[MEMORY_LIMIT_SETTING.key]
  ).defaultMb;

  return (
    <section className="session-card">
      <div className="session-card-head">
        <h2 className="session-card-title">
          <ProLabel code="memory_limit">{t("Memory limit")}</ProLabel>
        </h2>
      </div>
      <p className="session-card-text">
        {t(
          "A client over this limit: MultiAlt asks Windows to free its memory first. Only windows MultiAlt opened; each account can change it in the In game list."
        )}
      </p>
      <div className="session-card-body">
        <MemoryDefaultSelect
          valueMb={memoryDefaultMb}
          onChange={(mb: any) =>
            void store.updateSetting(MEMORY_LIMIT_SETTING.section, MEMORY_LIMIT_SETTING.key, String(mb))
          }
        />
      </div>
      <div className="mt-2 -mx-1">
        <Toggle
          checked={store.settings?.Optimization?.CloseOverMemoryLimit === "true"}
          onChange={(v) => void store.updateSetting("Optimization", "CloseOverMemoryLimit", v ? "true" : "false")}
          label="Close a client that stays over its limit"
          description="If a client is still over its limit a minute after MultiAlt freed its memory, it is closed. Only that client, only windows MultiAlt opened. Off: MultiAlt only frees memory and never closes."
        />
      </div>
    </section>
  );
}
