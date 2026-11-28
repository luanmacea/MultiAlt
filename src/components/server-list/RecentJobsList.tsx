import { useState } from "react";
import { Server, X } from "lucide-react";
import type { RecentJobKind, RecentJobEntry } from "./types";
import { loadRecentJobs, removeRecentJob, updateRecentJobs, visibleRecentJobs } from "./types";
import { useGameListsChanged } from "./gameListsSync";
import { useTr } from "../../i18n/text";
import { useConfirm } from "../../hooks/usePrompt";

export type RecentJobsListProps = {
  /** Conta selecionada: decide quais alvos privados aparecem. */
  userId: number | null;
  maxRecent: number;
  /** Preenche o campo de Job ID do launch com aquele servidor. */
  onSelect: (placeId: number | null, raw: string) => void;
}

/** O selo do tipo de alvo; a cor sai do `data-kind` (classes `gl-kind`). */
function badge(kind: RecentJobKind, t: (s: string) => string): { label: string } {
  switch (kind) {
    case "vip":
      return { label: "VIP" };
    case "link":
      return { label: t("Link") };
    default:
      return { label: t("Job") };
  }
}

/** Job ID e link são longos demais para a linha; o meio é o que menos informa. */
function shortRaw(raw: string) {
  if (raw.length < 27) return raw;
  return `${raw.slice(0, 12)}â€¦${raw.slice(-10)}`;
}

export function RecentJobsList({ userId, maxRecent, onSelect }: RecentJobsListProps) {
  const t = useTr();
  const confirm = useConfirm();
  const [entries, setEntries] = useState<RecentJobEntry[]>(() => loadRecentJobs());
  useGameListsChanged(() => setEntries(loadRecentJobs()));

  const shown = visibleRecentJobs(entries, userId);

  /** "3d ago", "5h ago", "12m ago" or "just now", relative to the current clock. */
  function formatTime(at: number): string {
    const minutes = Math.floor(Math.max(0, Date.now() - at) / 60_000);
    if (minutes >= 1440) return t("{{count}}d ago", { count: Math.floor(minutes / 1440) });
    if (minutes >= 60) return t("{{count}}h ago", { count: Math.floor(minutes / 60) });
    if (minutes > 0) return t("{{count}}m ago", { count: minutes });
    return t("just now");
  }

  /**
   * Apaga **só o que esta conta vê**: entrada privada de outra conta não está
   * na tela, e apagar o que não se vê é surpresa, não limpeza.
   */
  async function handleClear() {
    const ok = await confirm(
      shown.length === 1
        ? t("Clear the recent servers list? Its 1 server is deleted from this computer and cannot be recovered.")
        : t(
            "Clear the recent servers list? Its {{count}} servers are deleted from this computer and cannot be recovered.",
            { count: shown.length }
          ),
      true
    );
    if (!ok) return;
    const dropped = new Set(shown.map((e) => e.raw));
    updateRecentJobs((list) => list.filter((e) => !dropped.has(e.raw)), { userDelete: true });
  }

  if (shown.length === 0) {
    return (
      <div className="gl-empty gl-empty-fill">
        <Server size={26} strokeWidth={1.5} aria-hidden="true" />
        <p className="gl-empty-title">{t("No servers joined yet")}</p>
      </div>
    );
  }

  return (
    <div className="gl-tab">
      <div className="gl-list-head">
        <span>{t("{{count}} out of {{max}}", { count: shown.length, max: maxRecent })}</span>
        <button
          type="button"
          onClick={() => {
            void handleClear();
          }}
          className="gl-text-btn gl-text-btn-danger"
        >
          {t("Clear all")}
        </button>
      </div>
      <div className="gl-scroll">
        <div className="gl-rows">
          {shown.map((entry) => {
            const kind = badge(entry.kind, t);
            return (
              <div key={entry.raw} className="gl-job">
                <button
                  type="button"
                  className="gl-job-main"
                  onClick={() => onSelect(entry.placeId, entry.raw)}
                  title={entry.raw}
                >
                  <span className="gl-kind" data-kind={entry.kind}>
                    {kind.label}
                  </span>
                  <span className="gl-row-text">
                    <span className="gl-job-raw">{shortRaw(entry.raw)}</span>
                    {entry.placeId ? (
                      <span className="gl-row-meta gl-mono">{t("ID: {{id}}", { id: entry.placeId })}</span>
                    ) : null}
                  </span>
                </button>
                <span className="gl-job-time">{formatTime(entry.lastUsed)}</span>
                <button
                  type="button"
                  onClick={() => {
                    removeRecentJob(entry.raw);
                  }}
                  className="gl-job-remove"
                  aria-label={t("Remove")}
                  title={t("Remove")}
                >
                  <X size={14} strokeWidth={2} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
