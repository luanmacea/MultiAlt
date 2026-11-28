import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { ChevronRight, Copy, Plus, Power, Send, Trash2 } from "lucide-react";
import { useStore } from "../../store.tsx";
import { useTr as useText } from "../../i18n/text.ts";
import { useAccountLabel } from "../../hooks/useAccountLabel";
import { useListSelection } from "../../hooks/useListSelection";
import { useGameIdentity } from "../../hooks/useGameIdentity";
import { REPO_URL } from "../../repo";
import { PageShell } from "./PageShell";
import { Button } from "../ui/Button";
import { Toggle } from "../ui/Toggle.tsx";
import { NumberField } from "../ui/NumberField.tsx";
import { NumericInput } from "../ui/NumericInput";
import { Select } from "../ui/Select.tsx";
import { SectionLabel } from "../ui/SectionLabel";
import { Divider } from "../ui/Divider";
import { GameBadge } from "../ui/GameBadge";
import { SettingRow, SettingsCallout, SettingsPane } from "../settings/settingsLayout";
import { TextField } from "../ui/TextField.tsx";

/* ------------------------------------------------------------------ */
/* What the backend sends (commands of src-tauri/src/commands/services.rs) */
/* ------------------------------------------------------------------ */

interface NexusStatus {
  running: boolean;
  port: number | null;
  connected_count: number;
}

interface NexusAccount
  extends Record<"username" | "auto_execute" | "job_id" | "status" | "in_game_job_id", string>,
    Record<"place_id" | "relaunch_delay", number>,
    Record<"auto_relaunch" | "is_checked", boolean> {}

interface NexusElement {
  name: string;
  element_type: string;
  content: string;
  size: [number, number] | null;
  margin: [number, number, number, number] | null;
  decimal_places: number | null;
  increment: string | null;
  value: string;
  is_newline: boolean;
}

const POLL_MS = 2000;
const STOPPED: NexusStatus = { running: false, port: null, connected_count: 0 };
const NEXUS_EVENTS = [
  "nexus-log",
  "nexus-account-connected",
  "nexus-account-disconnected",
  "nexus-element-created",
  "nexus-element-newline",
] as const;

/** Reading/help column width (wideLayout.test.ts lists it as allowed). */
const NARROW_COLUMN = "max-w-[760px] 2xl:max-w-[920px]";

type Tab = "control" | "settings" | "help";
type Toast = (message: string) => void;
type Translate = ReturnType<typeof useText>;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function updateAccount(account: NexusAccount): Promise<unknown> {
  return invoke("update_nexus_account", { account });
}

/* ------------------------------------------------------------------ */
/* Page                                                                 */
/* ------------------------------------------------------------------ */

export function NexusPage({ active, onLeave }: { active: boolean; onLeave: () => void }) {
  // Mounted all the time; the body (polling, listeners) only while active.
  return active ? <NexusPageBody onLeave={onLeave} /> : null;
}

