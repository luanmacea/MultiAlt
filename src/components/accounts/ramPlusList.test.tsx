import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());

import { AccountList } from "./AccountList";
import { AccountQuickToggles } from "./AccountQuickToggles";
import { DetailSidebar } from "./DetailSidebar";
import { BottomActionBar } from "../layout/BottomActionBar";
import { ContextMenu } from "../menus/ContextMenu";
import { clearAccountReports, publishAccountReport } from "./accountReportStore";
import { defaultSettings, makeAccount, makeBottingStatus, setStore } from "../../test-utils/renderWithStore";
import { resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import { confirmMock, promptAnswers, promptMock, resetPromptMocks } from "../../test-utils/promptMocks";
import type { AccountReport } from "../../utils/accountReport";
import type { StoreValue } from "../../store";

/**
 * Lote RAM+, onda 1 (docs/features/ui-layout.md): colunas de uso, coroa da
 * conta principal, fixar no topo, trancar grupo, chips de e-mail e 2FA, os
 * liga/desliga rápidos do painel e as perguntas antes de mexer na principal.
 */

const MAIN = makeAccount({ UserID: 1, Username: "boss", Group: "Farm", Fields: { MainAccount: "1" } });
const ALT = makeAccount({ UserID: 2, Username: "alt", Group: "Farm" });
const OTHER = makeAccount({ UserID: 3, Username: "other", Group: "Bank" });

function listSettings(extra: Record<string, string> = {}) {
  const settings = defaultSettings();
  settings.General = { ...settings.General, AccountListView: "list", ...extra };
  return settings;
}

function row(userId: number): HTMLElement {
  const el = document.querySelector(`[data-account-row='true'][data-user-id='${userId}']`);
  if (!el) throw new Error(`account ${userId} not rendered`);
  return el as HTMLElement;
}

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  clearAccountReports();
  setInvokeHandler((cmd) => (cmd === "versions_list_installed" || cmd === "get_current_sessions" || cmd === "get_last_places" ? [] : undefined));
});
afterEach(cleanup);

describe("usage columns and card line", () => {
  it("are off by default", () => {
    setStore({ accounts: [MAIN, ALT], settings: listSettings() });
    render(<AccountList />);
    expect(screen.queryByText("CPU")).toBeNull();
    expect(screen.queryByText("Open for")).toBeNull();
  });

  it("show CPU, memory and time open from the poll the app already does, and a dash without a client", () => {
    setStore({
      accounts: [MAIN, ALT],
      settings: listSettings({ AccountListColumns: "cpu,ram,uptime" }),
      clientUsage: new Map([[1, { cpuPercent: 12.5, ramMb: 1187, uptimeSecs: 3900 }]]),
    });
    render(<AccountList />);
    expect(within(row(1)).getByTestId("account-usage-cpu-1")).toHaveTextContent("12.5%");
    expect(within(row(1)).getByTestId("account-usage-ram-1")).toHaveTextContent("1,187 MB");
    expect(within(row(1)).getByTestId("account-usage-uptime-1")).toHaveTextContent("1h 05m");
    expect(within(row(2)).getByTestId("account-usage-cpu-2")).toHaveTextContent("—");
  });

  it("the first CPU reading (no interval yet) is a dash", () => {
    setStore({
      accounts: [MAIN],
      settings: listSettings({ AccountListColumns: "cpu" }),
      clientUsage: new Map([[1, { cpuPercent: null, ramMb: 1, uptimeSecs: 1 }]]),
    });
    render(<AccountList />);
    expect(screen.getByTestId("account-usage-cpu-1")).toHaveTextContent("—");
  });

  it("the grid of cards gets one usage line when a usage column is on", () => {
    const settings = defaultSettings();
    settings.General.AccountListColumns = "game,ram";
    setStore({ accounts: [MAIN], settings, clientUsage: new Map([[1, { cpuPercent: 3, ramMb: 900, uptimeSecs: 10 }]]) });
    render(<AccountList />);
    expect(screen.getByTestId("account-usage-line-1")).toHaveTextContent("900 MB");
    expect(screen.getByTestId("account-usage-line-1")).not.toHaveTextContent("CPU");
  });

  it("the Columns menu lists them under 'Open client'", async () => {
    setStore({ accounts: [MAIN], settings: listSettings() });
    render(<AccountList />);
    await userEvent.click(screen.getByTestId("account-columns"));
    const menu = screen.getByRole("menu", { name: "Columns" });
    expect(within(menu).getByText("Open client")).toBeInTheDocument();
    for (const name of ["CPU", "Memory", "Open for"]) {
      expect(within(menu).getByRole("menuitemcheckbox", { name })).toHaveAttribute("aria-checked", "false");
    }
  });
});

