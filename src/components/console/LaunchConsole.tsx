import { useEffect, useMemo, useRef, useState, type UIEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Copy, Search, Terminal, Trash2 } from "lucide-react";
import { useStore, type LaunchLogLevel } from "../../store";
import { useTr } from "../../i18n/text";
import { accountLabel } from "../../utils/accountName";
import { launchLogText } from "../../utils/launchLog";
import { TONE_STYLES, type ToneStyle } from "../../utils/toastTone";
import {
  anonymizeLog,
  clearedSeq,
  filterLines,
  markCleared,
  mergeRing,
  type RingLine,
  type ViewLine,
} from "./logView";
import {
  LEVEL_BUCKETS,
  chosenBuckets,
  countByBucket,
  filterByBucket,
  setChosenBuckets,
  type LevelBucket,
} from "./levelFilter";
import { errorHelp } from "./errorHelp";

/**
 * Os níveis do log de launch são os mesmos tons do feedback de ação, então a
 * paleta é a compartilhada (`TONE_STYLES`) — o toast e o rodapé combinam com
 * este Console em vez de cada tela ter a sua cor.
 */
const LEVEL_STYLES: Record<LaunchLogLevel, ToneStyle> = {
  ...TONE_STYLES,
  // Depuração: detalhe para o suporte, nunca um problema — o tom mais apagado.
  debug: { dot: "bg-[var(--panel-muted)] opacity-60", text: "theme-muted" },
};

/** O mesmo tamanho do anel do backend (`LAUNCH_LOG_CAPACITY`, log_msg.rs). */
const VIEW_CAP = 2000;

const TOOL_BUTTON =
  "flex items-center gap-1.5 min-h-[28px] text-[12px] theme-muted hover:text-[var(--panel-fg)] px-2.5 py-1 rounded-md theme-btn-ghost border theme-border transition-colors disabled:opacity-40 disabled:cursor-not-allowed shrink-0";

/**
 * O histórico do que o app fez (evento `launch-log`): launch, Auto Rejoin,
 * Watcher e erros, cada linha com a origem (`step`) numa coluna de largura
 * fixa. Só o log — as listas da sessão (Entrando, Em jogo) moram na página
 * Session. Rola sozinho até a linha nova, a não ser que a pessoa tenha subido.
 *
 * Visor (lote RAM+, onda 6): as linhas vêm do anel do backend
 * (`get_launch_log`, 2000 linhas; o store guarda 500) e são pedidas de novo
 * (`since`) a cada linha que chega pelo evento. Sem o backend (harness, teste
 * antigo), valem as linhas do store. Busca por palavra e "Copiar sem nomes"
 * (logView.ts). Ver docs/features/console.md.
 */
