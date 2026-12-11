import { useTr } from "../../i18n/text";
import { useState } from "react";
import { useStore } from "../../store";
import { useAccountLabel } from "../../hooks/useAccountLabel";
import { awayEventText, awayEventTime, type AwayEvent } from "../../utils/awayDigest";
import { requestSessionTab } from "./sessionTab";

/** Quantos eventos o cartão mostra antes do "Show all". */
const COLLAPSED_COUNT = 5;

const TONE_DOT = {
  problem: "bg-amber-400",
  recovered: "bg-emerald-400",
} as const;

/** A mesma cor do ponto, em token de estado (cartão da página Session). */
const TONE_DOT_COLOR = {
  problem: "var(--status-launching)",
  recovered: "var(--status-ingame)",
} as const;

/** Nome da conta do evento, com "Names hidden" aplicado; vazio sem conta. */
function useEventAccountName(): (event: AwayEvent) => string {
  const store = useStore();
  const label = useAccountLabel();
  return (event) => {
    if (event.userId === null) return "";
    return label(
      store.accounts.find((a) => a.UserID === event.userId),
      event.userId
    );
  };
}

/**
 * Cartão "While you were away" da página Session (aba History desde
 * 06/12/2026; fora do Windows, na Now): os últimos eventos que
 * importam (quedas, reconexões, janela travada, falhas do Modo AFK, parada de
 * emergência), do mais novo para o mais antigo, com a hora e a conta. Os
 * toasts desses fatos somem em segundos; quem volta ao PC lê aqui.
 *
 * Abrir a aba History já conta como ter olhado (a SessionPage zera o "não lido"); o
 * clique no cartão também, para o que chegou com a página aberta. Sem nada a
 * contar, uma linha só — o cartão fica, para a pessoa saber que existe.
 */
export function AwayDigestCard() {
  const t = useTr();
  const store = useStore();
  const nameOf = useEventAccountName();
  const [expanded, setExpanded] = useState(false);
  const events = store.awayEvents ?? [];
  const unread = store.awayUnread ?? 0;
  const shown = expanded ? events : events.slice(0, COLLAPSED_COUNT);

  return (
    <section
      aria-label={t("While you were away")}
      data-tour="session-away"
      data-testid="away-digest"
      onClick={() => {
        if (unread > 0) store.markAwaySeen();
      }}
      className="session-card session-card-wide"
    >
      <div className="session-card-head">
        <h2 className="session-card-title">{t("While you were away")}</h2>
        {unread > 0 ? (
          <span data-testid="away-unread" className="session-badge">
            {unread === 1 ? t("1 new") : t("{{count}} new", { count: unread })}
          </span>
        ) : null}
        {events.length > 0 ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded(false);
              store.clearAwayEvents();
            }}
            className="session-card-action ms-auto"
          >
            {t("Clear")}
          </button>
        ) : null}
      </div>

      {events.length === 0 ? (
        <p className="session-card-text">{t("Nothing happened yet.")}</p>
      ) : (
        <ol className={`session-card-body flex flex-col gap-1.5 ${expanded ? "max-h-72 overflow-y-auto pe-1" : ""}`}>
          {shown.map((event) => {
            const { text, tone } = awayEventText(event, t);
            const name = nameOf(event);
            const full = name ? `${awayEventTime(event.atMs)} ${name} — ${text}` : `${awayEventTime(event.atMs)} ${text}`;
            return (
              <li
                key={event.id}
                data-testid="away-event"
                data-tone={tone}
                title={full}
                className="session-event"
              >
                <span
                  aria-hidden="true"
                  className="session-event-dot"
                  style={{ ["--dot" as string]: TONE_DOT_COLOR[tone] }}
                />
                <time dateTime={new Date(event.atMs).toISOString()} className="session-event-time">
                  {awayEventTime(event.atMs)}
                </time>
                {/* Duas linhas no máximo: a trilha da Session é estreita, e o
                    motivo da queda é o que interessa ler. */}
                <span className="min-w-0 line-clamp-2 break-words">
                  {name ? <span className="font-semibold">{name}</span> : null}
                  {name ? <span className="text-[var(--ink-muted)]"> · </span> : null}
                  {text}
                </span>
              </li>
            );
          })}
        </ol>
      )}

      {events.length > COLLAPSED_COUNT ? (
        <div className="session-card-foot">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="session-card-action session-card-action-accent"
          >
            {expanded ? t("Show less") : t("Show all ({{count}})", { count: events.length })}
          </button>
        </div>
      ) : null}
    </section>
  );
}

/**
 * A linha do Modo AFK: "3 events while you were away · View". Só aparece com
 * algo novo desde a última olhada; o "View" leva à página Session, que tem a
 * lista. No modal, `onNavigate` fecha o modal antes.
 */
export function AwayDigestLine({ onNavigate }: { onNavigate?: () => void }) {
  const t = useTr();
  const store = useStore();
  const nameOf = useEventAccountName();
  const unread = store.awayUnread ?? 0;
  const latest = (store.awayEvents ?? [])[0];
  if (unread === 0 || !latest) return null;
  const unreadEvents = (store.awayEvents ?? []).slice(0, unread);
  const anyProblem = unreadEvents.some((event) => awayEventText(event, t).tone === "problem");
  const { text } = awayEventText(latest, t);
  const name = nameOf(latest);

  return (
    <div
      data-testid="away-digest-line"
      role="status"
      className="flex shrink-0 min-w-0 items-center gap-2 rounded-lg border theme-border bg-[var(--panel-soft)] px-3 py-1.5 text-[12px]"
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${anyProblem ? TONE_DOT.problem : TONE_DOT.recovered}`}
      />
      <span className="shrink-0 font-medium text-[var(--panel-fg)]">
        {unread === 1 ? t("1 event while you were away") : t("{{count}} events while you were away", { count: unread })}
      </span>
      <span className="min-w-0 truncate theme-muted" title={name ? `${name} — ${text}` : text}>
        {awayEventTime(latest.atMs)} {name ? `${name} · ` : ""}
        {text}
      </span>
      <button
        type="button"
        onClick={() => {
          onNavigate?.();
          // A lista mora na aba History da página Session (06/12/2026).
          requestSessionTab("history");
          store.setActivePage("session");
        }}
        className="ms-auto shrink-0 font-medium theme-accent hover:underline"
      >
        {t("View")}
      </button>
    </div>
  );
}
