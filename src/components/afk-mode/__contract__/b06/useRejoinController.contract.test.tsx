/**
 * B06 contract: the Auto Rejoin tab's state and actions
 * (`rejoin/useRejoinController.ts`), seen from the hook: what it reads from
 * the INI, what it hands to the store (and from there to the backend), what it
 * asks before closing clients, and the fields `RejoinTab`/`RejoinConfig`/
 * `RejoinLive` read. See docs/gpl-rewrite/specs/B06-autorejoin-watcher-afk.md,
 * §7. The screens themselves stay covered by `RejoinTab.test.tsx`. Must keep
 * passing after the rewrite.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

vi.mock("../../../../store", async () => (await import("../../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../../../hooks/usePrompt", async () => (await import("../../../../test-utils/promptMocks")).promptModuleMock());

import { useRejoinController, type RejoinTabOptions } from "../../rejoin/useRejoinController";
import { defaultSettings, makeAccount, makeBottingStatus, setStore } from "../../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../../test-utils/tauriMocks";
import { confirmMock, promptAnswers, resetPromptMocks } from "../../../../test-utils/promptMocks";
import type { BottingAccountStatus, StoreValue } from "../../../../store";

const A = makeAccount({ UserID: 1, Username: "ann" });
const B = makeAccount({ UserID: 2, Username: "bob" });
const C = makeAccount({ UserID: 3, Username: "cid" });
const PLACE = 606849621;

let ini: Record<string, string> = {};

function settings(multiRbx = true) {
  const s = defaultSettings();
  s.General.EnableMultiRbx = multiRbx ? "true" : "false";
  return s;
}

function setup(overrides: Partial<StoreValue> = {}, options: RejoinTabOptions = { targetUserIds: [1, 2] }) {
  const store = setStore({
    accounts: [A, B, C],
    selectedAccounts: [],
    launchedByProgram: new Set([1, 2, 3]),
    settings: settings(),
    detectRunningGamePlace: vi.fn(async () => PLACE),
    ...overrides,
  });
  const hook = renderHook(() => useRejoinController(options));
  return { store, hook };
}

/** Lets the mount effect that reads the INI finish before the test acts. */
async function settled() {
  await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("get_all_settings"));
  await act(async () => {});
}

function row(userId: number, extra: Partial<BottingAccountStatus> = {}): BottingAccountStatus {
  return {
    userId,
    isPlayer: false,
    disconnected: false,
    phase: "running",
    retryCount: 0,
    nextRestartAtMs: null,
    playerGraceUntilMs: null,
    lastError: null,
    ...extra,
  } as BottingAccountStatus;
}

function savedSettings(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [cmd, args] of invokeMock.mock.calls) {
    if (cmd !== "update_setting") continue;
    const a = args as { section: string; key: string; value: string };
    expect(a.section).toBe("General");
    out[a.key] = a.value;
  }
  return out;
}

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  localStorage.clear();
  ini = {};
  setInvokeHandler((cmd) => (cmd === "get_all_settings" ? { General: ini } : undefined));
});

afterEach(cleanup);

describe("useRejoinController — what the screens read", () => {
  it("returns exactly these fields", () => {
    const { hook } = setup();
    expect(Object.keys(hook.result.current).sort()).toEqual(
      [
        "t", "store", "accountLabel", "accountInitial", "hideAvatar", "status", "running", "candidates",
        "candidateSet", "picked", "sessionSet", "accountById", "serverMode", "favorites", "placeId", "jobId",
        "chosenPlaceId", "detection", "detectedPlaceId", "effectivePlaceId", "game", "runningGame",
        "intervalMinutes", "launchDelaySeconds", "intervalRandom", "intervalMaxMinutes", "delayRandom",
        "delayMaxSeconds", "setIntervalRandom", "setIntervalMaxMinutes", "setDelayRandom", "setDelayMaxSeconds",
        "nowMs", "contentRef", "canStart", "startBlocker", "startError", "closeRobloxAlertMessage",
        "showCloseRobloxAction", "closingRoblox", "liveRows", "disconnectedCount", "retryingCount",
        "nextRejoinAtMs", "missingFromSession", "actionButtonsLocked", "rowBusy", "bulkSelectedUserIds",
        "bulkSelectedSet", "bulkEligibleCounts", "toggleAccount", "setAccountsOn", "selectAllAccounts",
        "clearAccounts", "chooseServerMode", "pickGame", "updatePlaceId", "updateJobId", "setIntervalMinutes",
        "setLaunchDelaySeconds", "saveDraft", "handleStart", "handleAddToSession", "handleStop",
        "handleStopAndClose", "handleCloseRobloxBannerAction", "dismissError", "runRowAction", "runRowFocus",
        "runBulkAction", "toggleBulkSelected", "setBulkOn", "setBulkSelected",
      ].sort()
    );
  });
});

