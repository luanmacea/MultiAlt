import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, Copy } from "lucide-react";
import { useTr } from "../../../i18n/text";
import type { UseSettingsReturn } from "../../../hooks/useSettings";
import { Button } from "../../ui/Button";
import { Select } from "../../ui/Select";
import { SettingRow } from "../settingsLayout";
import { shortHash, type VersionEntry } from "./versionsShared";

/**
 * Um executor da lista de terceiros (`versions_executor_list`) e a build do Roblox em que ele roda. A lista só é pedida
 * quando a pessoa clica para carregá-la (decisão do dono, 09/12/2026): abrir Settings › Versions não fala com ela.
 */
export interface ExecutorChoice {
  name: string;
  versionHash: string;
  /** Roda na build atual do Roblox. */
  upToDate: boolean;
}

/** Onde a escolha fica (`[Versions]` do INI): o executor, a build que ele pedia e a mudança já perguntada. */
export const EXECUTOR_KEYS = {
  name: "ExecutorName",
  hash: "ExecutorVersionHash",
  asked: "ExecutorAskedHash",
} as const;

/**
 * O executor escolhido mudou de build desde a escolha (a lista carregada manda outra) e ainda não se perguntou sobre esta:
 * a tela oferece trocar uma vez (ideia 75: nunca em silêncio a cada launch, como o Claudestrap).
 */
export function executorChange(
  list: ExecutorChoice[],
  savedName: string,
  savedHash: string,
  askedHash: string
): ExecutorChoice | null {
  if (!savedName) return null;
  const entry = list.find((e) => e.name.toLowerCase() === savedName.toLowerCase());
  if (!entry) return null;
  const hash = entry.versionHash.toLowerCase();
  if (hash === savedHash.toLowerCase() || hash === askedHash.toLowerCase()) return null;
  return entry;
}

/** Exemplo de hash no campo (não é texto para traduzir). */
const EXAMPLE_HASH = "version-2c6fd5e09aaf4cfa";
/** Apelido que a versão instalada pelo atalho recebe no catálogo. */
const EXECUTOR_LABEL = "Executor";

/** O hash de build (`version-` e 16 caracteres hexa) de um texto: o hash colado ou um caminho de pasta que o tenha. */
export function executorVersionHash(text: string): string | null {
  const match = /version-[0-9a-f]{16}/i.exec(text);
  return match ? match[0].toLowerCase() : null;
}

export function versionIdOf(version: Pick<VersionEntry, "channel" | "versionHash">): string {
  return `${version.channel}:${version.versionHash}`;
}

/** O nome que a tela mostra para uma versão instalada. */
export function versionName(version: VersionEntry): string {
  return version.userLabel ?? `${version.channel} · ${version.displayVersion ?? shortHash(version.versionHash)}`;
}

/** A pasta da versão com um botão de copiar: é o que se cola no executor. */
export function VersionFolder({ path }: { path: string }) {
  const t = useTr();
  const [copied, setCopied] = useState(false);
  return (
    <div className="ver-folder">
      <code title={path}>{path}</code>
      <Button
        size="sm"
        variant="ghost"
        aria-label={t("Copy the folder")}
        onClick={() =>
          void navigator.clipboard
            ?.writeText(path)
            .then(() => setCopied(true))
            .catch(() => {})
        }
      >
        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        {copied ? t("Copied") : t("Copy")}
      </Button>
    </div>
  );
}

/**
 * "Meu executor precisa de uma versão específica" (cliente PRO com o Volt, 01/12/2026: o executor só roda numa versão
 * velha). A pessoa cola o hash ou uma pasta que o tenha; o app instala a versão pelo catálogo (se ainda não tiver), a
 * põe como padrão e a mantém de propósito: o launch e o Auto Rejoin abrem nela sem perguntar. A pasta aparece com um
 * botão de copiar, para colar no executor.
 */
