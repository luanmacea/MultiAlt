import { useState, useRef, useMemo, useEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { useTranslation } from "react-i18next";
import { Download, LogIn } from "lucide-react";
import { useGameIdentity, loadGameIdentity } from "../../hooks/useGameIdentity";
import { useJoinOnlineWarning as useOnlineJoinPrompt } from "../../hooks/useJoinOnlineWarning";
import type { Account, SessionRecord } from "../../types";
import {
  canJoinAgain,
  csvSeparatorFor,
  formatDuration,
  formatWhen,
  historyCsv,
  maskNamesInText,
  playtimeByGame,
  sessionDurationMs,
  sessionEndLabel,
} from "../../utils/sessionHistory";
import { SidebarSection } from "./SidebarSection";

const FIRST_ROWS = 6;
const TOP_GAMES = 5;
function GameName({ placeId, userId }: { placeId: number | null; userId: number }) {
  const t = useTr();
  const identity = useGameIdentity(placeId, userId);
  if (placeId === null) return <>{t("Unknown game")}</>;
  return <>{identity?.name ?? t("Place {{placeId}}", { placeId })}</>;
}

/**
 * Histórico de sessões da conta (ideia 6), no painel da conta: tempo de jogo
 * dos últimos 14 dias por jogo, as últimas sessões com como terminaram,
 * "Join again" para o servidor que ainda pode existir e o export CSV.
 * Ver docs/features/history.md.
 */
export function AccountHistory({ account }: { account: Account }) {
  const t = useTr();
  const store = useStore();
  const { i18n } = useTranslation();
  const confirmJoinOnline = useOnlineJoinPrompt();
  const userId = account.UserID;
  const [sessions, setSessions] = useState<SessionRecord[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [exporting, setExporting] = useState(false);
  // Linha cujo "Join again" está abrindo; a trava síncrona barra o 2º clique.
  const [joining, setJoining] = useState<string | null>(null);
  const joiningRef = useRef(false);

  const load = useCallback(() => {
    invoke<SessionRecord[]>("get_session_history", { userId })
      .then((list) => setSessions(Array.isArray(list) ? list : []))
      .catch(() => setSessions([]));
  }, [userId]);

  useEffect(() => {
    setSessions(null);
    setShowAll(false);
    load();
  }, [load]);

  // Gravou algo desta conta: relê. E o relógio anda para a duração de quem
  // está em jogo.
  useEffect(() => {
    const unlisten = listen<{ userIds?: number[] }>("session-history-changed", (e) => {
      if (e.payload?.userIds?.includes(userId)) load();
    });
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
      window.clearInterval(timer);
    };
  }, [userId, load]);

  const games = useMemo(() => playtimeByGame(sessions ?? [], now).slice(0, TOP_GAMES), [sessions, now]);
  const maxMs = games[0]?.ms ?? 0;
  const maskText = (text: string) => maskNamesInText(text, account, store);
  const rows = sessions ? (showAll ? sessions : sessions.slice(0, FIRST_ROWS)) : [];

  async function joinAgain(session: SessionRecord, key: string) {
    if (!session.placeId || !session.jobId || joiningRef.current) return;
    joiningRef.current = true;
    setJoining(key);
    try {
      // O histórico sabe se a conta está num jogo agora ("Playing now"), mesmo
      // com a presença do Roblox dizendo offline: o aviso de conta online usa
      // isso, porque um segundo launch derrubaria essa sessão.
      const playingNow = sessions?.some((s) => s.end === "ongoing") ? [userId] : [];
      if (!(await confirmJoinOnline([userId], playingNow))) return;
      const attempt = await store.joinServer(userId, { placeId: String(session.placeId), jobId: session.jobId });
      // "started" já sai em toast pelo próprio `joinServer` ("Launching game...");
      // "refused" também já avisa por lá. Falha só ia para a barra de status.
      if (attempt === "failed") store.addToast(t("Could not join this server again"), "error");
    } finally {
      joiningRef.current = false;
      setJoining(null);
    }
  }

  async function exportCsv() {
    if (!sessions?.length || exporting) return;
    setExporting(true);
    try {
      const places = [...new Set(sessions.map((s) => s.placeId).filter((p): p is number => p !== null))];
      const names = new Map<number, string | null>();
      await Promise.all(
        places.map(async (placeId) => names.set(placeId, (await loadGameIdentity(placeId, userId)).name))
      );
      // `;` onde o decimal é vírgula (pt, es, de): é o que o Excel desses idiomas separa.
      const csv = historyCsv(
        sessions,
        (placeId) => names.get(placeId) ?? null,
        t,
        Date.now(),
        maskText,
        csvSeparatorFor(i18n.language)
      );
      await invoke<string>("save_history_export", { userId, csv });
      store.addToast(t("History saved to the exports folder"), "success");
    } catch (e) {
      store.addToast(t("Could not export: {{error}}", { error: String(e) }), "error");
    } finally {
      setExporting(false);
    }
  }

  return (
    <SidebarSection title="History" collapseId="history">
      {sessions === null ? (
        <p className="acct-sec-hint">{t("Loading...")}</p>
      ) : sessions.length === 0 ? (
        <p className="acct-sec-hint" data-testid="history-empty">
          {t("Nothing yet. Games this account plays while MultiAlt is open show up here.")}
        </p>
      ) : (
        <div className="flex flex-col gap-3" data-testid="account-history">
          {games.length > 0 && (
            <div>
              <p className="acct-hist-label">{t("Time played, last 14 days")}</p>
              <ul className="flex flex-col gap-1.5" aria-label={t("Time played, last 14 days")}>
                {games.map((g) => (
                  <li key={g.placeId} className="text-[12px]" data-testid="playtime-row">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-[var(--panel-fg)]">
                        <GameName placeId={g.placeId} userId={userId} />
                      </span>
                      <span className="shrink-0 tabular-nums text-[var(--ink-muted)]">{formatDuration(g.ms)}</span>
                    </div>
                    <div className="mt-1 h-1.5 rounded-full bg-[color-mix(in_srgb,var(--panel-fg)_8%,transparent)] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--accent-color)]"
                        style={{ width: `${maxMs > 0 ? Math.max(4, Math.round((g.ms / maxMs) * 100)) : 0}%` }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <p className="acct-hist-label">{t("Recent sessions")}</p>
            <ul className="acct-hist-list">
              {rows.map((s, i) => {
                const rowKey = `${s.startedAt}-${i}`;
                const isJoining = joining === rowKey;
                const end = sessionEndLabel(s, t);
                const duration = sessionDurationMs(s, now);
                const tone =
                  end.tone === "drop"
                    ? "text-[var(--status-invalid-ink)]"
                    : end.tone === "playing"
                      ? "text-[var(--status-ingame-ink)]"
                      : "text-[var(--ink-muted)]";
                return (
                  <li key={rowKey} className="acct-hist-row" data-testid="history-row">
                    <div className="flex items-start justify-between gap-1.5">
                      <span className="min-w-0 truncate text-[var(--panel-fg)] font-medium">
                        {s.end === "moderated" ? t("Moderation notice") : <GameName placeId={s.placeId} userId={userId} />}
                      </span>
                      {canJoinAgain(s, now) && (
                        <button
                          onClick={() => void joinAgain(s, rowKey)}
                          disabled={joining !== null}
                          aria-busy={isJoining || undefined}
                          className="acct-panel-link shrink-0"
                          title={t("Opens this account in the same server, if it still exists")}
                        >
                          <LogIn size={12} strokeWidth={1.75} aria-hidden="true" />
                          {isJoining ? t("Joining...") : t("Join again")}
                        </button>
                      )}
                    </div>
                    <div className="text-[var(--ink-muted)] tabular-nums">
                      {formatWhen(s.startedAt, now, t, i18n.language)}
                      {duration !== null && s.end !== "moderated" ? ` · ${formatDuration(duration)}` : ""}
                    </div>
                    <div className={`${tone} break-words`} title={end.detail || undefined}>
                      {maskText(end.label)}
                    </div>
                  </li>
                );
              })}
            </ul>
            {sessions.length > FIRST_ROWS && (
              <button onClick={() => setShowAll((v) => !v)} className="acct-panel-link acct-panel-link-muted mt-1.5">
                {showAll ? t("Show less") : t("Show all ({{count}})", { count: sessions.length })}
              </button>
            )}
          </div>

          <button
            onClick={exportCsv}
            disabled={exporting}
            className="ui-btn ui-btn-secondary ui-btn-sm self-start"
          >
            <Download size={13} strokeWidth={1.75} aria-hidden="true" />
            {exporting ? t("Exporting...") : t("Export CSV")}
          </button>
        </div>
      )}
    </SidebarSection>
  );
}