describe("main account and pin to top", () => {
  it("the main account wears the crown, the others do not", () => {
    setStore({ accounts: [MAIN, ALT], settings: listSettings() });
    render(<AccountList />);
    expect(within(row(1)).getByTestId("main-account-crown-1")).toBeInTheDocument();
    expect(within(row(2)).queryByTestId("main-account-crown-2")).toBeNull();
  });

  it("a pinned account carries the pin mark", () => {
    setStore({ accounts: [MAIN, ALT], settings: listSettings(), pinnedAccounts: new Set([2]) });
    render(<AccountList />);
    expect(within(row(2)).getByRole("img", { name: "Pinned to top" })).toBeInTheDocument();
    expect(within(row(1)).queryByRole("img", { name: "Pinned to top" })).toBeNull();
  });
});

describe("lock group", () => {
  it("the header button locks the group; a locked group has no rename and no group arrows", async () => {
    const store = setStore({ accounts: [MAIN, ALT, OTHER], settings: listSettings() });
    render(<AccountList />);
    await userEvent.click(screen.getByTestId("group-lock-Farm"));
    expect(store.setGroupLocked).toHaveBeenCalledWith("Farm", true);
    cleanup();
    setStore({ accounts: [MAIN, ALT, OTHER], settings: listSettings(), lockedGroups: new Set(["Farm"]) });
    render(<AccountList />);
    const farm = document.querySelector("[data-dnd-group='Farm']") as HTMLElement;
    expect(within(farm).queryByRole("button", { name: "Rename group" })).toBeNull();
    expect(within(farm).getByRole("button", { name: "Move group down" })).toBeDisabled();
    // As setas das contas também ficam paradas.
    expect(within(row(1)).getByRole("button", { name: "Move down" })).toBeDisabled();
  });
});

describe("account panel header", () => {
  const report = (over: Partial<AccountReport> = {}): AccountReport => ({
    userId: 2,
    checkedAt: new Date().toISOString(),
    session: { value: "valid", error: null },
    moderation: { value: null, error: null },
    standing: { value: null, error: null },
    terms: { value: { pending: [] }, error: null },
    humanCheckAt: null,
    email: { value: { present: true, verified: false }, error: null },
    phone: { value: null, error: null },
    twoStep: { value: { enabled: true, methods: ["authenticator"] }, error: null },
    premium: { value: false, error: null },
    created: { value: null, error: null },
    ...over,
  });

  function openPanel(overrides: Partial<StoreValue> = {}) {
    return setStore({ accounts: [MAIN, ALT], selectedIds: new Set([2]), selectedAccounts: [ALT], settings: defaultSettings(), ...overrides });
  }

  it("shows the email and 2FA chips from the last account report, and asks for nothing itself", async () => {
    setInvokeHandler((cmd) => (cmd === "versions_list_installed" ? [] : cmd === "get_account_report" ? report() : undefined));
    openPanel();
    render(<DetailSidebar />);
    expect(await screen.findByTestId("account-chip-email")).toHaveTextContent("Email not verified");
    expect(screen.getByTestId("account-chip-2fa")).toHaveTextContent("2FA on");
  });

  it("updates the chips when a newer report arrives", async () => {
    setInvokeHandler((cmd) => (cmd === "versions_list_installed" ? [] : cmd === "get_account_report" ? report() : undefined));
    openPanel();
    render(<DetailSidebar />);
    await screen.findByTestId("account-chip-2fa");
    act(() => publishAccountReport(report({ twoStep: { value: { enabled: false, methods: [] }, error: null } })));
    expect(screen.getByTestId("account-chip-2fa")).toHaveTextContent("2FA off");
  });

  it("shows the usage line of an open client", () => {
    openPanel({ clientUsage: new Map([[2, { cpuPercent: 4.2, ramMb: 800, uptimeSecs: 120 }]]) });
    render(<DetailSidebar />);
    expect(screen.getByTestId("account-usage-line-2")).toHaveTextContent("CPU 4.2% · 800 MB · open 2m");
  });
});

