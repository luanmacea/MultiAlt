import { LogOut, RotateCcw, RotateCw, SquareStop, X } from "lucide-react";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { accountLabel } from "../../utils/accountName";
import { awayEventTime } from "../../utils/awayDigest";
import { autoReconnectLabel, autoReconnectTag } from "../../utils/autoReconnect";
import { clientHealthTag } from "../../utils/clientHealth";
import { closedReasonLabel, isPendingInQueue, rejoinLaunchTarget } from "../../utils/closedClients";
import { useGameIdentity } from "../../hooks/useGameIdentity";
import { RowAvatar, RowTag } from "./SessionRowParts";
import type { AutoReconnectEntry, ClosedClient } from "../../types";

/**
 * "Left the game" (07/12/2026): as contas sem cliente aberto que ainda pedem
 * algo — a reconexão sem cliente (espera, desistiu, parou) e o cliente que
 * fechou no meio do jogo (commands/closed_clients.rs). Antes eram duas caixas
 * ("Reconnecting" e "Closed"), cada linha com duas frases; o dono achou
 * poluído. Agora uma seção só, uma linha por conta no desenho da lista "In
 * game": foto e nome, a etiqueta curta (a frase inteira no tooltip), o jogo, a
 * hora em que fechou, a ação que traz de volta (Try now / Try again / Rejoin), Stop e o "×".
 *
 * Fica nas três vistas da aba Now (na Detalhada e na Compacta não há linhas
 * "In game" para recebê-las). Uma conta, uma linha: quem está na reconexão não
 * aparece de novo como "fechou" (`closedHidden`).
 */
export type ReconnectAction = "retry" | "stop" | "dismiss";

export function LeftGameSection({
  reconnecting,
  closedHidden,
  now,
  busyIds,
  turnedOff,
  onReconnectAction,
  contained,
}: {
  /** Reconexões de contas sem cliente aberto (já sem as dispensadas). */
  reconnecting: AutoReconnectEntry[];
  /** Contas que não entram como "fechou" (em jogo ou na reconexão). */
  closedHidden: ReadonlySet<number>;
  now: number;
  busyIds: ReadonlySet<number>;
  /** A reconexão da conta foi desligada (para depois da tentativa em curso). */
  turnedOff: (userId: number) => boolean;
  onReconnectAction: (entry: AutoReconnectEntry, action: ReconnectAction) => void;
  contained: boolean;
}) {
  const t = useTr();
  const store = useStore();
  const order = new Map(store.accounts.map((account, index) => [account.UserID, index] as const));
  const closed = [...(store.closedClients?.values() ?? [])]
    .filter((entry) => !closedHidden.has(entry.userId))
    .sort((a, b) => (order.get(a.userId) ?? Infinity) - (order.get(b.userId) ?? Infinity) || a.userId - b.userId);
  const total = reconnecting.length + closed.length;
  if (total === 0) return null;

  return (
    <section data-testid="left-game-panel" className="session-box">
      <header className="sess-head">
        <h2 className="sess-title">
          <LogOut size={13} strokeWidth={1.75} aria-hidden="true" />
          {t("Left the game")}
        </h2>
        <span className="sess-count">{total}</span>
      </header>
      <ul className={`sx-off-list ${contained ? "max-h-48 overflow-y-auto" : ""}`}>
        {reconnecting.map((entry) => (
          <ReconnectLine
            key={`r-${entry.userId}`}
            entry={entry}
            now={now}
            busy={busyIds.has(entry.userId)}
            turnedOff={turnedOff(entry.userId)}
            onAction={(action) => onReconnectAction(entry, action)}
          />
        ))}
        {closed.map((entry) => (
          <ClosedLine key={`c-${entry.userId}`} entry={entry} />
        ))}
      </ul>
    </section>
  );
}

function GameName({ placeId, userId }: { placeId: number | null; userId: number }) {
  const t = useTr();
  const identity = useGameIdentity(placeId, userId);
  if (!placeId) return <span className="sx-dim" aria-hidden="true">—</span>;
  const name = identity?.name ?? t("Place {{placeId}}", { placeId });
  return (
    <span className="truncate" title={name}>
      {name}
    </span>
  );
}

