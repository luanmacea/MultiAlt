import type { RefObject } from "react";
import { ChevronDown, FileCode2, FilePlus2, Link2, MessagesSquare, MonitorDot, Plus, Search, ShieldCheck, Upload } from "lucide-react";
import { useTr } from "../../i18n/text";
import { Button } from "../ui/Button";
import type { ManagedScript, ScriptRuntimeState } from "../../scripting/types";

export type ScriptTemplateKind = "blank" | "monitor" | "discord" | "hub";

/**
 * A biblioteca da página Scripts (modo JavaScript): criar e importar no alto,
 * a busca com o filtro "Running" e a lista. Cada linha diz o estado do script
 * (ponto e palavra), o nome e a descrição; confiável ganha o escudo.
 *
 * Só desenho: os dados e as ações vêm da página (ScriptsPage), que guarda os
 * workers. O menu New e o menu de contexto continuam controlados por ela (a
 * pilha de Escape e o clique fora moram lá).
 */
export function ScriptLibrary({
  scripts,
  runtimeByScript,
  loaded,
  selectedId,
  onSelect,
  onContextMenu,
  query,
  onQueryChange,
  runningOnly,
  onRunningOnlyChange,
  newMenuOpen,
  onNewMenuOpenChange,
  newMenuRef,
  onCreate,
  importRef,
  onImportFile,
}: {
  /** Já filtrados e ordenados. */
  scripts: ManagedScript[];
  runtimeByScript: Record<string, ScriptRuntimeState>;
  loaded: boolean;
  selectedId: string | null;
  onSelect: (scriptId: string) => void;
  onContextMenu: (scriptId: string, x: number, y: number) => void;
  query: string;
  onQueryChange: (query: string) => void;
  runningOnly: boolean;
  onRunningOnlyChange: (next: boolean) => void;
  newMenuOpen: boolean;
  onNewMenuOpenChange: (open: boolean) => void;
  newMenuRef: RefObject<HTMLDivElement | null>;
  onCreate: (kind: ScriptTemplateKind) => void;
  importRef: RefObject<HTMLInputElement | null>;
  onImportFile: (file: File) => void;
}) {
  const t = useTr();

  function create(kind: ScriptTemplateKind) {
    onNewMenuOpenChange(false);
    onCreate(kind);
  }

  return (
    <aside data-tour="scripts-list" aria-label={t("Scripts")} className="scr-lib">
      <div className="scr-lib-tools">
        <div className="scr-lib-row">
          <div ref={newMenuRef} className="relative">
            <Button
              data-tour="scripts-new"
              variant="tinted"
              size="sm"
              aria-haspopup="menu"
              aria-expanded={newMenuOpen}
              onClick={() => onNewMenuOpenChange(!newMenuOpen)}
            >
              <Plus size={14} strokeWidth={2.2} aria-hidden="true" />
              {t("New")}
              <ChevronDown
                size={13}
                strokeWidth={2}
                aria-hidden="true"
                className={`transition-transform duration-200 ${newMenuOpen ? "rotate-180" : ""}`}
              />
            </Button>

            {newMenuOpen && (
              <div role="menu" className="ui-popover scr-menu animate-scale-in">
                <button type="button" role="menuitem" className="ui-menu-item" onClick={() => create("blank")}>
                  <FilePlus2 size={15} strokeWidth={1.9} aria-hidden="true" />
                  {t("New Script")}
                </button>
                <div role="separator" className="ui-menu-sep" />
                <button type="button" role="menuitem" className="ui-menu-item" onClick={() => create("monitor")}>
                  <MonitorDot size={15} strokeWidth={1.9} aria-hidden="true" />
                  {t("Window Monitor Template")}
                </button>
                <button type="button" role="menuitem" className="ui-menu-item" onClick={() => create("discord")}>
                  <MessagesSquare size={15} strokeWidth={1.9} aria-hidden="true" />
                  {t("Discord Bridge Template")}
                </button>
                <button type="button" role="menuitem" className="ui-menu-item" onClick={() => create("hub")}>
                  <Link2 size={15} strokeWidth={1.9} aria-hidden="true" />
                  {t("Hub Link Template")}
                </button>
              </div>
            )}
          </div>

          <Button variant="ghost" size="sm" onClick={() => importRef.current?.click()}>
            <Upload size={14} strokeWidth={2} aria-hidden="true" />
            {t("Import")}
          </Button>
          <input
            ref={importRef}
            type="file"
            accept=".js,.txt,.ram-script"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              onImportFile(file);
            }}
          />

          <span className="scr-lib-count">
            {scripts.length} {t("items")}
          </span>
        </div>

        <div className="scr-lib-row">
          <div className="scr-search">
            <Search size={14} strokeWidth={1.9} aria-hidden="true" />
            <input
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder={t("Search scripts")}
              aria-label={t("Search scripts")}
              className="ui-field ui-field-sm"
            />
          </div>
          <Button
            variant="secondary"
            size="sm"
            aria-pressed={runningOnly}
            onClick={() => onRunningOnlyChange(!runningOnly)}
          >
            <span
              aria-hidden="true"
              className={runningOnly ? "ui-dot" : "ui-dot ui-dot-ring"}
              style={{ ["--dot" as string]: "var(--status-ingame)" }}
            />
            {t("Running")}
          </Button>
        </div>
      </div>

      <div className="scr-list">
        {scripts.map((script) => (
          <ScriptLibraryItem
            key={script.id}
            script={script}
            runtime={runtimeByScript[script.id]}
            selected={selectedId === script.id}
            onSelect={() => onSelect(script.id)}
            onContextMenu={(x, y) => onContextMenu(script.id, x, y)}
          />
        ))}
        {scripts.length === 0 && (
          <div className="scr-list-empty">
            <FileCode2 size={22} strokeWidth={1.7} aria-hidden="true" />
            {loaded ? t("No scripts found") : t("Loading scripts...")}
          </div>
        )}
      </div>
    </aside>
  );
}