export function ExecutorVersion({
  installed,
  onChanged,
  settings,
}: {
  installed: VersionEntry[];
  onChanged: () => Promise<void> | void;
  /** Para guardar o executor escolhido; sem ele, só o campo de colar. */
  settings?: UseSettingsReturn;
}) {
  const t = useTr();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<VersionEntry | null>(null);
  const [executors, setExecutors] = useState<ExecutorChoice[] | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  // A lista de terceiros, só pelo clique (nunca ao montar). Fora do ar: fica o campo de colar o hash (ideia 75).
  async function loadExecutors() {
    setListLoading(true);
    setListFailed(false);
    try {
      const list = await invoke<ExecutorChoice[]>("versions_executor_list");
      const valid = Array.isArray(list) ? list.filter((e) => e && typeof e.name === "string" && executorVersionHash(e.versionHash ?? "")) : [];
      setExecutors(valid);
      setListFailed(valid.length === 0);
    } catch {
      setListFailed(true);
    } finally {
      setListLoading(false);
    }
  }

  const savedName = settings?.get("Versions", EXECUTOR_KEYS.name, "") ?? "";
  const savedHash = settings?.get("Versions", EXECUTOR_KEYS.hash, "") ?? "";
  const askedHash = settings?.get("Versions", EXECUTOR_KEYS.asked, "") ?? "";
  const list = executors ?? [];
  const chosen = list.find((e) => e.name.toLowerCase() === savedName.toLowerCase()) ?? null;
  const change = executorChange(list, savedName, savedHash, askedHash);

  /** Escolheu o executor: guarda e deixa a build dele como padrão (instalada e mantida); na build atual, nada a instalar. */
  async function pickExecutor(name: string) {
    const entry = list.find((e) => e.name === name);
    if (!entry || !settings) return;
    const hash = entry.versionHash.toLowerCase();
    void settings.set("Versions", EXECUTOR_KEYS.name, entry.name);
    void settings.set("Versions", EXECUTOR_KEYS.hash, hash);
    void settings.set("Versions", EXECUTOR_KEYS.asked, hash);
    setProblem(null);
    setDone(null);
    if (entry.upToDate) {
      // Uma versão velha que este atalho tinha posto como padrão deixa de ser: o executor roda na atual.
      const current = settings.get("Versions", "DefaultVersion", "");
      const pinnedHere = installed.find((v) => versionIdOf(v) === current && v.userLabel === EXECUTOR_LABEL);
      if (pinnedHere) {
        try {
          await invoke("versions_set_default", { versionId: null });
        } catch {
          // O padrão antigo fica; a escolha do executor já está guardada.
        }
        await onChanged();
      }
      setNote(t("{{name}} runs on the current Roblox: nothing to install, MultiAlt opens the current version.", { name: entry.name }));
      return;
    }
    setNote(t("{{name}} runs on an older Roblox ({{version}}): MultiAlt installs it and opens every account with it.", {
      name: entry.name,
      version: shortHash(hash),
    }));
    await applyHash(hash);
  }

  /** "Agora não": esta mudança do executor não é perguntada de novo. */
  function dismissChange(entry: ExecutorChoice) {
    void settings?.set("Versions", EXECUTOR_KEYS.asked, entry.versionHash.toLowerCase());
  }

  async function applyVersion() {
    const hash = executorVersionHash(text);
    if (!hash) {
      setProblem(t("Paste the version your executor needs (version- and 16 letters or numbers), or a folder path that has it."));
      return;
    }
    await applyHash(hash);
  }

  async function applyHash(hash: string) {
    setProblem(null);
    setDone(null);
    setBusy(true);
    try {
      const entry =
        installed.find((v) => v.versionHash.toLowerCase() === hash) ??
        (await invoke<VersionEntry>("versions_install", {
          installId: `executor-${Date.now()}`,
          channel: "LIVE",
          versionHash: hash,
          label: EXECUTOR_LABEL,
          displayVersion: null,
        }));
      const versionId = versionIdOf(entry);
      await invoke("versions_set_default", { versionId });
      await invoke("versions_set_keep_outdated", { versionId, keep: true });
      setDone(entry);
      setText("");
      await onChanged();
    } catch (error) {
      setProblem(t("Could not set up this version: {{error}}", { error: String(error) }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingRow
      label={t("My executor needs a specific version")}
      description={t(
        "Paste the version your executor asks for, or its folder. MultiAlt installs it, opens every account with it (Auto Rejoin too) and stops asking about it."
      )}
      control={null}
      below={
        <div className="ver-executor">
          {settings && list.length === 0 ? (
            <div className="ver-executor-row">
              <Button size="sm" variant="ghost" disabled={listLoading} onClick={() => void loadExecutors()}>
                {listLoading ? t("Loading...") : t("Load the executor list")}
              </Button>
            </div>
          ) : null}
          {list.length > 0 ? (
            <div className="ver-executor-row">
              <Select
                ariaLabel={t("Your executor")}
                value={chosen?.name ?? ""}
                options={[
                  { value: "", label: t("Choose your executor"), disabled: true },
                  ...list.map((e) => ({ value: e.name, label: e.name })),
                ]}
                onChange={(name) => void pickExecutor(name)}
                disabled={busy}
              />
            </div>
          ) : null}
          {listFailed && settings ? (
            <p className="ver-executor-note">
              {t("The executor list is not available right now. Paste the version your executor needs below.")}
            </p>
          ) : null}
          {note ? (
            <p role="status" className="ver-executor-note">
              {note}
            </p>
          ) : null}
          {change ? (
            <div role="status" className="ver-executor-change" data-testid="executor-change">
              <p>
                {change.upToDate
                  ? t("{{name}} now runs on the current Roblox.", { name: change.name })
                  : t("{{name}} now needs Roblox {{version}}.", { name: change.name, version: shortHash(change.versionHash) })}
              </p>
              <Button size="sm" variant="tinted" disabled={busy} onClick={() => void pickExecutor(change.name)}>
                {t("Use it")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => dismissChange(change)}>
                {t("Not now")}
              </Button>
            </div>
          ) : null}
          <div className="ver-executor-row">
            <input
              type="text"
              value={text}
              aria-label={t("Version or folder")}
              placeholder={EXAMPLE_HASH}
              spellCheck={false}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void applyVersion();
              }}
              className="ui-field ui-field-sm min-w-0 flex-1 ver-mono"
            />
            <Button size="sm" variant="tinted" disabled={busy || !text.trim()} onClick={() => void applyVersion()}>
              {busy ? t("Installing…") : t("Use this version")}
            </Button>
          </div>
          {problem ? (
            <p role="alert" className="ver-problem">
              {problem}
            </p>
          ) : null}
          {done ? (
            <div role="status" className="ver-done">
              <p>
                {t("{{name}} is now the default and is kept on purpose. Folder for your executor:", {
                  name: versionName(done),
                })}
              </p>
              <VersionFolder path={done.installPath} />
            </div>
          ) : null}
        </div>
      }
    />
  );
}