function ReconnectLine({
  entry,
  now,
  busy,
  turnedOff,
  onAction,
}: {
  entry: AutoReconnectEntry;
  now: number;
  busy: boolean;
  turnedOff: boolean;
  onAction: (action: ReconnectAction) => void;
}) {
  const t = useTr();
  const store = useStore();
  const account = store.accounts.find((a) => a.UserID === entry.userId);
  const name = accountLabel(account, store, entry.userId);
  const info = autoReconnectLabel(entry, now, t);
  const tag = autoReconnectTag(entry, now, t, turnedOff);
  const pending = info.tone === "pending";
  // O jogo de onde caiu: a reconexão volta para o mesmo, e o "fechou" sabe qual.
  const placeId = store.closedClients?.get(entry.userId)?.placeId ?? null;
  return (
    <li
      data-testid={`session-reconnect-${entry.userId}`}
      data-phase={entry.phase}
      aria-busy={busy || undefined}
      className="sx-off-row"
    >
      <span className="sx-off-who">
        <RowAvatar account={account} />
        <span className="sx-name truncate">{name}</span>
      </span>
      <span className="sx-off-state">
        <RowTag
          label={tag.label}
          full={tag.full}
          tone={tag.tone}
          attempt={tag.attempt}
          timer={entry.phase === "waiting"}
          icon={<RotateCw size={11} strokeWidth={1.75} aria-hidden="true" />}
          testId={`session-reconnect-tag-${entry.userId}`}
        />
      </span>
      <span className="sx-off-where">
        <GameName placeId={placeId} userId={entry.userId} />
      </span>
      <span className="sx-off-time" />
      <span className="sx-off-actions">
        {(info.canTryNow || info.canTryAgain) && (
          <button
            type="button"
            onClick={() => onAction("retry")}
            disabled={busy}
            title={t("Reopen this account now, in the same game")}
            className="sx-off-btn"
          >
            <RotateCw size={12} strokeWidth={1.6} aria-hidden="true" className={busy ? "animate-spin" : undefined} />
            {info.canTryNow ? t("Try now") : t("Try again")}
          </button>
        )}
        {pending ? (
          <button
            type="button"
            onClick={() => onAction("stop")}
            disabled={busy}
            aria-label={t("Stop")}
            title={t("Stop reconnecting this account (does not close any client)")}
            className="sx-off-icon"
          >
            <SquareStop size={12} strokeWidth={1.6} aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onAction("dismiss")}
            disabled={busy}
            aria-label={t("Dismiss {{name}}", { name })}
            title={t("Hide this line")}
            className="sx-off-icon"
          >
            <X size={13} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
      </span>
    </li>
  );
}

function ClosedLine({ entry }: { entry: ClosedClient }) {
  const t = useTr();
  const store = useStore();
  const account = store.accounts.find((a) => a.UserID === entry.userId);
  const name = accountLabel(account, store, entry.userId);
  const tag = clientHealthTag({ pid: 0, logFound: true, drop: entry.drop }, t);
  const when = t("Closed at {{time}}", { time: awayEventTime(entry.closedAtMs) });
  const full = `${tag?.full ?? closedReasonLabel(entry, t)}. ${when}`;
  const queued = isPendingInQueue(store.launchQueue, entry.userId);
  return (
    <li data-testid={`session-closed-${entry.userId}`} className="sx-off-row">
      <span className="sx-off-who">
        <RowAvatar account={account} />
        <span className="sx-name truncate">{name}</span>
      </span>
      <span className="sx-off-state">
        <RowTag
          label={tag?.label ?? t("Closed")}
          full={full}
          tone="warn"
          testId={`session-closed-tag-${entry.userId}`}
        />
      </span>
      <span className="sx-off-where">
        <GameName placeId={entry.placeId} userId={entry.userId} />
      </span>
      <span className="sx-off-time" title={when}>
        {awayEventTime(entry.closedAtMs)}
      </span>
      <span className="sx-off-actions">
        {entry.rejoin && (
          <button
            type="button"
            onClick={() => {
              if (entry.rejoin) void store.joinServer(entry.userId, rejoinLaunchTarget(entry.rejoin));
            }}
            disabled={queued}
            className="sx-off-btn"
            title={queued ? t("Waiting in the launch queue") : t("Put this account back in the same game and server")}
          >
            <RotateCcw size={12} strokeWidth={1.6} aria-hidden="true" />
            {t("Rejoin")}
          </button>
        )}
        <button
          type="button"
          onClick={() => void store.dismissClosedClient(entry.userId)}
          aria-label={t("Dismiss {{name}}", { name })}
          title={t("Hide this notice")}
          className="sx-off-icon"
        >
          <X size={13} strokeWidth={2} aria-hidden="true" />
        </button>
      </span>
    </li>
  );
}
