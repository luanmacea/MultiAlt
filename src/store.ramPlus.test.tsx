/**
 * Lote RAM+, onda 1 (docs/features/ui-layout.md): o que o store faz com a
 * lista de contas — fixar no topo só muda a tela (a ordem de launch fica),
 * os números de uso chegam no mesmo polling, conta principal e modo streamer.
 * Só a API pública (`StoreProvider` + `useStore`); `invoke`/`listen` dublês.
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account } from "./types";

type Handler = (event: { payload: unknown }) => void;

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  handlers: new Map<string, Handler[]>(),
  listenOrder: [] as string[],
  unlistened: [] as string[],
  /** Quando ligado, `listen` só resolve quando o teste mandar. */
  holdListen: false,
  held: [] as Array<() => void>,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => h.invoke(cmd, args),
  isTauri: () => false,
  convertFileSrc: (p: string) => p,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: Handler) => {
    h.listenOrder.push(event);
    const list = h.handlers.get(event) ?? [];
    list.push(handler);
    h.handlers.set(event, list);
    const unlisten = () => {
      h.unlistened.push(event);
      const current = h.handlers.get(event) ?? [];
      h.handlers.set(
        event,
        current.filter((fn) => fn !== handler)
      );
    };
    if (!h.holdListen) return Promise.resolve(unlisten);
    return new Promise((resolve) => h.held.push(() => resolve(unlisten)));
  },
}));
// Os recentes moram em localStorage (B11); aqui só importa que o launch os chame.
vi.mock("./components/server-list/types", () => ({
  recordRecentGame: vi.fn(async () => {}),
  addRecentJob: vi.fn(() => {}),
}));

import { StoreProvider, useStore } from "./store";

function account(userId: number, extra: Partial<Account> = {}): Account {
  return {
    Valid: true,
    // A-03 (19/11/2026): a tela não recebe cookie nem senha, só os indicadores.
    HasCookie: true,
    HasPassword: true,
    PasswordHistoryCount: 1,
    Username: `user${userId}`,
    LastUse: new Date().toISOString(),
    Alias: "",
    Description: "",
    Group: "",
    UserID: userId,
    Fields: {},
    LastAttemptedRefresh: new Date().toISOString(),
    BrowserTrackerID: "",
    ...extra,
  };
}

let accountsData: Account[] = [];
let settingsData: Record<string, Record<string, string>> = {};
let needsPassword = false;
const answers = new Map<string, (args: Record<string, unknown> | undefined) => unknown>();

function defaultAnswer(cmd: string): unknown {
  switch (cmd) {
    case "needs_password":
      return needsPassword;
    case "try_remembered_unlock":
      return false;
    case "get_accounts":
      return accountsData;
    case "get_all_settings":
      return settingsData;
    case "is_accounts_encrypted":
      return false;
    case "batched_get_avatar_headshots":
    case "get_running_instances":
    case "get_unidentified_clients":
    case "get_presence":
    case "get_afk_keys":
      return [];
    case "get_theme":
      return { accounts_background: "#101010" };
    default:
      return null;
  }
}

function calls(cmd: string): Array<Record<string, unknown> | undefined> {
  return h.invoke.mock.calls.filter((c) => c[0] === cmd).map((c) => c[1] as Record<string, unknown> | undefined);
}

async function renderStore() {
  const wrapper = ({ children }: { children: ReactNode }) => createElement(StoreProvider, null, children);
  const view = renderHook(() => useStore(), { wrapper });
  await waitFor(() => expect(view.result.current.initialized).toBe(true));
  return view;
}

