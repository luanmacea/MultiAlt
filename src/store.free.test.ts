import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account, LaunchPresetView } from "./types";

const invokeMock = vi.fn();
const listened: string[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => invokeMock(cmd, args),
  isTauri: () => false,
  convertFileSrc: (p: string) => p,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string) => {
    listened.push(event);
    return Promise.resolve(() => {});
  },
}));
// A build grátis (13/11/2026): Follow a user em lote (`batch_actions`) e rodar
// presets (`launch_presets`) são PRO; a store grátis não chama nem ouve nada
// deles, e abre a página Plans. "Check accounts" e "Make Friends" em lote são
// grátis desde 03/12/2026 (decisão do dono).
vi.mock("./pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("./pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { StoreProvider, useStore } from "./store";
import { openUpgradeDialog } from "./pro/upgradeDialogState";

const ACCOUNT: Account = {
  Valid: true,
  HasCookie: true,
  HasPassword: false,
  PasswordHistoryCount: 0,
  Username: "user1",
  LastUse: new Date().toISOString(),
  Alias: "",
  Description: "",
  Group: "",
  Fields: {},
  LastAttemptedRefresh: new Date().toISOString(),
  BrowserTrackerID: "",
  UserID: 1,
};

const PRESET: LaunchPresetView = {
  id: "preset-1",
  name: "Farm",
  userIds: [1],
  placeId: 920587237,
  jobId: "",
  gameName: null,
  vipName: null,
  arrangeGrid: false,
  schedule: null,
  nextOpenAt: null,
  nextCloseAt: null,
  openClients: 0,
  openUserIds: [],
};

/** Comandos e eventos que só a build PRO tem. */
const PRO_COMMANDS = [
  "get_follow_user_state",
  "launch_preset",
  "close_preset_clients",
];
const PRO_EVENTS = ["follow-user-state", "launch-preset", "tray-launch-preset"];

function commands(): string[] {
  return invokeMock.mock.calls.map((c) => c[0] as string);
}

async function renderStore() {
  const wrapper = ({ children }: { children: ReactNode }) => createElement(StoreProvider, null, children);
  const view = renderHook(() => useStore(), { wrapper });
  await waitFor(() => expect(view.result.current.initialized).toBe(true));
  return view;
}

beforeEach(() => {
  invokeMock.mockReset();
  listened.length = 0;
  vi.mocked(openUpgradeDialog).mockClear();
  localStorage.clear();
  invokeMock.mockImplementation(async (cmd: string) => {
    switch (cmd) {
      case "needs_password":
      case "is_accounts_encrypted":
        return false;
      case "get_accounts":
        return [ACCOUNT];
      case "get_all_settings":
        return {};
      default:
        return null;
    }
  });
});
afterEach(cleanup);

describe("store in the free build", () => {
  it("never asks for nor listens to the PRO batch actions and preset runs", async () => {
    await renderStore();
    for (const cmd of PRO_COMMANDS) expect(commands()).not.toContain(cmd);
    for (const event of PRO_EVENTS) expect(listened).not.toContain(event);
  });

  it("launching a preset opens the upgrade dialog and launches nothing", async () => {
    const { result } = await renderStore();
    let attempt: string | undefined;
    await act(async () => {
      attempt = await result.current.launchPreset(PRESET);
    });
    expect(attempt).toBe("refused");
    expect(openUpgradeDialog).toHaveBeenCalledWith("launch_presets");
    expect(commands()).not.toContain("launch_preset");
    expect(result.current.launchProgress).toBeNull();
  });

  it("follows the Make Friends progress and the Check accounts progress (free since 03/12/2026)", async () => {
    await renderStore();
    await waitFor(() => expect(commands()).toContain("get_friend_link_state"));
    expect(listened).toContain("friend-link-state");
    expect(listened).toContain("account-check-progress");
  });

  it("checking accounts runs the check without asking for PRO", async () => {
    const { result } = await renderStore();
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "check_accounts") return { total: 1, ok: 1, warned: 0, invalid: 0, banned: 0, unknown: 0, results: [] };
      if (cmd === "get_accounts") return [ACCOUNT];
      return null;
    });
    await act(async () => {
      expect(await result.current.checkAccounts([1])).not.toBeNull();
    });
    expect(openUpgradeDialog).not.toHaveBeenCalled();
    expect(invokeMock).toHaveBeenCalledWith("check_accounts", { userIds: [1] });
    expect(result.current.accountCheckReport).not.toBeNull();
  });
});