describe("useRejoinController — the draft from the INI", () => {
  it("defaults: 19 min, 20 s, fixed times", async () => {
    const { hook } = setup();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("get_all_settings"));
    const c = hook.result.current;
    expect(c.intervalMinutes).toBe(19);
    expect(c.launchDelaySeconds).toBe(20);
    expect(c.intervalRandom).toBe(false);
    expect(c.delayRandom).toBe(false);
    expect(c.intervalMaxMinutes).toBe(0);
    expect(c.delayMaxSeconds).toBe(0);
  });

  it("reads the saved times, the Random option and the last game picked", async () => {
    ini = {
      BottingDefaultIntervalMinutes: "45",
      BottingLaunchDelaySeconds: "30",
      BottingIntervalRandom: "true",
      BottingIntervalMaxMinutes: "60",
      BottingLaunchDelayRandom: "true",
      BottingLaunchDelayMaxSeconds: "50",
      BottingDraftPlaceId: "920587237",
      BottingDraftJobId: "vip:abc",
    };
    const { hook } = setup();
    await waitFor(() => expect(hook.result.current.intervalMinutes).toBe(45));
    const c = hook.result.current;
    expect(c.launchDelaySeconds).toBe(30);
    expect(c.intervalRandom).toBe(true);
    expect(c.intervalMaxMinutes).toBe(60);
    expect(c.delayRandom).toBe(true);
    expect(c.delayMaxSeconds).toBe(50);
    expect(c.placeId).toBe("920587237");
    expect(c.jobId).toBe("vip:abc");
    // The game that was picked last never changes the default option.
    expect(c.serverMode).toBe("current");
  });

  it("the game chosen when opening wins over the draft and selects 'a game I pick'", async () => {
    ini = { BottingDraftPlaceId: "111" };
    const { hook } = setup({}, { targetUserIds: [1], initialPlaceId: "222" });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("get_all_settings"));
    expect(hook.result.current.serverMode).toBe("game");
    expect(hook.result.current.placeId).toBe("222");
  });

  it("opened from 'In game' (adoptRunning) stays on the current game", () => {
    const { hook } = setup({}, { targetUserIds: [1], initialPlaceId: "222", adoptRunning: true });
    expect(hook.result.current.serverMode).toBe("current");
  });
});

describe("useRejoinController — who can be picked", () => {
  it("only accounts with an open client, plus the ones already in the cycle", () => {
    const { hook } = setup({
      launchedByProgram: new Set([1]),
      bottingStatus: makeBottingStatus({ active: true, userIds: [3], accounts: [row(3)] }),
    });
    expect(hook.result.current.candidates.map((a) => a.UserID).sort()).toEqual([1, 3]);
  });

  it("starts with the accounts it was opened with, or else the main list selection", () => {
    expect(setup({}, { targetUserIds: [2] }).hook.result.current.picked).toEqual([2]);
    cleanup();
    const { hook } = setup({ selectedAccounts: [C] }, {});
    expect(hook.result.current.picked).toEqual([3]);
  });

  it("says what is missing before Start", async () => {
    const none = setup({ launchedByProgram: new Set() }, { targetUserIds: [] });
    expect(none.hook.result.current.startBlocker).toBe("No Roblox client is open yet. Open the accounts first.");
    cleanup();
    const empty = setup({}, { targetUserIds: [] });
    expect(empty.hook.result.current.startBlocker).toBe("Select at least one account");
    cleanup();
    const mixed = setup({
      detectRunningGamePlace: vi.fn(async (ids: number[]) => (ids[0] === 1 ? 10 : 20)),
    });
    await waitFor(() => expect(mixed.hook.result.current.detection).toBe("mixed"));
    expect(mixed.hook.result.current.startBlocker).toBe(
      "The selected accounts are in different games. Tick accounts from one game, or pick a game."
    );
    expect(mixed.hook.result.current.canStart).toBe(false);
    cleanup();
    const missing = setup({ detectRunningGamePlace: vi.fn(async () => null) });
    await waitFor(() => expect(missing.hook.result.current.detection).toBe("missing"));
    expect(missing.hook.result.current.startBlocker).toBe("Could not tell which game these accounts are in. Pick a game.");
    cleanup();
    const pick = setup({}, { targetUserIds: [1] });
    await settled();
    act(() => pick.hook.result.current.chooseServerMode("game"));
    expect(pick.hook.result.current.startBlocker).toBe("Pick a game");
  });
});

