import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Pencil, Play, Plus, Save, Trash2, UsersRound } from "lucide-react";
import { useTr } from "../../i18n/text";
import { useConfirm, usePrompt } from "../../hooks/usePrompt";
import { CodeEditor } from "../editor/CodeEditor";
import { lua } from "../editor/luaLanguage";
import { Button } from "../ui/Button";

/** A script of the Nexus library (`NexusScripts.json`). */
export interface NexusScript {
  id: string;
  name: string;
  content: string;
}

/** What the panel needs of each account on the Nexus list. */
export interface ScriptAccount {
  username: string;
  label: string;
  auto_scripts: string[];
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Editor de scripts do Nexus em abas (dono, 01/12/2026), na aba Control. Cada aba é um script da biblioteca, guardado
 * pelo backend: criar, renomear, apagar e salvar (Ctrl+S). "Run on ticked" manda o script da aba para as contas
 * marcadas que estão online; "Runs on connect for" abre a lista de contas que rodam este script ao conectar — o mesmo
 * dado que o painel de cada conta mostra pelo outro lado.
 */
export function NexusScripts({
  scripts,
  accounts,
  reloadScripts,
  refreshAccounts,
  toast,
  targets,
}: {
  scripts: NexusScript[];
  accounts: ScriptAccount[];
  reloadScripts: () => Promise<NexusScript[]>;
  refreshAccounts: () => Promise<void>;
  toast: (message: string) => void;
  /** Quantas contas marcadas estão conectadas (quem recebe o "Run on ticked"); ausente = não se sabe. */
  targets?: number;
}) {
  const t = useTr();
  const prompt = usePrompt();
  const confirm = useConfirm();
  const [openId, setOpenId] = useState<string | null>(null);
  // Texto ainda não salvo de cada aba.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [showAccounts, setShowAccounts] = useState(false);

  const open = scripts.find((s) => s.id === openId) ?? scripts[0] ?? null;
  const text = open ? (drafts[open.id] ?? open.content) : "";
  const dirty = (script: NexusScript) => drafts[script.id] !== undefined && drafts[script.id] !== script.content;
  const users = useMemo(
    () => (open ? accounts.filter((a) => a.auto_scripts.includes(open.id)).map((a) => a.username) : []),
    [accounts, open]
  );

  async function save(script: NexusScript, changes: { name?: string; content?: string } = {}) {
    try {
      await invoke("save_nexus_script", {
        id: script.id,
        name: changes.name ?? script.name,
        content: changes.content ?? drafts[script.id] ?? script.content,
      });
      setDrafts((current) => {
        const next = { ...current };
        delete next[script.id];
        return next;
      });
      await reloadScripts();
    } catch (error) {
      toast(t("Error: {{error}}", { error: errorText(error) }));
    }
  }

  async function create() {
    try {
      const created = await invoke<NexusScript>("save_nexus_script", {
        id: null,
        name: t("Script {{count}}", { count: scripts.length + 1 }),
        content: "",
      });
      await reloadScripts();
      setOpenId(created.id);
    } catch (error) {
      toast(t("Error: {{error}}", { error: errorText(error) }));
    }
  }

  async function rename(script: NexusScript) {
    const name = await prompt(t("Script name"), script.name, { maxLength: 80 });
    if (name === null || !name.trim() || name.trim() === script.name) return;
    await save(script, { name: name.trim() });
  }

  async function remove(script: NexusScript) {
    const runs = accounts.filter((a) => a.auto_scripts.includes(script.id)).length;
    const question =
      runs > 0
        ? t("Delete {{name}}? It also stops running on connect for {{count}} account(s).", { name: script.name, count: runs })
        : t("Delete {{name}}?", { name: script.name });
    if (!(await confirm(question, true))) return;
    try {
      await invoke("delete_nexus_script", { id: script.id });
      setDrafts((current) => {
        const next = { ...current };
        delete next[script.id];
        return next;
      });
      setOpenId(null);
      await reloadScripts();
      await refreshAccounts();
    } catch (error) {
      toast(t("Error: {{error}}", { error: errorText(error) }));
    }
  }

  async function run() {
    if (!text.trim()) return;
    // Sem ninguém para receber, o envio não fazia nada e a tela não dizia (teste no exe, 02/12/2026).
    if (targets === 0) {
      toast(t("No ticked account is connected. Tick accounts that are online first."));
      return;
    }
    try {
      await invoke("nexus_send_command", { message: `execute ${text}` });
    } catch (error) {
      toast(t("Error: {{error}}", { error: errorText(error) }));
    }
  }

  async function setRunsOnConnect(username: string, on: boolean) {
    if (!open) return;
    const next = on ? [...users, username] : users.filter((name) => name !== username);
    try {
      await invoke("set_nexus_script_accounts", { id: open.id, usernames: next });
    } catch (error) {
      toast(t("Error: {{error}}", { error: errorText(error) }));
    }
    await refreshAccounts();
  }

  if (!open) {
    return (
      <div className="nx-scripts-empty">
        <p>{t("No scripts yet. A script here can run on the ticked accounts, or on an account every time it connects.")}</p>
        <Button size="sm" variant="tinted" onClick={() => void create()}>
          <Plus size={14} aria-hidden="true" />
          {t("New script")}
        </Button>
      </div>
    );
  }

  return (
    <div className="nx-scripts" data-testid="nexus-scripts">
      <div className="nx-script-tabs" role="tablist" aria-label={t("Scripts")}>
        {scripts.map((script) => (
          <button
            key={script.id}
            type="button"
            role="tab"
            aria-selected={script.id === open.id}
            className="nx-script-tab"
            title={script.name}
            onClick={() => {
              setOpenId(script.id);
              setShowAccounts(false);
            }}
          >
            <span className="nx-script-tab-name">{script.name}</span>
            {dirty(script) ? <span className="nx-script-dirty" aria-label={t("Has changes")} /> : null}
          </button>
        ))}
        <Button size="sm" variant="ghost" iconOnly aria-label={t("New script")} title={t("New script")} onClick={() => void create()}>
          <Plus size={14} aria-hidden="true" />
        </Button>
      </div>

      <div className="nx-script-editor">
        <CodeEditor
          docKey={open.id}
          value={text}
          language={lua()}
          ariaLabel={t("Script {{name}}", { name: open.name })}
          onChange={(value) => setDrafts((current) => ({ ...current, [open.id]: value }))}
          onSave={() => void save(open)}
        />
      </div>

      <div className="nx-script-bar">
        <Button size="sm" variant="tinted" disabled={!text.trim()} onClick={() => void run()}>
          <Play size={14} aria-hidden="true" />
          {t("Run on ticked")}
        </Button>
        <Button size="sm" disabled={!dirty(open)} onClick={() => void save(open)}>
          <Save size={14} aria-hidden="true" />
          {t("Save")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={showAccounts}
          onClick={() => setShowAccounts((v) => !v)}
        >
          <UsersRound size={14} aria-hidden="true" />
          {t("Runs on connect for: {{count}} accounts", { count: users.length })}
        </Button>
        <span className="nx-script-bar-spacer" />
        <Button size="sm" variant="ghost" iconOnly aria-label={t("Rename")} title={t("Rename")} onClick={() => void rename(open)}>
          <Pencil size={14} aria-hidden="true" />
        </Button>
        <Button size="sm" variant="ghost" iconOnly aria-label={t("Delete")} title={t("Delete")} onClick={() => void remove(open)}>
          <Trash2 size={14} aria-hidden="true" />
        </Button>
      </div>

      {showAccounts ? (
        <div className="nx-script-accounts" role="group" aria-label={t("Runs on connect for")}>
          {accounts.length === 0 ? (
            <p className="nx-help-text">{t("No account here yet")}</p>
          ) : (
            accounts.map((account) => (
              <label key={account.username} className="nx-script-account">
                <input
                  type="checkbox"
                  className="nx-check"
                  checked={users.includes(account.username)}
                  onChange={(event) => void setRunsOnConnect(account.username, event.target.checked)}
                />
                <span>{account.label}</span>
              </label>
            ))
          )}
          {dirty(open) ? <p className="nx-help-text">{t("Save the script first: accounts run the saved version.")}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