/** O estado de um script numa palavra, do mais importante para o menos. */
function scriptState(script: ManagedScript, runtime: ScriptRuntimeState | undefined) {
  if (runtime?.status === "running") return { tone: "running", label: "running", dot: "var(--status-ingame)" } as const;
  if (runtime?.status === "error" || runtime?.lastError) {
    return { tone: "error", label: "error", dot: "var(--status-invalid)" } as const;
  }
  if (!script.enabled) return { tone: "off", label: "disabled", dot: "var(--status-idle)" } as const;
  return { tone: "idle", label: "idle", dot: "var(--status-idle)" } as const;
}

function ScriptLibraryItem({
  script,
  runtime,
  selected,
  onSelect,
  onContextMenu,
}: {
  script: ManagedScript;
  runtime: ScriptRuntimeState | undefined;
  selected: boolean;
  onSelect: () => void;
  onContextMenu: (x: number, y: number) => void;
}) {
  const t = useTr();
  const state = scriptState(script, runtime);
  return (
    <button
      type="button"
      aria-current={selected || undefined}
      onClick={onSelect}
      onContextMenu={(event) => {
        event.preventDefault();
        onContextMenu(event.clientX, event.clientY);
      }}
      className="scr-item"
    >
      <span
        aria-hidden="true"
        className={state.tone === "off" ? "ui-dot ui-dot-ring" : "ui-dot"}
        style={{ ["--dot" as string]: state.dot }}
      />
      <span className="scr-item-main">
        <span className="scr-item-top">
          <span className="scr-item-name">{script.name}</span>
          {script.trusted ? (
            <ShieldCheck
              size={13}
              strokeWidth={2}
              role="img"
              aria-label={t("Trusted")}
              className="scr-item-trusted"
            />
          ) : null}
          <span className="scr-item-state" data-tone={state.tone}>
            {t(state.label)}
          </span>
        </span>
        <span className="scr-item-desc">{script.description || t("No description")}</span>
      </span>
    </button>
  );
}