describe("useRejoinController — Start", () => {
  it("current game: adopts the open clients (nothing closes), no main, no game in the draft", async () => {
    const { hook, store } = setup();
    await waitFor(() => expect(hook.result.current.detection).toBe("found"));
    expect(hook.result.current.effectivePlaceId).toBe(PLACE);
    expect(hook.result.current.canStart).toBe(true);
    await act(() => hook.result.current.handleStart());
    expect(store.adoptRunningIntoBotting).toHaveBeenCalledWith([1, 2], {
      placeId: PLACE,
      intervalMinutes: 19,
      launchDelaySeconds: 20,
      intervalMaxMinutes: 0,
      launchDelayMaxSeconds: 0,
      playerGraceMinutes: 15,
      playerUserIds: [],
    });
    expect(store.startBottingMode).not.toHaveBeenCalled();
    const saved = savedSettings();
    expect(saved).toMatchObject({
      BottingDefaultIntervalMinutes: "19",
      BottingLaunchDelaySeconds: "20",
      BottingIntervalRandom: "false",
      BottingIntervalMaxMinutes: "0",
      BottingLaunchDelayRandom: "false",
      BottingLaunchDelayMaxSeconds: "0",
    });
    expect(saved).not.toHaveProperty("BottingDraftPlaceId");
    expect(saved).not.toHaveProperty("BottingDraftJobId");
  });

  it("a game I pick: relaunches the picked accounts there and remembers the game", async () => {
    const { hook, store } = setup();
    await settled();
    act(() => hook.result.current.pickGame(920587237, "https://www.roblox.com/share?code=x&type=Server"));
    await act(() => hook.result.current.handleStart());
    expect(store.startBottingMode).toHaveBeenCalledWith({
      userIds: [1, 2],
      placeId: 920587237,
      jobId: "https://www.roblox.com/share?code=x&type=Server",
      launchData: "",
      playerUserIds: [],
      intervalMinutes: 19,
      launchDelaySeconds: 20,
      intervalMaxMinutes: 0,
      launchDelayMaxSeconds: 0,
      playerGraceMinutes: 15,
    });
    expect(store.adoptRunningIntoBotting).not.toHaveBeenCalled();
    expect(savedSettings()).toMatchObject({
      BottingDraftPlaceId: "920587237",
      BottingDraftJobId: "https://www.roblox.com/share?code=x&type=Server",
    });
  });

  it("Random on with a top above the minimum sends the top; otherwise 0", async () => {
    ini = {
      BottingDefaultIntervalMinutes: "20",
      BottingIntervalRandom: "true",
      BottingIntervalMaxMinutes: "40",
      BottingLaunchDelaySeconds: "30",
      BottingLaunchDelayRandom: "true",
      BottingLaunchDelayMaxSeconds: "10",
    };
    const { hook, store } = setup();
    await waitFor(() => expect(hook.result.current.intervalMaxMinutes).toBe(40));
    act(() => hook.result.current.updatePlaceId("123"));
    await act(() => hook.result.current.handleStart());
    expect(store.startBottingMode).toHaveBeenCalledWith(
      expect.objectContaining({ intervalMinutes: 20, intervalMaxMinutes: 40, launchDelaySeconds: 30, launchDelayMaxSeconds: 0 })
    );
  });

  it("Multi Roblox off: turns it on and starts anyway", async () => {
    const { hook, store } = setup({ settings: settings(false) });
    await settled();
    act(() => hook.result.current.updatePlaceId("123"));
    await act(() => hook.result.current.handleStart());
    expect(store.updateSetting).toHaveBeenCalledWith("General", "EnableMultiRbx", "true");
    expect(store.startBottingMode).toHaveBeenCalled();
  });

  it("a failed Start shows the error and a toast", async () => {
    const { hook, store } = setup({ startBottingMode: vi.fn(async () => Promise.reject("boom")) });
    await settled();
    act(() => hook.result.current.updatePlaceId("123"));
    await act(() => hook.result.current.handleStart());
    expect(hook.result.current.startError).toBe("boom");
    expect(store.addToast).toHaveBeenCalledWith("Auto Rejoin failed to start: boom");
  });

  it("with the cycle running, adds the picked accounts that are not in it without relaunching", async () => {
    const { hook, store } = setup({
      bottingStatus: makeBottingStatus({ active: true, userIds: [1], accounts: [row(1)] }),
    });
    expect(hook.result.current.missingFromSession).toEqual([2]);
    await act(() => hook.result.current.handleAddToSession());
    expect(store.adoptRunningIntoBotting).toHaveBeenCalledWith([2]);
  });
});

