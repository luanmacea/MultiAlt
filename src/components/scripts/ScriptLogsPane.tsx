import type { RefObject } from "react";
import { ArrowDown, Search } from "lucide-react";
import { useTr } from "../../i18n/text";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import type { ScriptLogEntry, ScriptLogLevel } from "../../scripting/types";

const LEVEL_OPTIONS = [
  { value: "all", label: "All" },
  { value: "debug", label: "Debug" },
  { value: "info", label: "Info" },
  { value: "warn", label: "Warn" },
  { value: "error", label: "Error" },
];

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/**
 * Aba Logs: busca, nível e Clear no alto; as linhas num poço que ocupa o resto
 * da altura. A rolagem fica presa no fim enquanto a pessoa não sobe (a página
 * controla isso pelo `containerRef` e pelo `onScroll`); subiu, aparece o
 * "Jump to latest".
 */
export function ScriptLogsPane({
  logs,
  query,
  onQueryChange,
  level,
  onLevelChange,
  onClear,
  containerRef,
  onScroll,
  showJump,
  onJump,
}: {
  logs: ScriptLogEntry[];
  query: string;
  onQueryChange: (query: string) => void;
  level: ScriptLogLevel | "all";
  onLevelChange: (level: ScriptLogLevel | "all") => void;
  onClear: () => void;
  containerRef: RefObject<HTMLDivElement | null>;
  onScroll: () => void;
  showJump: boolean;
  onJump: () => void;
}) {
  const t = useTr();
  return (
    <>
      <div className="scr-logbar">
        <div className="scr-search">
          <Search size={14} strokeWidth={1.9} aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={t("Search logs")}
            aria-label={t("Search logs")}
            className="ui-field ui-field-sm"
          />
        </div>
        <Select
          value={level}
          onChange={(value) => onLevelChange(value as ScriptLogLevel | "all")}
          options={LEVEL_OPTIONS}
          ariaLabel={t("Log level")}
          className="w-[130px]"
        />
        <Button variant="ghost" size="sm" onClick={onClear}>
          {t("Clear")}
        </Button>
      </div>

      <div className="scr-log-wrap">
        <div ref={containerRef} onScroll={onScroll} role="log" aria-label={t("Logs")} className="scr-log">
          {logs.length === 0 && <div className="scr-log-empty">{t("No logs")}</div>}
          {logs.map((entry) => (
            <div key={entry.id} data-level={entry.level} className="scr-log-line">
              <span className="scr-log-time">{timeOf(entry.at)}</span>
              <span className="scr-log-tag">[{entry.level.toUpperCase()}]</span>
              <span className="scr-log-tag">[{entry.source}]</span>
              <span className="scr-log-msg">{entry.message}</span>
            </div>
          ))}
        </div>

        {showJump && (
          <Button variant="secondary" size="sm" onClick={onJump} className="scr-log-jump">
            <ArrowDown size={13} strokeWidth={2.2} aria-hidden="true" />
            {t("Jump to latest")}
          </Button>
        )}
      </div>
    </>
  );
}
