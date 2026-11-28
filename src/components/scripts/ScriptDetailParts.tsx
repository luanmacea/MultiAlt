import { AlertCircle, CheckCircle2, Download, FileCode2, Play, RotateCcw, ShieldAlert, ShieldCheck, Square, Trash2 } from "lucide-react";
import { useTr } from "../../i18n/text";
import { Button } from "../ui/Button";
import { Tooltip } from "../ui/Tooltip";
import type { ScriptRuntimeState } from "../../scripting/types";

/**
 * As abas do script aberto. O código vem primeiro (Editor); as permissões e o
 * início automático ficam em Settings, todos salvos pelo Save Script.
 */
export type ScriptTabId = "editor" | "settings" | "ui" | "logs" | "api";

const TABS: Array<[ScriptTabId, string]> = [
  ["editor", "Editor"],
  ["settings", "Settings"],
  ["ui", "UI"],
  ["logs", "Logs"],
  ["api", "API"],
];

/**
 * Cabeçalho do script aberto: nome e descrição editáveis no lugar, e o que faz
 * o script rodar. Run é o botão da marca (o caminho principal da página): com
 * mudanças não salvas ele salva antes e roda a versão nova. Rodando, vira Stop.
 */
export function ScriptHeader({
  name,
  description,
  onNameChange,
  onDescriptionChange,
  enabled,
  onEnabledChange,
  running,
  onRun,
  onStop,
  onRestart,
}: {
  name: string;
  description: string;
  onNameChange: (value: string) => void;
  onDescriptionChange: (value: string) => void;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  running: boolean;
  onRun: () => void;
  onStop: () => void;
  onRestart: () => void;
}) {
  const t = useTr();
  return (
    <div className="scr-head">
      <div className="scr-head-text">
        <input
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
          aria-label={t("Script name")}
          className="scr-title-input"
        />
        <input
          value={description}
          onChange={(event) => onDescriptionChange(event.target.value)}
          placeholder={t("Description")}
          aria-label={t("Description")}
          className="scr-desc-input"
        />
      </div>

      <div className="scr-head-actions">
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          onClick={() => onEnabledChange(!enabled)}
          className="scr-switch"
        >
          {t("Enabled")}
          <span aria-hidden="true" data-on={enabled} className="ui-switch" />
        </button>

        <Tooltip content={t("Restart")} side="bottom">
          <Button variant="secondary" iconOnly aria-label={t("Restart")} onClick={onRestart}>
            <RotateCcw size={15} strokeWidth={2} aria-hidden="true" />
          </Button>
        </Tooltip>

        {running ? (
          <Button variant="secondary" onClick={onStop}>
            <Square size={13} strokeWidth={2.4} aria-hidden="true" />
            {t("Stop")}
          </Button>
        ) : (
          <Button variant="brand" onClick={onRun}>
            <Play size={14} strokeWidth={2.4} aria-hidden="true" className="fill-current" />
            {t("Run")}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * As abas e, à direita, o que é do arquivo do script: a confiança (clicar
 * alterna, com confirmação para confiar), exportar e apagar.
 */
export function ScriptTabBar({
  tab,
  onTabChange,
  trusted,
  onTrustToggle,
  onExport,
  onDelete,
}: {
  tab: ScriptTabId;
  onTabChange: (tab: ScriptTabId) => void;
  trusted: boolean;
  onTrustToggle: () => void;
  onExport: () => void;
  onDelete: () => void;
}) {
  const t = useTr();
  return (
    <div className="scr-tabs">
      <div className="ui-seg">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            onClick={() => onTabChange(id)}
            className="ui-seg-item"
          >
            {t(label)}
          </button>
        ))}
      </div>
      <div className="scr-tabs-tools">
        <button
          type="button"
          aria-pressed={trusted}
          data-trusted={trusted}
          onClick={onTrustToggle}
          className="ui-chip scr-trust"
        >
          {trusted ? (
            <ShieldCheck size={14} strokeWidth={2} aria-hidden="true" />
          ) : (
            <ShieldAlert size={14} strokeWidth={2} aria-hidden="true" />
          )}
          {trusted ? t("Trusted") : t("Untrusted")}
        </button>
        <Tooltip content={t("Export")} side="bottom">
          <Button variant="ghost" size="sm" iconOnly aria-label={t("Export")} onClick={onExport}>
            <Download size={15} strokeWidth={1.9} aria-hidden="true" />
          </Button>
        </Tooltip>
        <Tooltip content={t("Delete")} side="bottom">
          <Button variant="ghost" size="sm" iconOnly aria-label={t("Delete")} onClick={onDelete} className="scr-danger-ghost">
            <Trash2 size={15} strokeWidth={1.9} aria-hidden="true" />
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}

/**
 * Rodapé do script aberto: o estado do runtime à esquerda e, à direita, se há
 * mudança por salvar e o Save Script (vale para o código e para as Settings).
 */
export function ScriptFooter({
  runtime,
  dirty,
  saving,
  updatedAtMs,
  onSave,
}: {
  runtime: ScriptRuntimeState | null;
  dirty: boolean;
  saving: boolean;
  updatedAtMs: number;
  onSave: () => void;
}) {
  const t = useTr();
  const status = runtime?.status || "idle";
  return (
    <div className="scr-foot">
      {status === "running" ? (
        <div role="status" className="scr-foot-status" data-tone="running">
          <CheckCircle2 size={14} strokeWidth={2} aria-hidden="true" />
          <span>{t("Script running")}</span>
        </div>
      ) : status === "error" ? (
        <div role="status" className="scr-foot-status" data-tone="error">
          <AlertCircle size={14} strokeWidth={2} aria-hidden="true" />
          <span>{runtime?.lastError || t("Script error")}</span>
        </div>
      ) : (
        <div role="status" className="scr-foot-status">
          <span>{t("Script idle")}</span>
        </div>
      )}

      <div className="scr-foot-save" data-dirty={dirty}>
        <span>
          {dirty
            ? t("Unsaved changes")
            : t("Saved at {{time}}", {
                time: new Date(updatedAtMs).toLocaleTimeString([], {
                  hour12: false,
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              })}
        </span>
        <Button variant={dirty ? "tinted" : "secondary"} size="sm" onClick={onSave} disabled={!dirty || saving}>
          {saving ? t("Saving...") : t("Save Script")}
        </Button>
      </div>
    </div>
  );
}

/** Nenhum script aberto: o que fazer e o que um script é (automatiza o app, não o jogo). */
export function ScriptEmptyState() {
  const t = useTr();
  return (
    <div className="scr-empty">
      <span aria-hidden="true" className="scr-empty-icon">
        <FileCode2 size={22} strokeWidth={1.7} />
      </span>
      <div className="scr-empty-title">{t("Select a script or create a new one")}</div>
      <p className="scr-empty-text">{t("Scripts are for advanced users. They automate this app, not the Roblox game.")}</p>
    </div>
  );
}
