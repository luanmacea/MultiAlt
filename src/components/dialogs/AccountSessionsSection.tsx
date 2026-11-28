import { useEffect, useCallback, useState } from "react";
import { Globe, Monitor, RefreshCw, Smartphone } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { useTr } from "../../i18n/text";
import { lastSeenText } from "../accounts/AccountStatusLine";

/**
 * Sessões ativas da conta (ideia 66), na aba Security do Account Utilities:
 * aparelho, lugar e último uso, como a página "Where you're logged in" do
 * roblox.com. Só leitura (`get_account_sessions`, sem refresh): nada aqui
 * encerra sessão. O "Sign out" de baixo é o refresh de sempre, que desloga
 * todas as outras.
 *
 * O backend não manda o token nem o IP de cada sessão.
 */

export interface AccountSession {
  kind: string;
  agent: string;
  os: string;
  city: string;
  subdivision: string;
  country: string;
  lastUsedMs: number | null;
  current: boolean;
}

type Translate = ReturnType<typeof useTr>;

/** "Chrome on Windows", "Roblox app on Android", "Unknown device". */
export function sessionDevice(session: AccountSession, t: Translate): string {
  const agent = session.agent.trim();
  const os = session.os.trim();
  if (agent && os) return t("{{agent}} on {{os}}", { agent, os });
  return agent || os || t("Unknown device");
}

/** "Recife, Pernambuco, Brazil", sem partes vazias nem repetidas. */
export function sessionPlace(session: AccountSession, t: Translate): string {
  const parts = [session.city, session.subdivision, session.country].map((p) => p.trim()).filter(Boolean);
  const unique = parts.filter((p, i) => parts.indexOf(p) === i);
  return unique.length ? unique.join(", ") : t("Unknown location");
}

export function AccountSessionsSection({ userId, hidden }: { userId: number; hidden: boolean }) {
  const t = useTr();
  // `undefined` = carregando; `string` = erro.
  const [sessions, setSessions] = useState<AccountSession[] | string | undefined>(undefined);

  const load = useCallback(() => {
    let alive = true;
    setSessions(undefined);
    invoke<AccountSession[]>("get_account_sessions", { userId }).then(
      (list) => {
        if (alive) setSessions(Array.isArray(list) ? list : "");
      },
      (e) => {
        if (alive) setSessions(String(e ?? ""));
      }
    );
    return () => {
      alive = false;
    };
  }, [userId]);

  useEffect(() => load(), [load]);

  const count = Array.isArray(sessions) ? sessions.length : null;

  return (
    <div className="dlg-stack au-sessions">
      <div className="au-section-head">
        <div className="au-row-text">
          <span className="au-row-label">
            {count === null ? t("Active sessions") : t("Active sessions ({{count}})", { count })}
          </span>
          <span className="au-row-hint">
            {t("Where this account is signed in right now. Read-only: viewing this signs nothing out.")}
          </span>
        </div>
        <button
          type="button"
          className="dlg-text-btn"
          onClick={load}
          disabled={sessions === undefined}
          aria-label={t("Refresh the session list")}
          title={t("Refresh the session list")}
        >
          <RefreshCw size={13} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </div>

      {sessions === undefined ? (
        <div className="au-about-loading" aria-hidden="true">
          <span className="au-shimmer gl-shimmer" />
          <span className="au-shimmer gl-shimmer" />
        </div>
      ) : typeof sessions === "string" ? (
        <p className="dlg-note">{sessions || t("Could not check right now.")}</p>
      ) : sessions.length === 0 ? (
        <p className="dlg-note">{t("Roblox lists no sessions for this account.")}</p>
      ) : (
        <ul className="dlg-list au-list-tall" aria-label={t("Active sessions")}>
          {sessions.map((session, index) => {
            const Icon = /app|android|ios|iphone|ipad/i.test(`${session.kind} ${session.os}`)
              ? Smartphone
              : /browser/i.test(session.kind)
                ? Globe
                : Monitor;
            const when =
              session.lastUsedMs != null ? lastSeenText(new Date(session.lastUsedMs).toISOString(), t) : t("Unknown");
            return (
              <li key={index} className="dlg-list-item au-session">
                <Icon size={15} strokeWidth={1.8} aria-hidden="true" className="shrink-0 text-[var(--ink-muted)]" />
                <span className="flex-1 min-w-0">
                  <span className="block truncate text-[var(--ink)]">
                    {sessionDevice(session, t)}
                    {session.current && <span className="ui-chip acct-chip-ok ms-2">{t("This app")}</span>}
                  </span>
                  <span className="block truncate text-[12px] text-[var(--ink-muted)]">
                    {hidden ? t("Location hidden") : sessionPlace(session, t)} · {when}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