beforeEach(() => {
  h.invoke.mockReset();
  h.handlers.clear();
  h.listenOrder.length = 0;
  h.unlistened.length = 0;
  h.holdListen = false;
  h.held.length = 0;
  answers.clear();
  accountsData = [];
  settingsData = {};
  needsPassword = false;
  localStorage.clear();
  h.invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    const custom = answers.get(cmd);
    if (custom) return custom(args);
    return defaultAnswer(cmd);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("RAM+ wave 1 — pin to top", () => {
  it("shows pinned accounts first in their group but never changes the launch order", async () => {
    accountsData = [account(1), account(2), account(3)];
    settingsData = { General: { PinnedAccounts: "[3]" } };
    const view = await renderStore();
    expect(view.result.current.groups[0].accounts.map((a) => a.UserID)).toEqual([3, 1, 2]);
    expect(view.result.current.orderedUserIds).toEqual([3, 1, 2]);
    act(() => view.result.current.selectAll());
    // A Choose Game lança `selectedAccounts`: na ordem guardada, não na da tela.
    await waitFor(() => expect(view.result.current.selectedAccounts.map((a) => a.UserID)).toEqual([1, 2, 3]));
    expect(view.result.current.accounts.map((a) => a.UserID)).toEqual([1, 2, 3]);
  });

  it("pinning saves the id list in General.PinnedAccounts and nothing else", async () => {
    accountsData = [account(1), account(2)];
    const view = await renderStore();
    act(() => view.result.current.setAccountPinned(2, true));
    await waitFor(() =>
      expect(calls("update_setting")).toContainEqual({ section: "General", key: "PinnedAccounts", value: "[2]" })
    );
    expect(calls("reorder_accounts")).toEqual([]);
    expect(calls("update_account")).toEqual([]);
  });
});

describe("RAM+ wave 1 — lock group", () => {
  it("is a screen setting only", async () => {
    accountsData = [account(1, { Group: "Farm" })];
    const view = await renderStore();
    act(() => view.result.current.setGroupLocked("Farm", true));
    await waitFor(() =>
      expect(calls("update_setting")).toContainEqual({ section: "General", key: "LockedGroups", value: '["Farm"]' })
    );
    await waitFor(() => expect(view.result.current.lockedGroups.has("Farm")).toBe(true));
  });
});

describe("RAM+ wave 1 — process usage", () => {
  it("keeps the usage of each open client from the running-instances poll", async () => {
    accountsData = [account(1), account(2)];
    answers.set("get_running_instances", () => [
      { user_id: 1, pid: 10, usage: { cpuPercent: 12.5, ramMb: 900, uptimeSecs: 60 } },
      { user_id: 2, pid: 11, usage: null },
    ]);
    const view = await renderStore();
    await waitFor(() => expect(view.result.current.clientUsage.get(1)).toEqual({ cpuPercent: 12.5, ramMb: 900, uptimeSecs: 60 }));
    expect(view.result.current.clientUsage.has(2)).toBe(false);
    expect(calls("get_system_usage")).toEqual([]);
  });
});

describe("RAM+ wave 1 — main account", () => {
  it("sets it through set_main_account and reads the accounts again", async () => {
    accountsData = [account(1), account(2)];
    answers.set("set_main_account", (args) => {
      accountsData = accountsData.map((a) => ({ ...a, Fields: (a.UserID === args?.userId ? { MainAccount: "1" } : {}) as Record<string, string> }));
      return true;
    });
    const view = await renderStore();
    const reads = calls("get_accounts").length;
    await act(() => view.result.current.setMainAccount(2));
    expect(calls("set_main_account")).toEqual([{ userId: 2 }]);
    expect(calls("get_accounts").length).toBeGreaterThan(reads);
    await waitFor(() => expect(view.result.current.accounts.find((a) => a.UserID === 2)?.Fields.MainAccount).toBe("1"));
    await act(() => view.result.current.setMainAccount(null));
    expect(calls("set_main_account")).toContainEqual({ userId: null });
  });
});

describe("RAM+ wave 1 — streamer mode", () => {
  it("hides the names, remembers what was on, and gives it back when turned off", async () => {
    accountsData = [account(1)];
    settingsData = { General: { HideUsernames: "false" } };
    const view = await renderStore();
    await act(() => view.result.current.setStreamerMode(true));
    expect(view.result.current.hideUsernames).toBe(true);
    expect(calls("update_setting")).toContainEqual({ section: "General", key: "HideUsernames", value: "true" });
    expect(calls("update_setting")).toContainEqual({
      section: "General",
      key: "StreamerModeBefore",
      value: JSON.stringify({ names: false, capture: false }),
    });
    await waitFor(() => expect(view.result.current.streamerMode).toBe(true));
    await act(() => view.result.current.setStreamerMode(false));
    expect(view.result.current.hideUsernames).toBe(false);
    await waitFor(() => expect(view.result.current.streamerMode).toBe(false));
  });

  it("names that were already hidden stay hidden when it is turned off", async () => {
    accountsData = [account(1)];
    settingsData = { General: { HideUsernames: "true" } };
    const view = await renderStore();
    await act(() => view.result.current.setStreamerMode(true));
    await act(() => view.result.current.setStreamerMode(false));
    expect(view.result.current.hideUsernames).toBe(true);
  });
});
