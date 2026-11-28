import { useId } from "react";
import { GameBadge } from "../ui/GameBadge";
import { BAR_ACTION, BAR_DANGER_ACTION, ModeStatusBar, StatusChip, TURN_ON_ACTION } from "./ModeStatusBar";
import { AfkShell, PanelRow, PanelTitle } from "./AfkShell";
import { AccountsCard, CloseRobloxAlert, ServerCard, TimingCard } from "./rejoin/RejoinConfig";
import { LiveList } from "./rejoin/RejoinLive";
import { formatCountdown, formatDueTime } from "./rejoin/rejoinShared";
import { useRejoinController, type RejoinTabOptions, type RejoinController } from "./rejoin/useRejoinController";
import { formatAfkIntervalSeconds } from "./afkInterval";

/**
 * Aba Auto Rejoin do Modo AFK: o ciclo que fecha e reabre o cliente das contas
 * de tempo em tempo.
 *
 * Parado: marca as contas (as que têm cliente aberto, como nos cliques AFK) nos
 * cartões do centro e escolhe, no painel da direita, para onde rejogam — onde
 * já estão (padrão) ou um jogo dos Favoritos — e o tempo. Rodando: a lista ao
 * vivo no centro, as contas abertas fora do ciclo para acrescentar, e o painel
 * só mostra o ciclo (para mudar, desliga).
 *
 * A barra de estado fica fora da área que rola — ligar e parar estão sempre à
 * vista. Quem decide o layout é a largura do **contêiner** (a casca do Modo
 * AFK), não a da janela: a mesma tela vai num modal e numa página.
 */
export function RejoinTab(props: RejoinTabOptions) {
  const ctl = useRejoinController(props);
  const { t, status, running } = ctl;
  const reasonId = useId();

  const gameFact = (g: typeof ctl.game) =>
    g?.name || g?.iconUrl ? (
      <GameBadge key="game" name={g?.name ?? null} iconUrl={g?.iconUrl ?? null} placeId={g?.placeId} />
    ) : null;

  const facts = running
    ? [
        (status?.userIds?.length ?? 0) === 1
          ? t("1 account in the cycle")
          : t("{{count}} accounts in the cycle", { count: status?.userIds?.length ?? 0 }),
        ctl.nextRejoinAtMs !== null
          ? t("Next rejoin in {{time}}", {
              time:
                formatCountdown(ctl.nextRejoinAtMs, ctl.nowMs) === "due"
                  ? t("due")
                  : formatCountdown(ctl.nextRejoinAtMs, ctl.nowMs),
            })
          : null,
        gameFact(ctl.runningGame),
      ]
    : [
        // A mesma frase que a aba tinha embaixo do nome (como a dos cliques AFK).
        t("Closes and reopens alt clients on a timer"),
        ctl.picked.length === 1
          ? t("1 account selected")
          : t("{{count}} accounts selected", { count: ctl.picked.length }),
        gameFact(ctl.game),
      ];

  // A receita do ciclo em fichas, como nos cliques AFK.
  const every = formatAfkIntervalSeconds(ctl.intervalMinutes * 60);
  const chips = [
    <StatusChip key="every">
      {ctl.intervalRandom && ctl.intervalMaxMinutes > ctl.intervalMinutes
        ? t("every {{interval}}, up to {{max}}", {
            interval: every,
            max: formatAfkIntervalSeconds(ctl.intervalMaxMinutes * 60),
          })
        : t("every {{interval}}", { interval: every })}
    </StatusChip>,
    <StatusChip key="delay">
      {t("{{time}} between launches", { time: formatAfkIntervalSeconds(ctl.launchDelaySeconds) })}
    </StatusChip>,
  ];

  const blocker = !running && !ctl.actionButtonsLocked ? ctl.startBlocker : null;
  const message = ctl.startError && !ctl.showCloseRobloxAction ? { text: ctl.startError, tone: "error" as const } : null;

  const actions = running ? (
    <>
      {ctl.missingFromSession.length > 0 ? (
        <button onClick={() => void ctl.handleAddToSession()} disabled={ctl.actionButtonsLocked} className={TURN_ON_ACTION}>
          {t("Add to Auto Rejoin ({{count}})", { count: ctl.missingFromSession.length })}
        </button>
      ) : null}
      <button onClick={ctl.handleStop} disabled={ctl.actionButtonsLocked} className={BAR_ACTION}>
        {t("Turn off Auto Rejoin")}
      </button>
      <button onClick={() => void ctl.handleStopAndClose()} disabled={ctl.actionButtonsLocked} className={BAR_DANGER_ACTION}>
        {t("Stop + Close Clients")}
      </button>
    </>
  ) : (
    <button
      onClick={() => void ctl.handleStart()}
      disabled={!ctl.canStart}
      aria-describedby={blocker ? reasonId : undefined}
      className={TURN_ON_ACTION}
    >
      {t("Turn on Auto Rejoin")}
    </button>
  );

  // Rodando, a grade para marcar mostra só quem está fora do ciclo.
  const outsideSession = ctl.candidates.filter((a) => !ctl.sessionSet.has(a.UserID));

  return (
    <AfkShell
      bar={
        <ModeStatusBar
          testId="rejoin-status"
          dataTour="afk-rejoin-start"
          running={running}
          title={running ? t("Auto Rejoin is running") : t("Auto Rejoin is stopped")}
          facts={facts}
          chips={running ? [] : chips}
          actions={actions}
          reason={blocker ? { id: reasonId, text: blocker } : null}
          message={message}
        />
      }
      panel={running ? <CyclePanel ctl={ctl} /> : <SettingsPanel ctl={ctl} />}
      panelLabel={running ? t("This cycle") : t("Settings")}
      scrollRef={ctl.contentRef}
      scrollTestId="rejoin-scroll"
    >
      {/* Quem rola é este contêiner, em qualquer largura: nada aqui dentro
          limita a altura (a 900x560 uma lista com altura própria ficava com
          0 px). */}
      <div className="flex flex-col gap-4">
        <CloseRobloxAlert ctl={ctl} />
        {running ? (
          <>
            <LiveList ctl={ctl} />
            {outsideSession.length > 0 ? (
              <AccountsCard ctl={ctl} accounts={outsideSession} title={t("Other open clients")} />
            ) : null}
          </>
        ) : (
          <AccountsCard ctl={ctl} accounts={ctl.candidates} title={t("Accounts")} />
        )}
      </div>
    </AfkShell>
  );
}