export function LaunchConsole({ className = "", englishOnly = false }: { className?: string; englishOnly?: boolean }) {
  const t = useTr();
  const store = useStore();
  const storeLogs = store.launchLogs;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [query, setQuery] = useState("");
  const [copied, setCopied] = useState(false);
  // `null`: o backend não respondeu com o anel; vale o store.
  const [ringLines, setRingLines] = useState<ViewLine[] | null>(null);
  const lastSeqRef = useRef<number | null>(null);
  const [cleared, setCleared] = useState(clearedSeq);
  const [buckets, setBuckets] = useState<ReadonlySet<LevelBucket>>(chosenBuckets);

  // Pede ao abrir e a cada linha nova do evento (o `since` traz só o que falta).
  // Pelo `id` da última linha, não pelo tamanho: o store para em 500 e, cheio,
  // o tamanho não muda mais.
  const lastStoreId = storeLogs.length > 0 ? storeLogs[storeLogs.length - 1].id : -1;
  useEffect(() => {
    let alive = true;
    invoke<RingLine[]>("get_launch_log", { since: lastSeqRef.current })
      .then((lines) => {
        if (!alive || !Array.isArray(lines)) return;
        if (lines.length > 0) lastSeqRef.current = lines[lines.length - 1].seq;
        setRingLines((prev) => mergeRing(prev ?? [], lines, VIEW_CAP));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [lastStoreId]);

  const allLogs: ViewLine[] = useMemo(
    () => (ringLines ? ringLines.filter((l) => l.id > cleared) : storeLogs),
    [ringLines, storeLogs, cleared]
  );

  const nameFor = (userId: number | null): string => {
    if (userId === null) return "—";
    const a = store.accounts.find((acc) => acc.UserID === userId);
    return accountLabel(a, store, userId);
  };

  // Página Debug: a linha em inglês já montada pelo backend (`message`), em qualquer
  // idioma do app; sem `englishOnly`, traduzida (banner, Session, testes antigos).
  const lineText = (log: ViewLine): string => (englishOnly ? log.message : launchLogText(log, t));
  // A ajuda simples dos erros (errorHelp.ts) só na página Debug, em inglês como o log.
  const helpFor = (log: ViewLine) =>
    englishOnly && (log.level === "error" || log.level === "warn") ? errorHelp(log) : null;

  const fmtTime = (ts: number) =>
    new Date(ts).toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });

  const counts = useMemo(() => countByBucket(allLogs), [allLogs]);
  const byLevel = useMemo(() => filterByBucket(allLogs, buckets), [allLogs, buckets]);

  function toggleBucket(bucket: LevelBucket) {
    const next = new Set(buckets);
    if (next.has(bucket)) next.delete(bucket);
    else next.add(bucket);
    setChosenBuckets(next);
    setBuckets(next);
  }

  const bucketLabel: Record<LevelBucket, string> = {
    error: t("Errors"),
    warn: t("Warnings"),
    info: t("Info"),
    debug: t("Debug"),
  };

  // O nível filtra antes da busca; a cópia leva o que está visível.
  const logs = filterLines(byLevel, query, (log) => ({
    step: log.step,
    name: nameFor(log.userId),
    text: lineText(log),
  }));

  function clearLog() {
    store.clearLaunchLogs();
    // As linhas também ficam guardadas no PC (24 h, `RAMConsole.jsonl`): o Clear apaga lá também.
    // Se o arquivo não pôde ser apagado (antivírus segurando, por exemplo), avisa.
    void invoke("clear_launch_log").catch(() => store.addToast(t("Clear failed: the saved Console could not be deleted."), "error"));
    const last = ringLines?.[ringLines.length - 1]?.id;
    if (last !== undefined) {
      markCleared(last);
      setCleared(clearedSeq());
    }
  }

  async function copyWithoutNames() {
    const text = anonymizeLog(
      logs.map((log) => {
        const help = helpFor(log);
        const text = lineText(log);
        return {
          ts: log.ts,
          step: log.step,
          userId: log.userId,
          text: help ? `${text} — ${help.plain} What to do: ${help.whatToDo}` : text,
        };
      }),
      // A tela não recebe o nome de exibição (types.ts, `Account`); nenhuma linha do backend o leva.
      store.accounts.map((a) => ({ userId: a.UserID, names: [a.Username, a.Alias].filter(Boolean) })),
      fmtTime
    );
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch (e) {
      store.addToast(t("Could not copy: {{error}}", { error: String(e) }), "error");
    }
  }

  const lastShownId = logs.length > 0 ? logs[logs.length - 1].id : -1;
  useEffect(() => {
    if (autoScroll && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [lastShownId, autoScroll]);

  function onScroll(e: UIEvent<HTMLDivElement>) {
    const el = e.currentTarget;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    setAutoScroll(atBottom);
  }

  const countText =
    allLogs.length === 0
      ? t("No activity yet")
      : query.trim() || logs.length !== allLogs.length
        ? t("{{shown}} of {{count}} lines", { shown: logs.length, count: allLogs.length })
        : t("{{count}} log lines", { count: allLogs.length });

  return (
    <div className={`flex flex-col min-h-0 ${className}`} data-testid="launch-console" data-tour="console-log">
      <div className="shrink-0 flex items-center gap-2 px-1 pb-2">
        <label className="relative flex-1 min-w-0 max-w-[320px]">
          <Search
            size={12}
            strokeWidth={1.5}
            aria-hidden="true"
            className="absolute start-2.5 top-1/2 -translate-y-1/2 theme-muted pointer-events-none"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t("Search the log")}
            placeholder={t("Search the log")}
            className="sidebar-input w-full text-[12px] ps-7"
          />
        </label>
        <div role="group" aria-label={t("Show levels")} className="flex items-center gap-1 shrink-0">
          {LEVEL_BUCKETS.map((bucket) => {
            const on = buckets.has(bucket);
            const tone = LEVEL_STYLES[bucket];
            return (
              <button
                key={bucket}
                type="button"
                aria-pressed={on}
                onClick={() => toggleBucket(bucket)}
                className={`flex items-center gap-1.5 min-h-[28px] text-[12px] px-2 py-1 rounded-md border transition-colors shrink-0 ${
                  on ? "theme-border bg-[var(--panel-soft)] text-[var(--panel-fg)]" : "border-transparent theme-muted hover:text-[var(--panel-fg)]"
                }`}
              >
                <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${tone.dot} ${on ? "" : "opacity-40"}`} />
                {bucketLabel[bucket]}
                <span className="tabular-nums theme-muted">{counts[bucket]}</span>
              </button>
            );
          })}
        </div>
        <span className="text-[12px] theme-muted flex-1 min-w-0 truncate">{countText}</span>
        <button
          onClick={() => void copyWithoutNames()}
          disabled={logs.length === 0}
          title={t(
            "Copies the lines on screen with account names, user IDs, e-mails and your Windows user name taken out, ready to paste for support"
          )}
          className={TOOL_BUTTON}
        >
          <Copy size={12} strokeWidth={1.5} aria-hidden="true" />
          {copied ? t("Copied") : t("Copy without names")}
        </button>
        <button onClick={clearLog} disabled={allLogs.length === 0} className={TOOL_BUTTON}>
          <Trash2 size={12} strokeWidth={1.5} aria-hidden="true" />
          {t("Clear")}
        </button>
      </div>

      <div
        ref={scrollRef}
        onScroll={onScroll}
        role="log"
        aria-label={t("Console")}
        // Piso de 160px: com a janela baixa o log não some atrás do cartão de cima.
        className="flex-1 min-h-[160px] overflow-y-auto rounded-lg border theme-border bg-[var(--panel-soft)] font-mono text-[12px] leading-relaxed p-3"
      >
        {logs.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center theme-muted gap-2 py-10">
            <Terminal size={22} strokeWidth={1.5} aria-hidden="true" />
            <p className="text-[12px]">
              {allLogs.length > 0
                ? t("No line matches the search or the level filters")
                : t("Launch a game or start Auto Rejoin to see the activity here")}
            </p>
          </div>
        ) : (
          logs.map((log) => {
            const style = LEVEL_STYLES[log.level] ?? LEVEL_STYLES.info;
            const help = helpFor(log);
            return (
              <div key={log.id} className="flex items-start gap-2 py-0.5">
                <span className="theme-muted shrink-0 tabular-nums">{fmtTime(log.ts)}</span>
                <span aria-hidden="true" className={`shrink-0 w-1.5 h-1.5 rounded-full mt-[6px] ${style.dot}`} />
                {/* De onde veio a linha: launch, Auto Rejoin e Watcher juntos. */}
                {log.step ? (
                  <span
                    data-testid="log-step"
                    // Largura fixa: sem ela, `[watcher]` e `[rejoin-retry]`
                    // empurram o nome da conta para colunas diferentes e a
                    // leitura vertical do log se perde. 112px foi medido no
                    // nome mais longo na fonte mono de 12px.
                    className="shrink-0 theme-muted w-[112px] truncate"
                    title={log.step}
                  >
                    [{log.step}]
                  </span>
                ) : null}
                <span className="shrink-0 text-[var(--accent-color)] max-w-[120px] truncate">{nameFor(log.userId)}</span>
                {/* A frase vem como `key` + `params` e é traduzida aqui (utils/launchLog.ts), menos na página Debug. */}
                <span className="min-w-0 flex flex-col">
                  <span className={`${style.text} break-words`}>{lineText(log)}</span>
                  {help ? (
                    <span data-testid="log-error-help" className="font-sans text-[12px] theme-muted break-words">
                      <span className="text-[var(--panel-fg)]">{help.plain}</span>{" "}
                      <span>What to do: {help.whatToDo}</span>
                    </span>
                  ) : null}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