describe("useRejoinController — stopping and closing", () => {
  const running = () =>
    makeBottingStatus({
      active: true,
      placeId: PLACE,
      userIds: [1, 2, 3],
      playerUserIds: [3],
      accounts: [
        row(1, { nextRestartAtMs: 50_000 }),
        row(2, { disconnected: true, phase: "disconnected", nextRestartAtMs: 10_000 }),
        row(3, { isPlayer: true, phase: "running-player", nextRestartAtMs: 5_000 }),
      ],
    });

  it("Stop never asks and never closes", async () => {
    const { hook, store } = setup({ bottingStatus: running() });
    act(() => hook.result.current.handleStop());
    expect(store.stopBottingMode).toHaveBeenCalledWith(false);
    expect(confirmMock).not.toHaveBeenCalled();
  });

  it("Stop + Close asks with the number of alts it closes (mains stay) and does nothing if refused", async () => {
    const { hook, store } = setup({ bottingStatus: running() });
    await act(() => hook.result.current.handleStopAndClose());
    expect(confirmMock).toHaveBeenCalledWith(
      "Turn off Auto Rejoin and close the Roblox clients of 2 accounts in this session? Clients of accounts outside this session are left alone.",
      true
    );
    expect(store.stopBottingMode).not.toHaveBeenCalled();
    promptAnswers.confirm = true;
    await act(() => hook.result.current.handleStopAndClose());
    expect(store.stopBottingMode).toHaveBeenCalledWith(true);
  });

  it("live counters: next rejoin of a connected alt, disconnected and retrying counts", () => {
    const status = running();
    status.accounts[0].retryCount = 2;
    const { hook } = setup({ bottingStatus: status });
    expect(hook.result.current.nextRejoinAtMs).toBe(50_000);
    expect(hook.result.current.disconnectedCount).toBe(1);
    expect(hook.result.current.retryingCount).toBe(1);
    expect(hook.result.current.liveRows.map((r) => r.userId)).toEqual([1, 2, 3]);
  });

  it("a row: Close and disconnect asks first, Close does not", async () => {
    const { hook, store } = setup({ bottingStatus: running() });
    await act(() => hook.result.current.runRowAction(1, "closeDisconnect"));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(store.bottingAccountAction).not.toHaveBeenCalled();
    await act(() => hook.result.current.runRowAction(1, "close"));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(store.bottingAccountAction).toHaveBeenCalledWith(1, "close");
    promptAnswers.confirm = true;
    await act(() => hook.result.current.runRowAction(1, "closeDisconnect"));
    expect(store.bottingAccountAction).toHaveBeenCalledWith(1, "closeDisconnect");
  });

  it("bulk: counts who can take each action, asks before closing, runs only the eligible", async () => {
    const { hook, store } = setup({ bottingStatus: running() });
    act(() => hook.result.current.setBulkSelected([1, 2, 3, 3]));
    expect(hook.result.current.bulkSelectedUserIds).toEqual([1, 2, 3]);
    expect(hook.result.current.bulkEligibleCounts).toEqual({
      disconnect: 1,
      close: 3,
      closeDisconnect: 1,
      restartClient: 2,
      restartLoop: 3,
    });
    await act(() => hook.result.current.runBulkAction("close"));
    expect(confirmMock).toHaveBeenCalledWith(
      "Close the Roblox clients of 3 accounts? They leave the server now, and Auto Rejoin brings each one back at its next rejoin.",
      true
    );
    expect(store.bottingAccountAction).not.toHaveBeenCalled();

    await act(() => hook.result.current.runBulkAction("restartClient"));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(store.bottingAccountAction).toHaveBeenCalledTimes(2);
    expect(store.bottingAccountAction).toHaveBeenCalledWith(1, "restartClient");
    expect(store.bottingAccountAction).toHaveBeenCalledWith(3, "restartClient");
    expect(store.addToast).toHaveBeenCalledWith("Applied Restart client to 2 accounts");
  });
});