function NexusPageBody({ onLeave }: { onLeave: () => void }) {
  const t = useText();
  const { addToast, settings } = useStore();
  const [tab, setTab] = useState<Tab>("control");
  const [status, setStatus] = useState<NexusStatus>(STOPPED);
  const [accounts, setAccounts] = useState<NexusAccount[]>([]);
  const [elements, setElements] = useState<NexusElement[]>([]);
  const [log, setLog] = useState<string[]>([]);
  // [AccountControl], read once when the page opens.
  const [config, setConfig] = useState<Record<string, string>>(() => ({ ...(settings?.AccountControl ?? {}) }));

  const refresh = useCallback(async () => {
    try {
      const [nextStatus, nextAccounts, nextElements, nextLog] = await Promise.all([
        invoke<NexusStatus>("get_nexus_status"),
        invoke<NexusAccount[]>("get_nexus_accounts"),
        invoke<NexusElement[]>("get_nexus_elements"),
        invoke<string[]>("get_nexus_log"),
      ]);
      setStatus(nextStatus ?? STOPPED);
      setAccounts(Array.isArray(nextAccounts) ? nextAccounts : []);
      setElements(Array.isArray(nextElements) ? nextElements : []);
      setLog(Array.isArray(nextLog) ? nextLog : []);
    } catch {
      // The next poll tries again.
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    let alive = true;
    const unlisteners: UnlistenFn[] = [];
    for (const name of NEXUS_EVENTS) {
      void listen<{ message?: string }>(name, (event) => {
        if (name === "nexus-log") {
          const message = event.payload?.message;
          if (typeof message === "string") setLog((lines) => [...lines, message]);
        } else {
          void refresh();
        }
      }).then((unlisten) => {
        // Closed before the subscription came back: drop it right away.
        if (alive) unlisteners.push(unlisten);
        else unlisten();
      });
    }
    return () => {
      alive = false;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [refresh]);

  async function toggleServer() {
    try {
      if (status.running) {
        await invoke("stop_nexus_server");
        addToast(t("Nexus is off"));
      } else {
        const port = await invoke<number>("start_nexus_server");
        addToast(t("Nexus started on port {{port}}", { port }));
      }
    } catch (error) {
      addToast(t("Error: {{error}}", { error: errorText(error) }));
    }
    await refresh();
  }

  const configuredPort = Number.parseInt(config.NexusPort ?? "", 10) || 5242;
  const livePort = status.running && status.port ? status.port : configuredPort;

  const tabs: Array<[Tab, string]> = [
    ["control", "Control Panel"],
    ["settings", "Settings"],
    ["help", "Help"],
  ];

  return (
    <PageShell
      title={t("Nexus")}
      description={t("Account Control")}
      dataTour="nexus-page"
      onLeave={onLeave}
      bodyClassName={tab === "control" ? "flex overflow-hidden" : "nx-pane"}
      actions={
        <>
          <span role="status" className="nx-status" data-on={status.running ? "true" : "false"}>
            <span
              aria-hidden="true"
              className={`h-2 w-2 rounded-full ${status.running ? "bg-emerald-400" : "bg-zinc-500"}`}
            />
            {status.running
              ? t("Port {{port}}: {{count}} connected", { port: status.port ?? livePort, count: status.connected_count })
              : t("Offline")}
          </span>
          <Button variant={status.running ? "danger" : "success"} onClick={() => void toggleServer()}>
            <Power size={15} aria-hidden="true" />
            {status.running ? t("Stop") : t("Start")}
          </Button>
        </>
      }
      toolbar={
        <div className="nx-tabs">
          <div className="ui-seg">
            {tabs.map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="ui-seg-item"
                aria-pressed={tab === id}
                onClick={() => setTab(id)}
              >
                {t(label)}
              </button>
            ))}
          </div>
        </div>
      }
    >
      {tab === "control" && (
        <ControlPanel
          accounts={accounts}
          elements={elements}
          log={log}
          setLog={setLog}
          refresh={refresh}
          toast={addToast}
        />
      )}
      {tab === "settings" && (
        <div className="nx-pane-inner pt-5">
          <SettingsTab config={config} setConfig={setConfig} />
        </div>
      )}
      {tab === "help" && (
        <div className="nx-pane-inner">
          <HelpTab port={livePort} toast={addToast} />
        </div>
      )}
    </PageShell>
  );
}

/* ------------------------------------------------------------------ */
/* Collapsible group                                                   */
/* ------------------------------------------------------------------ */

function Collapsible({
  title,
  defaultOpen = false,
  actions,
  className = "",
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  actions?: ReactNode;
  /** Classes of the outer block (`nx-section`, `nx-section-fill`...). */
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  // Closing lets the content fade before it leaves the page.
  const [shown, setShown] = useState(defaultOpen);
  const timer = useRef<number | null>(null);

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  function toggle() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    if (open) {
      setOpen(false);
      timer.current = window.setTimeout(() => setShown(false), 150);
    } else {
      setShown(true);
      setOpen(true);
    }
  }

  return (
    <div className={className}>
      <div className="nx-disclosure-head">
        <button type="button" aria-expanded={open} onClick={toggle} className="nx-disclosure-button">
          <ChevronRight size={14} aria-hidden="true" />
          {title}
        </button>
        {actions ? <div className="nx-disclosure-actions">{actions}</div> : null}
      </div>
      {shown && (
        <div className={`nx-disclosure-body transition-opacity duration-150 ${open ? "opacity-100" : "opacity-0"}`}>
          {children}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Control panel                                                        */
/* ------------------------------------------------------------------ */

interface MenuState {
  x: number;
  y: number;
  username: string;
}

function ControlPanel({
  accounts,
  elements,
  log,
  setLog,
  refresh,
  toast,
}: {
  accounts: NexusAccount[];
  elements: NexusElement[];
  log: string[];
  setLog: (lines: string[]) => void;
  refresh: () => Promise<void>;
  toast: Toast;
}) {
  const t = useText();
  const label = useAccountLabel();
  const [selected, setSelected] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [command, setCommand] = useState("");
  const [script, setScript] = useState("");
  const [menu, setMenu] = useState<MenuState | null>(null);

  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;
  const nameOf = useCallback((username: string) => label({ Username: username, Alias: "" }), [label]);
  const selectedAccount = accounts.find((a) => a.username === selected) ?? null;
  const allTicked = accounts.length > 0 && accounts.every((a) => a.is_checked);

  /** Writes `is_checked` for the accounts whose state differs, one by one. */
  const tick = useCallback(
    async (usernames: string[], on: boolean) => {
      for (const username of usernames) {
        const account = accountsRef.current.find((a) => a.username === username);
        if (!account || account.is_checked === on) continue;
        try {
          await updateAccount({ ...account, is_checked: on });
        } catch {
          // Shown as it is on the next refresh.
        }
      }
      await refresh();
    },
    [refresh]
  );

  const order = useMemo(() => accounts.map((a) => a.username), [accounts]);
  const selection = useListSelection<string>({
    order,
    isSelected: (username) => accountsRef.current.find((a) => a.username === username)?.is_checked ?? false,
    apply: (usernames, on) => void tick(usernames, on),
  });

  async function addAccount() {
    const username = newName.trim();
    if (!username) return;
    try {
      await invoke("add_nexus_account", { username });
      setNewName("");
    } catch (error) {
      toast(t("Error: {{error}}", { error: errorText(error) }));
    }
    await refresh();
  }

  async function sendCommand() {
    if (!command.trim()) return;
    try {
      await invoke("nexus_send_command", { message: command });
      setCommand("");
    } catch (error) {
      toast(t("Error: {{error}}", { error: errorText(error) }));
    }
  }

  async function executeScript() {
    if (!script.trim()) return;
    try {
      await invoke("nexus_send_command", { message: `execute ${script}` });
    } catch (error) {
      toast(t("Error: {{error}}", { error: errorText(error) }));
    }
  }

  async function removeAccount(username: string) {
    try {
      await invoke("remove_nexus_accounts", { usernames: [username] });
    } catch (error) {
      toast(t("Error: {{error}}", { error: errorText(error) }));
    }
    if (selected === username) setSelected(null);
    await refresh();
  }

  function clearLog() {
    void invoke("clear_nexus_log").catch(() => {});
    setLog([]);
  }

  const menuAccount = menu ? accounts.find((a) => a.username === menu.username) : undefined;

  return (
    <div className="nx-control">
      <aside aria-label={t("Accounts")} className="nx-accounts">
        <div className="nx-accounts-head">
          <input
            type="checkbox"
            className="nx-check"
            aria-label={t("Select all")}
            checked={allTicked}
            onChange={() => void tick(order, !allTicked)}
          />
          <span className="nx-accounts-title">{t("Accounts")}</span>
          <span className="nx-count">{accounts.length}</span>
        </div>

        <div className="nx-list">
          {accounts.length === 0 ? (
            <p className="nx-empty">{t("No account here yet")}</p>
          ) : (
            accounts.map((account) => {
              const online = account.status === "Online";
              const name = nameOf(account.username);
              return (
                <div
                  key={account.username}
                  {...selection.rowProps(account.username)}
                  onClick={() => setSelected(account.username)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setSelected(account.username);
                    setMenu({ x: event.clientX, y: event.clientY, username: account.username });
                  }}
                  className="nx-row"
                  data-selected={selected === account.username ? "true" : undefined}
                >
                  <input
                    type="checkbox"
                    className="nx-check"
                    aria-label={name}
                    checked={account.is_checked}
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => selection.toggle(account.username, event.nativeEvent)}
                  />
                  <span
                    aria-hidden="true"
                    className={`h-2 w-2 shrink-0 rounded-full ${online ? "bg-emerald-400" : "bg-transparent"}`}
                  />
                  <span className="nx-row-name">{name}</span>
                  {online && account.in_game_job_id ? (
                    <span className="nx-row-job">{account.in_game_job_id.slice(0, 8)}</span>
                  ) : null}
                </div>
              );
            })
          )}
        </div>

        <div className="nx-add">
          <input
            type="text"
            value={newName}
            aria-label={t("Username")}
            placeholder={t("Username")}
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void addAccount();
            }}
            className="ui-field ui-field-sm min-w-0 flex-1"
          />
          <Button size="sm" onClick={() => void addAccount()}>
            <Plus size={14} aria-hidden="true" />
            {t("Add")}
          </Button>
        </div>
      </aside>

      <div className="nx-main">
        {selectedAccount && (
          <AccountEditor key={selectedAccount.username} account={selectedAccount} label={nameOf(selectedAccount.username)} refresh={refresh} />
        )}

        <div className={`nx-command${selectedAccount ? " mt-4" : ""}`}>
          <input
            type="text"
            value={command}
            aria-label={t("Command")}
            placeholder={t("Command")}
            onChange={(event) => setCommand(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void sendCommand();
            }}
            className="ui-field min-w-0 flex-1"
          />
          <Button variant="tinted" onClick={() => void sendCommand()}>
            <Send size={14} aria-hidden="true" />
            {t("Send")}
          </Button>
        </div>

        <Collapsible title={t("Script")} className="nx-section mt-4">
          <div>
            <textarea
              value={script}
              aria-label={t("Script")}
              placeholder={t("Lua script...")}
              onChange={(event) => setScript(event.target.value)}
              className="ui-field nx-script nx-mono"
            />
            <div className="nx-buttons">
              <Button size="sm" variant="tinted" onClick={() => void executeScript()}>
                {t("Execute")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setScript("")}>
                {t("Clear")}
              </Button>
            </div>
          </div>
        </Collapsible>

        {elements.length > 0 && (
          <div className="nx-section">
            <ClientControls elements={elements} />
          </div>
        )}

        <Collapsible
          title={t("Output")}
          defaultOpen
          className="nx-section nx-section-fill"
          actions={
            <Button size="sm" variant="ghost" onClick={clearLog}>
              {t("Clear")}
            </Button>
          }
        >
          <OutputLog lines={log} />
        </Collapsible>
      </div>

      {menu &&
        createPortal(
          <AccountMenu
            x={menu.x}
            y={menu.y}
            onClose={() => setMenu(null)}
            items={[
              {
                label: t("Copy the Job ID"),
                icon: <Copy size={14} aria-hidden="true" />,
                run: () => {
                  const job = menuAccount?.in_game_job_id;
                  if (job) void navigator.clipboard?.writeText(job).catch(() => {});
                },
              },
              {
                label: t("Remove"),
                icon: <Trash2 size={14} aria-hidden="true" />,
                run: () => void removeAccount(menu.username),
              },
            ]}
          />,
          document.body
        )}
    </div>
  );
}

/** Right-click menu of an account row, kept inside the window. */
function AccountMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number;
  y: number;
  items: Array<{ label: string; icon: ReactNode; run: () => void }>;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const margin = 8;
    const box = ref.current?.getBoundingClientRect();
    const width = box?.width ?? 0;
    const height = box?.height ?? 0;
    setPosition({
      left: Math.max(margin, Math.min(x, window.innerWidth - width - margin)),
      top: Math.max(margin, Math.min(y, window.innerHeight - height - margin)),
    });
  }, [x, y]);

  useEffect(() => {
    const close = () => onClose();
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("blur", close);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      role="menu"
      style={{ position: "fixed", left: position.left, top: position.top }}
      className="ui-popover z-[1000] min-w-[160px] p-1"
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className="ui-menu-item w-full"
          onClick={() => {
            item.run();
            onClose();
          }}
        >
          {item.icon}
          {item.label}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Selected account                                                     */
/* ------------------------------------------------------------------ */

type DraftField = "place" | "job" | "auto";

function placeText(placeId: number): string {
  return placeId ? String(placeId) : "";
}

/**
 * Place ID, Job ID and Auto Execute of the selected account. A field the user
 * is in (focused or typed into) is never overwritten by the 2-second refresh:
 * it is saved when the user leaves it, and only then follows the backend
 * again (decision D8).
 */
function AccountEditor({ account, label, refresh }: { account: NexusAccount; label: string; refresh: () => Promise<void> }) {
  const t = useText();
  const [drafts, setDrafts] = useState<Record<DraftField, string>>(() => ({
    place: placeText(account.place_id),
    job: account.job_id,
    auto: account.auto_execute,
  }));
  const editing = useRef(new Set<DraftField>());
  const latest = useRef(account);
  latest.current = account;
  const game = useGameIdentity(drafts.place);

  useEffect(() => {
    const fromBackend: Record<DraftField, string> = {
      place: placeText(account.place_id),
      job: account.job_id,
      auto: account.auto_execute,
    };
    setDrafts((current) => {
      const next = { ...current };
      for (const field of Object.keys(fromBackend) as DraftField[]) {
        if (!editing.current.has(field)) next[field] = fromBackend[field];
      }
      return next;
    });
  }, [account.place_id, account.job_id, account.auto_execute]);

  function edit(field: DraftField, value: string) {
    editing.current.add(field);
    setDrafts((current) => ({ ...current, [field]: value }));
  }

  async function save(field: DraftField) {
    const value = drafts[field];
    const base = latest.current;
    const next =
      field === "place"
        ? { ...base, place_id: Number.parseInt(value, 10) || 0 }
        : field === "job"
          ? { ...base, job_id: value }
          : { ...base, auto_execute: value };
    try {
      await updateAccount(next);
    } catch {
      // The field keeps what was typed; the next refresh shows the backend.
    }
    await refresh();
    editing.current.delete(field);
  }

  async function toggleAutoRelaunch() {
    try {
      await updateAccount({ ...latest.current, auto_relaunch: !latest.current.auto_relaunch });
    } catch {
      // Shown as it is on the next refresh.
    }
    await refresh();
  }

  const fieldProps = (field: DraftField) => ({
    value: drafts[field],
    onFocus: () => editing.current.add(field),
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => edit(field, event.target.value),
    onBlur: () => void save(field),
  });

  return (
    <section aria-label={label} className="nx-section">
      <div className="nx-account-head">
        <h2 className="nx-account-name">{label}</h2>
        <Toggle checked={account.auto_relaunch} onChange={() => void toggleAutoRelaunch()} label="Auto Relaunch" />
      </div>
      <div className="nx-fields">
        <label className="flex min-w-0 flex-col">
          <span className="nx-field-label">
            {t("Place ID")}
            {game ? <GameBadge name={game.name} iconUrl={game.iconUrl} placeId={game.placeId} iconSize={12} /> : null}
          </span>
          <input type="text" inputMode="numeric" className="ui-field ui-field-sm" {...fieldProps("place")} />
        </label>
        <label className="flex min-w-0 flex-col">
          <span className="nx-field-label">{t("Job ID")}</span>
          <input type="text" className="ui-field ui-field-sm nx-mono" {...fieldProps("job")} />
        </label>
      </div>
      <Collapsible title={t("Auto Execute")} className="mt-3">
        <textarea
          aria-label={t("Auto Execute")}
          placeholder={t("Script that runs when a client connects...")}
          className="ui-field nx-script nx-mono"
          {...fieldProps("auto")}
        />
      </Collapsible>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Controls the clients created                                         */
/* ------------------------------------------------------------------ */

function setElementValue(name: string, value: string) {
  void invoke("set_nexus_element_value", { name, value }).catch(() => {});
}

/** A client's text box; follows the backend while the user is not in it. */
function ElementTextBox({ element }: { element: NexusElement }) {
  const [text, setText] = useState(element.value);
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setText(element.value);
  }, [element.value]);

  return (
    <input
      type="text"
      aria-label={element.name}
      value={text}
      style={{ width: element.size?.[0] || 75 }}
      onFocus={() => (focused.current = true)}
      onBlur={() => (focused.current = false)}
      onChange={(event) => {
        setText(event.target.value);
        setElementValue(element.name, event.target.value);
      }}
      className="ui-field ui-field-sm"
    />
  );
}

function ClientControls({ elements }: { elements: NexusElement[] }) {
  return (
    <div className="nx-elements">
      {elements.map((element) => {
        if (element.is_newline) return <div key={element.name} aria-hidden="true" className="nx-elements-break" />;
        switch (element.element_type) {
          case "Button":
            return (
              <Button
                key={element.name}
                size="sm"
                onClick={() =>
                  void invoke("nexus_send_command", { message: `ButtonClicked:${element.name}` }).catch(() => {})
                }
              >
                {element.content}
              </Button>
            );
          case "TextBox":
            return <ElementTextBox key={element.name} element={element} />;
          case "Numeric": {
            const increment = Number.parseFloat(element.increment ?? "");
            const step = increment > 0 ? increment : 1;
            return (
              <NumericInput
                key={element.name}
                value={Number.parseFloat(element.value) || 0}
                onChange={(n) => setElementValue(element.name, String(n))}
                step={step}
                integer={(element.decimal_places ?? 0) <= 0}
                ariaLabel={element.name}
                containerClassName="relative w-24"
                className="ui-field ui-field-sm ui-field-number"
              />
            );
          }
          case "Label":
            return (
              <span key={element.name} className="nx-element-label">
                {element.content}
              </span>
            );
          default:
            return null;
        }
      })}
    </div>
  );
}

function OutputLog({ lines }: { lines: string[] }) {
  const t = useText();
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const box = ref.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [lines]);

  return (
    <div
      ref={ref}
      role="log"
      aria-label={t("Output")}
      className="nx-log"
    >
      {lines.length === 0 ? (
        <p className="nx-log-empty">{t("No output")}</p>
      ) : (
        lines.map((line, index) => (
          <div key={index} className="nx-log-line whitespace-pre-wrap">
            {line}
          </div>
        ))
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Settings tab ([AccountControl])                                      */
/* ------------------------------------------------------------------ */

/** The page's own fallbacks (they differ from the INI defaults; decision D6). */
const NUMBER_FALLBACKS: Record<string, number> = {
  RelaunchDelay: 30,
  LauncherDelay: 9,
  NexusPort: 5242,
  AutoMinimizeInterval: 30,
  AutoCloseInterval: 30,
  AutoCloseType: 0,
  MaxInstances: 10,
};

function SettingsTab({
  config,
  setConfig,
}: {
  config: Record<string, string>;
  setConfig: (update: (current: Record<string, string>) => Record<string, string>) => void;
}) {
  const t = useText();

  function save(key: string, value: string) {
    setConfig((current) => ({ ...current, [key]: value }));
    void invoke("update_setting", { section: "AccountControl", key, value }).catch(() => {});
  }

  const on = (key: string) => config[key] === "true";
  const num = (key: string) => Number.parseInt(config[key] ?? "", 10) || NUMBER_FALLBACKS[key] || 0;
  const toggle = (key: string, label: string) => (
    <Toggle checked={on(key)} onChange={(v) => save(key, v ? "true" : "false")} label={label} />
  );
  const number = (key: string, label: string, min: number, max: number, suffix?: string) => (
    <NumberField
      value={num(key)}
      onChange={(v) => save(key, String(v))}
      label={label}
      min={min}
      max={max}
      suffix={suffix}
    />
  );

  return (
    <div className={NARROW_COLUMN}>
      <SettingsPane>
        <SectionLabel>Server</SectionLabel>
        {toggle("StartOnLaunch", "Start with the app")}
        {toggle("AllowExternalConnections", "Let other devices connect")}
        {/* Auditoria A-02: senha do handshake. Vazia = como sempre foi. */}
        <TextField
          value={config.NexusPassword ?? ""}
          onChange={(value) => save("NexusPassword", value)}
          label="Connection password"
          description="Every Nexus.lua must send it to connect. Press Save Nexus.lua again after changing it."
        />
        {on("AllowExternalConnections") && !(config.NexusPassword ?? "") && (
          <SettingsCallout tone="amber">
            {t("Any device on your network can connect to Nexus and control your accounts. Set a connection password.")}
          </SettingsCallout>
        )}
        {number("NexusPort", "Port", 1, 65535)}

        <Divider />
        <SectionLabel>Launch</SectionLabel>
        {toggle("InternetCheck", "Check the connection before launching")}
        {toggle("UsePresence", "Use the presence API")}
        {number("RelaunchDelay", "Relaunch Delay", 1, 3600, "sec")}
        {number("LauncherDelay", "Launcher Delay", 1, 3600, "sec")}

        <Divider />
        <SectionLabel>Roblox windows</SectionLabel>
        {toggle("AutoMinimizeEnabled", "Minimize Roblox on its own")}
        {on("AutoMinimizeEnabled") && number("AutoMinimizeInterval", "Interval", 5, 3600, "sec")}
        {toggle("AutoCloseEnabled", "Close Roblox on its own")}
        {on("AutoCloseEnabled") && (
          <>
            {number("AutoCloseInterval", "Interval", 1, 3600, "min")}
            <SettingRow
              label={t("Type")}
              control={
                <Select
                  value={String(num("AutoCloseType"))}
                  options={[
                    { value: "0", label: "Per Instance" },
                    { value: "1", label: "Global" },
                  ]}
                  onChange={(value) => save("AutoCloseType", value)}
                  ariaLabel="Type"
                />
              }
            />
            {number("MaxInstances", "Max Instances", 1, 100)}
          </>
        )}
      </SettingsPane>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Help tab                                                             */
/* ------------------------------------------------------------------ */

const CLIENT_COMMANDS: Array<[ReactNode, string]> = [
  [<code key="execute" className="nx-code">execute &lt;script&gt;</code>, "Run a Lua script on the clients"],
  [<code key="teleport" className="nx-code">teleport &lt;placeId&gt; [jobId]</code>, "Teleport to a place"],
  [<code key="rejoin" className="nx-code">rejoin</code>, "Rejoin the same server"],
  [
    <span key="mute">
      <code className="nx-code">mute</code> / <code className="nx-code">unmute</code>
    </span>,
    "Toggle audio",
  ],
  [<code key="performance" className="nx-code">performance [fps]</code>, "Low-performance mode"],
];

async function saveNexusLua(t: Translate, toast: Toast) {
  let path: string;
  try {
    const reply = await invoke<unknown>("export_nexus_lua");
    path = typeof reply === "string" ? reply.trim() : "";
  } catch (error) {
    toast(t("Could not save Nexus.lua: {{error}}", { error: errorText(error) }));
    return;
  }
  if (!path) {
    toast(t("Nexus.lua saved in the app folder"));
    return;
  }
  try {
    await navigator.clipboard.writeText(path);
    toast(t("Nexus.lua saved in {{path}} (path copied)", { path }));
  } catch {
    toast(t("Nexus.lua saved in {{path}}", { path }));
  }
}

function HelpTab({ port, toast }: { port: number; toast: Toast }) {
  const t = useText();

  return (
    <div className={NARROW_COLUMN}>
      <section>
        <h2 className="nx-help-title">{t("Requirements")}</h2>
        <p className="nx-help-text">{t("Nexus is not a script executor: it drives a third-party script executor you already have.")}</p>
        <p className="nx-help-text">
          {t(
            "The Nexus.lua script runs inside each Roblox client and connects back to this app. The app does not inject anything into Roblox; it only listens."
          )}
        </p>
        <p className="nx-help-text">{t("Your executor must support WebSockets. Nexus.lua stops with a message when it does not.")}</p>
        <p className="nx-help-text">
          <span>{t("Clients connect to")}</span>{" "}
          <code className="nx-code">{t("ws://localhost:{{port}}/Nexus", { port })}</code>
        </p>
        <p className="nx-help-text">
          {t("The port, and whether other machines may connect, are set in the Settings tab.")}
        </p>
      </section>

      <section>
        <h2 className="nx-help-title">{t("Getting Started")}</h2>
        <ol className="nx-steps">
          <li>
            {t(
              "Add each account to the list on the left, using the exact Roblox username the client is logged in as. Clients the list does not know are ignored."
            )}
          </li>
          <li>{t("Press Start in the header to put the server online.")}</li>
          <li>
            {t(
              "Press Save Nexus.lua below: it writes the script into the app's working folder and copies its path to the clipboard."
            )}
          </li>
          <li>{t("Run that Nexus.lua in each Roblox client, through your own executor.")}</li>
          <li>{t("A client that connects shows up as Online, with a green dot.")}</li>
          <li>
            {t(
              "Tick the accounts you want to reach, then use the command input or the script panel. Commands only go to ticked accounts that are Online."
            )}
          </li>
        </ol>
      </section>

      <section>
        <h2 className="nx-help-title">{t("Commands")}</h2>
        <dl className="nx-commands">
          {CLIENT_COMMANDS.map(([syntax, description]) => (
            <div key={description} className="contents">
              <dt>{syntax}</dt>
              <dd>{t(description)}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="nx-help-actions">
        <Button size="sm" variant="tinted" onClick={() => void saveNexusLua(t, toast)}>
          {t("Save Nexus.lua")}
        </Button>
        <Button size="sm" onClick={() => window.open(`${REPO_URL}/blob/main/docs/features/nexus.md`)}>
          {t("Documentation")}
        </Button>
      </div>
    </div>
  );
}