describe("quick toggles", () => {
  const afkStatus = (ids: number[]) => ({
    active: true,
    startedAtMs: 1,
    intervalSeconds: 60,
    key: "Space",
    mode: "key" as const,
    clickX: 50,
    clickY: 50,
    accounts: ids.map((userId) => ({ userId, lastSendAtMs: 1, nextSendAtMs: 2, sends: 0, lastError: null, lastErrorCode: null })),
  });

  function renderToggles(overrides: Partial<StoreValue> = {}, account = ALT) {
    const store = setStore({ accounts: [MAIN, ALT], settings: defaultSettings(), ...overrides });
    render(<AccountQuickToggles account={account} />);
    return store;
  }

  it("AFK off: opens the AFK page instead of inventing a key or an interval", async () => {
    const store = renderToggles();
    await userEvent.click(screen.getByTestId("account-toggle-afk"));
    expect(store.openAfkMode).toHaveBeenCalledWith({ tab: "clicks" });
    expect(store.setAfkAccounts).not.toHaveBeenCalled();
  });

  it("AFK on: adds or removes only this account", async () => {
    const store = renderToggles({ afkStatus: afkStatus([1]) as StoreValue["afkStatus"] });
    expect(screen.getByTestId("account-toggle-afk")).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(screen.getByTestId("account-toggle-afk"));
    expect(store.setAfkAccounts).toHaveBeenCalledWith([1, 2]);
    cleanup();
    const again = renderToggles({ afkStatus: afkStatus([1, 2]) as StoreValue["afkStatus"] });
    expect(screen.getByTestId("account-toggle-afk")).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByTestId("account-toggle-afk"));
    expect(again.setAfkAccounts).toHaveBeenCalledWith([1]);
  });

  const enabled = () => {
    const settings = defaultSettings();
    settings.General.BottingEnabled = "true";
    return settings;
  };
  const rejoinEntry = (over: Record<string, unknown> = {}) => ({
    userId: 2,
    isPlayer: false,
    phase: "waiting-rejoin",
    disconnected: false,
    retryCount: 0,
    lastError: null,
    nextRestartAtMs: null,
    playerGraceUntilMs: null,
    ...over,
  });

  it("Auto Rejoin off in Settings: goes to Settings › Keep in game", async () => {
    const store = renderToggles();
    await userEvent.click(screen.getByTestId("account-toggle-rejoin"));
    expect(store.openSettingsSection).toHaveBeenCalledWith("keep-in-game");
  });

  it("Auto Rejoin not running: opens its page", async () => {
    const store = renderToggles({ settings: enabled() });
    await userEvent.click(screen.getByTestId("account-toggle-rejoin"));
    expect(store.openBottingDialog).toHaveBeenCalled();
  });

  it("turning Auto Rejoin off for this account only disconnects it: the client is never closed", async () => {
    const store = renderToggles({
      settings: enabled(),
      bottingStatus: makeBottingStatus({ active: true, userIds: [2], accounts: [rejoinEntry()] }),
    });
    expect(screen.getByTestId("account-toggle-rejoin")).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByTestId("account-toggle-rejoin"));
    expect(store.bottingAccountAction).toHaveBeenCalledWith(2, "disconnect");
    expect(store.bottingAccountAction).not.toHaveBeenCalledWith(2, expect.stringMatching(/close|restart/i));
  });

  it("a running session without this account adds it, without closing or reopening anything", async () => {
    const store = renderToggles({ settings: enabled(), bottingStatus: makeBottingStatus({ active: true, userIds: [1], accounts: [] }) });
    await userEvent.click(screen.getByTestId("account-toggle-rejoin"));
    expect(store.addBottingAccounts).toHaveBeenCalledWith([2]);
  });

  it("a disconnected account goes back from the page (bringing it back reopens its client)", async () => {
    const store = renderToggles({
      settings: enabled(),
      bottingStatus: makeBottingStatus({ active: true, userIds: [2], accounts: [rejoinEntry({ disconnected: true })] }),
    });
    await userEvent.click(screen.getByTestId("account-toggle-rejoin"));
    expect(store.openBottingDialog).toHaveBeenCalled();
    expect(store.bottingAccountAction).not.toHaveBeenCalled();
  });

  it("a main account of the Auto Rejoin session cannot be turned off here", async () => {
    const store = renderToggles({
      settings: enabled(),
      bottingStatus: makeBottingStatus({ active: true, userIds: [2], accounts: [rejoinEntry({ isPlayer: true })] }),
    });
    await userEvent.click(screen.getByTestId("account-toggle-rejoin"));
    expect(store.bottingAccountAction).not.toHaveBeenCalled();
  });

  it("main and pin call the store", async () => {
    const store = renderToggles();
    await userEvent.click(screen.getByTestId("account-toggle-main"));
    expect(store.setMainAccount).toHaveBeenCalledWith(2);
    await userEvent.click(screen.getByTestId("account-toggle-pin"));
    expect(store.setAccountPinned).toHaveBeenCalledWith(2, true);
    cleanup();
    const main = renderToggles({}, MAIN);
    await userEvent.click(screen.getByTestId("account-toggle-main"));
    expect(main.setMainAccount).toHaveBeenCalledWith(null);
  });

  it("has the auto clicker toggle next to the others (wave 10)", () => {
    renderToggles();
    expect(screen.getByTestId("account-toggle-autoclicker")).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(5);
  });
});

