// Uma conta na grade do preview da Sessão (06/12/2026, frente A).
//
// A área da janela (`data-preview-frame`) é onde o DWM desenha a miniatura ao
// vivo, por cima do WebView. Por isso ela **nunca** recebe transform/scale (o
// DWM não acompanha transformação CSS): o hover mexe só na borda e na faixa do
// nome. Por baixo fica a foto (`snapshot`) — é o que aparece quando a célula
// congela — ou o avatar, se nunca houve foto.
import { useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../../../store";
import { useTr } from "../../../i18n/text";
import { useGameIdentity } from "../../../hooks/useGameIdentity";
import { accountLabel } from "../../../utils/accountName";
import { runningStatus, type RunningStatus } from "../../../utils/sessionGroups";
import { usageText } from "../../accounts/AccountUsage";
import { AccountAvatar } from "../../accounts/AccountAvatar";
import { Tooltip } from "../../ui/Tooltip";
import { RowActionsMenu } from "../RowActionsMenu";
import { OptimizationsBadge } from "../OptimizationsBadge";
import type { Account, CurrentSession } from "../../../types";
import type { PreviewCellState } from "./useSessionPreview";

type Translate = ReturnType<typeof useTr>;

const DOT: Record<RunningStatus, string> = {
  playing: "bg-[var(--status-ingame,#23a55a)]",
  reconnecting: "bg-amber-400",
  notResponding: "bg-amber-400",
  dropped: "bg-red-400",
  humanCheck: "bg-amber-400",
  waiting: "bg-[var(--ink-dim)]",
  unknown: "bg-[var(--ink-dim)]",
};

function statusText(status: RunningStatus, t: Translate): string {
  switch (status) {
    case "playing":
      return t("Playing");
    case "reconnecting":
      return t("Reconnecting");
    case "notResponding":
      return t("Not responding");
    case "dropped":
      return t("Disconnected");
    case "humanCheck":
      return t("Waiting for the Roblox check");
    case "waiting":
      return t("Not in a game yet");
    case "unknown":
      return t("Open");
  }
}

function GameName({ placeId, userId }: { placeId: number; userId: number }) {
  const t = useTr();
  const identity = useGameIdentity(placeId, userId);
  return <>{identity?.name ?? t("Place {{placeId}}", { placeId })}</>;
}

export function PreviewCell({
  account,
  view,
  state,
  session,
  frameRef,
}: {
  account: Account;
  view: "detailed" | "compact";
  state: PreviewCellState | undefined;
  session: CurrentSession | undefined;
  frameRef: Ref<HTMLButtonElement>;
}) {
  const t = useTr();
  const store = useStore();
  const language = useTranslation().i18n.language;
  const [armed, setArmed] = useState(false);
  const userId = account.UserID;
  const name = accountLabel(account, store, userId);
  const health = store.clientHealth?.get(userId);
  const status = runningStatus(session, health, false);
  const usage = store.clientUsage?.get(userId);
  const usageLine = usage
    ? t("CPU {{cpu}} · RAM {{ram}}", { cpu: usageText(usage, "cpu", language), ram: usageText(usage, "ram", language) })
    : "";
  // Rodapé detalhado: RAM antes de CPU, e a linha existe mesmo sem leitura ainda (traços).
  const ramCpuLine = t("RAM {{ram}} · CPU {{cpu}}", {
    ram: usageText(usage, "ram", language),
    cpu: usageText(usage, "cpu", language),
  });
  const game = session ? <GameName placeId={session.placeId} userId={userId} /> : null;
  const mode = state?.mode ?? "frozen";
  const snapshot = state?.snapshot ?? null;
  const minimized = state?.minimized ?? false;

  const dot = (
    <span aria-hidden="true" className={`sp-dot h-1.5 w-1.5 shrink-0 rounded-full ${DOT[status]}`} data-status={status} />
  );

  const frame = (
    <button
      ref={frameRef}
      type="button"
      data-preview-frame
      data-mode={mode}
      data-minimized={minimized ? "true" : "false"}
      data-testid={`session-preview-frame-${userId}`}
      aria-label={t("Show {{name}}'s Roblox window", { name })}
      onClick={() => void store.focusRobloxClient(userId).catch(() => {})}
      className="sp-frame"
    >
      {snapshot ? (
        <img data-snapshot src={snapshot} alt="" aria-hidden="true" className="sp-shot" draggable={false} />
      ) : (
        <span data-preview-avatar className="sp-placeholder">
          <AccountAvatar account={account} size="card" />
        </span>
      )}
      {minimized && (
        <span data-testid={`session-preview-minimized-${userId}`} className="sp-minimized">
          {t("Minimized")}
        </span>
      )}
    </button>
  );

  if (view === "compact") {
    return (
      <li data-testid={`session-preview-cell-${userId}`} data-view="compact" className="sp-cell">
        {frame}
        <Tooltip
          content={
            <span className="flex flex-col gap-0.5">
              <span>{statusText(status, t)}</span>
              {game && <span>{game}</span>}
              {usageLine && <span className="tabular-nums">{usageLine}</span>}
            </span>
          }
        >
          <span className="sp-label">
            {dot}
            <span className="truncate">{name}</span>
          </span>
        </Tooltip>
      </li>
    );
  }

  return (
    <li data-testid={`session-preview-cell-${userId}`} data-view="detailed" className="sp-cell">
      {frame}
      <div className="sp-label sp-label-detailed">
        <div data-testid="sp-line-name" className="sp-line">
          {dot}
          <span className="sp-name truncate" title={name}>
            {name}
          </span>
          {game && <span className="sp-game truncate">{game}</span>}
          <span className="ms-auto inline-flex shrink-0 items-center">
            <RowActionsMenu
              name={name}
              closeArmed={armed}
              onFocusClient={() => void store.focusRobloxClient(userId).catch(() => {})}
              onArmClose={() => setArmed(true)}
              onConfirmClose={() => {
                setArmed(false);
                void store.closeRobloxClients([userId]).catch(() => {});
              }}
              onDismiss={() => setArmed(false)}
            />
          </span>
        </div>
        <div data-testid="sp-line-usage" className="sp-line sp-usage tabular-nums">
          {ramCpuLine}
        </div>
        <div data-testid="sp-line-optimizations" className="sp-line">
          <OptimizationsBadge userId={userId} variant="text" />
        </div>
      </div>
    </li>
  );
}
