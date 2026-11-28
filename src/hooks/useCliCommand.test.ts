import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../store", async () => (await import("../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../test-utils/tauriMocks")).tauriEventMock());

const confirmJoin = vi.fn(async (_ids: number[]) => true);
vi.mock("./useJoinOnlineWarning", () => ({ useJoinOnlineWarning: () => confirmJoin }));

import { useCliCommand } from "./useCliCommand";
import { makeAccount, setStore } from "../test-utils/renderWithStore";
import { emitTauriEvent, invokeMock, resetTauriMocks, setInvokeHandler } from "../test-utils/tauriMocks";
import type { CliCommand } from "../utils/cliCommand";

const ACCOUNTS = [
  makeAccount({ UserID: 11, Username: "alpha", Alias: "Main" }),
  makeAccount({ UserID: 22, Username: "bravo" }),
];

let pending: CliCommand | null = null;
let presets: unknown[] = [];

function setup(accounts = ACCOUNTS) {
  const store = setStore({ accounts });
  const hook = renderHook(() => useCliCommand());
  return { store, hook };
}

beforeEach(() => {
  resetTauriMocks();
  confirmJoin.mockClear();
  confirmJoin.mockResolvedValue(true);
  pending = null;
  presets = [];
  setInvokeHandler((cmd) => {
    if (cmd === "take_cli_command") {
      const command = pending;
      pending = null;
      return command;
    }
    if (cmd === "get_launch_presets") return presets;
    return undefined;
  });
});

afterEach(cleanup);

describe("useCliCommand", () => {
  it("launches the named account on the place of the command, through the normal flow", async () => {
    const { store } = setup();
    await act(async () => {});
    await act(async () => {
      emitTauriEvent("cli-command", { kind: "launch", account: "main", placeId: 606849621 });
    });
    await waitFor(() => expect(store.launchMultiple).toHaveBeenCalledWith([11], { placeId: "606849621" }));
    expect(confirmJoin).toHaveBeenCalledWith([11]);
    // O evento limpa a cópia que o backend guardou.
    expect(invokeMock).toHaveBeenCalledWith("take_cli_command");
    expect(invokeMock.mock.calls.filter((c) => c[0] === "take_cli_command")).toHaveLength(2);
  });

  it("launches without a place when the command has none (the screen's own place applies)", async () => {
    const { store } = setup();
    await act(async () => {});
    await act(async () => {
      emitTauriEvent("cli-command", { kind: "launch", account: "bravo", placeId: null });
    });
    await waitFor(() => expect(store.launchMultiple).toHaveBeenCalledWith([22], undefined));
  });

  it("does not launch when the person says no to the join-online question", async () => {
    confirmJoin.mockResolvedValue(false);
    const { store } = setup();
    await act(async () => {});
    await act(async () => {
      emitTauriEvent("cli-command", { kind: "launch", account: "alpha" });
    });
    await waitFor(() => expect(confirmJoin).toHaveBeenCalled());
    expect(store.launchMultiple).not.toHaveBeenCalled();
  });

  it("says so, and launches nothing, when no account matches", async () => {
    const { store } = setup();
    await act(async () => {});
    await act(async () => {
      emitTauriEvent("cli-command", { kind: "launch", account: "nobody" });
    });
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("No account matches nobody", "warn"));
    expect(store.launchMultiple).not.toHaveBeenCalled();
  });

  it("runs the request the backend kept from before the screen opened", async () => {
    pending = { kind: "launch", account: "alpha", placeId: 5 };
    const { store } = setup();
    await waitFor(() => expect(store.launchMultiple).toHaveBeenCalledWith([11], { placeId: "5" }));
    expect(store.launchMultiple).toHaveBeenCalledTimes(1);
  });

  it("waits for the accounts to load before running", async () => {
    pending = { kind: "launch", account: "alpha" };
    const store = setStore({ accounts: [] });
    const hook = renderHook(() => useCliCommand());
    await act(async () => {});
    expect(store.launchMultiple).not.toHaveBeenCalled();
    // As contas chegam (vault destrancado).
    setStore({ ...store, accounts: ACCOUNTS });
    hook.rerender();
    await waitFor(() => expect(store.launchMultiple).toHaveBeenCalled());
  });

  it("launches the named preset", async () => {
    presets = [{ id: "p1", name: "Night farm", userIds: [11, 22], placeId: 1, jobId: "" }];
    const { store } = setup();
    await act(async () => {});
    await act(async () => {
      emitTauriEvent("cli-command", { kind: "preset", name: "night FARM" });
    });
    await waitFor(() => expect(store.launchPreset).toHaveBeenCalledWith(expect.objectContaining({ id: "p1" })));
  });

  it("says so when no preset has that name", async () => {
    presets = [{ id: "p1", name: "Day", userIds: [11], placeId: 1, jobId: "" }];
    const { store } = setup();
    await act(async () => {});
    await act(async () => {
      emitTauriEvent("cli-command", { kind: "preset", name: "Night" });
    });
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("No preset matches Night", "warn"));
    expect(store.launchPreset).not.toHaveBeenCalled();
  });
});