describe("asking before touching the main account (user buttons only)", () => {
  it("Restart client from the row menu asks when the main account is in it, and stops on No", async () => {
    const store = setStore({
      accounts: [MAIN, ALT],
      selectedIds: new Set([1]),
      selectedAccounts: [MAIN],
      launchedByProgram: new Set([1]),
      contextMenu: { x: 10, y: 10 },
      settings: defaultSettings(),
    });
    render(<ContextMenu />);
    promptAnswers.confirm = false;
    await userEvent.click(screen.getByRole("menuitem", { name: "Restart client" }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalled());
    expect(confirmMock.mock.calls[0][0]).toMatch(/main account/);
    expect(store.restartRobloxClients).not.toHaveBeenCalled();
  });

  it("Restart client of an alt does not ask", async () => {
    const store = setStore({
      accounts: [MAIN, ALT],
      selectedIds: new Set([2]),
      selectedAccounts: [ALT],
      launchedByProgram: new Set([2]),
      contextMenu: { x: 10, y: 10 },
      settings: defaultSettings(),
    });
    render(<ContextMenu />);
    await userEvent.click(screen.getByRole("menuitem", { name: "Restart client" }));
    await waitFor(() => expect(store.restartRobloxClients).toHaveBeenCalledWith([2], { report: false }));
    expect(confirmMock).not.toHaveBeenCalled();
  });

  it("Remove says the main account is one of them, in the same question", async () => {
    const store = setStore({
      accounts: [MAIN, ALT],
      selectedIds: new Set([1, 2]),
      selectedAccounts: [MAIN, ALT],
      contextMenu: { x: 10, y: 10 },
      settings: defaultSettings(),
    });
    render(<ContextMenu />);
    promptAnswers.confirm = true;
    await userEvent.click(screen.getByRole("menuitem", { name: "Remove Account" }));
    await waitFor(() => expect(store.removeAccounts).toHaveBeenCalled());
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(confirmMock.mock.calls[0][0]).toMatch(/main account/);
  });

  it("Remove refuses accounts of a locked group", async () => {
    const store = setStore({
      accounts: [MAIN, ALT],
      selectedIds: new Set([2]),
      selectedAccounts: [ALT],
      contextMenu: { x: 10, y: 10 },
      lockedGroups: new Set(["Farm"]),
      settings: defaultSettings(),
    });
    render(<ContextMenu />);
    await userEvent.click(screen.getByRole("menuitem", { name: "Remove Account" }));
    expect(store.removeAccounts).not.toHaveBeenCalled();
    expect(store.addToast).toHaveBeenCalledWith(expect.stringMatching(/locked/));
  });

  it("Close every Roblox client asks when the main account's client is open", async () => {
    const store = setStore({
      accounts: [MAIN, ALT],
      selectedIds: new Set([2]),
      selectedAccounts: [ALT],
      launchedByProgram: new Set([1, 2]),
      settings: defaultSettings(),
    });
    render(<BottomActionBar />);
    promptAnswers.confirm = false;
    await userEvent.click(screen.getByRole("button", { name: /more actions|actions/i }));
    await userEvent.click(screen.getByRole("button", { name: "Close every Roblox client" }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalled());
    expect(store.killAllRobloxProcesses).not.toHaveBeenCalled();
  });

  it("the Remove prompt of the bottom bar names the main account", async () => {
    setStore({ accounts: [MAIN, ALT], selectedIds: new Set([1, 2]), selectedAccounts: [MAIN, ALT], settings: defaultSettings() });
    render(<BottomActionBar />);
    promptAnswers.prompt = null;
    await userEvent.click(screen.getByRole("button", { name: /more actions|actions/i }));
    await userEvent.click(screen.getByRole("button", { name: /Remove/ }));
    await waitFor(() => expect(promptMock).toHaveBeenCalled());
    expect(promptMock.mock.calls[0][0]).toMatch(/main account/);
  });
});