function SettingsPanel({ ctl }: { ctl: RejoinController }) {
  const { t } = ctl;
  return (
    <>
      <PanelTitle>{t("Settings")}</PanelTitle>
      <ServerCard ctl={ctl} />
      <TimingCard ctl={ctl} />
    </>
  );
}

/** Rodando: o ciclo como está, só leitura. Para mudar, desliga. */
function CyclePanel({ ctl }: { ctl: RejoinController }) {
  const { t } = ctl;
  const game = ctl.runningGame;
  const every = formatAfkIntervalSeconds(ctl.intervalMinutes * 60);
  return (
    <>
      <PanelTitle>{t("This cycle")}</PanelTitle>
      <div className="mt-2">
        <PanelRow
          label={t("Game")}
          control={
            game?.name || game?.iconUrl ? (
              <GameBadge name={game?.name ?? null} iconUrl={game?.iconUrl ?? null} placeId={game?.placeId} className="text-[12px]" />
            ) : ctl.status?.placeId ? (
              <span className="font-mono text-[12px]">{t("Place {{id}}", { id: String(ctl.status.placeId) })}</span>
            ) : (
              <span className="afk-unit">--</span>
            )
          }
        />
        <PanelRow
          label={t("Rejoin every")}
          control={
            <span className="text-[12.5px] tabular-nums">
              {ctl.intervalRandom && ctl.intervalMaxMinutes > ctl.intervalMinutes
                ? t("every {{interval}}, up to {{max}}", {
                    interval: every,
                    max: formatAfkIntervalSeconds(ctl.intervalMaxMinutes * 60),
                  })
                : every}
            </span>
          }
        />
        <PanelRow
          label={t("Time between launches")}
          control={<span className="text-[12.5px] tabular-nums">{formatAfkIntervalSeconds(ctl.launchDelaySeconds)}</span>}
        />
        {ctl.nextRejoinAtMs !== null ? (
          <PanelRow
            label={t("Next rejoin in {{time}}", {
              time:
                formatCountdown(ctl.nextRejoinAtMs, ctl.nowMs) === "due"
                  ? t("due")
                  : formatCountdown(ctl.nextRejoinAtMs, ctl.nowMs),
            })}
            control={<span className="font-mono text-[12px] tabular-nums">{formatDueTime(ctl.nextRejoinAtMs)}</span>}
          />
        ) : null}
      </div>
      <p className="afk-row-hint">{t("Turn off Auto Rejoin to change these.")}</p>
    </>
  );
}
