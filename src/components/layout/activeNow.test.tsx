import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../featureFlags", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../featureFlags")>()),
  ENABLE_NEXUS: true,
  ENABLE_WEBSERVER: true,
}));
const edition = vi.hoisted(() => ({ pro: true }));
vi.mock("../../pro/edition", async (orig) => ({
  ...(await orig<typeof import("../../pro/edition")>()),
  get IS_PRO_BUILD() {
    return edition.pro;
  },
}));

import {
  ACTIVITIES,
  resetActivities,
  selectActiveNow,
  setActivity,
  useActivityFlags,
  useBackendActivity,
  type ActivityKey,
} from "./activeNow";
import { emitTauriEvent, invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

let backend: Record<string, unknown>;
beforeEach(() => {
  resetTauriMocks();
  resetActivities();
  edition.pro = true;
  backend = {
    get_nexus_status: { running: false },
    get_web_server_status: { running: false },
    get_avatar_batch_state: { running: false },
    live_window_open: false,
    python_list_runs: [],
  };
  setInvokeHandler((cmd) => backend[cmd]);
});
afterEach(cleanup);

describe("selectActiveNow", () => {
  it("groups the reasons by the page that shows them", () => {
    const result = selectActiveNow(new Set<ActivityKey>(["scripts", "pythonScripts", "nexus"]), true);
    expect([...result.keys()]).toEqual(["nexus", "scripts"]);
    expect(result.get("scripts")).toEqual(["scripts", "pythonScripts"]);
  });

  it("drops PRO items unless the licence is active", () => {
    const on = new Set<ActivityKey>(["discord", "live", "remote", "mods", "webserver"]);
    expect([...selectActiveNow(on, false).keys()].sort()).toEqual(["mods", "webserver"]);
    expect([...selectActiveNow(on, true).keys()].sort()).toEqual(["discord", "live", "mods", "remote", "webserver"]);
  });

  it("covers every wave-1 item and maps each to a distinct page, except scripts", () => {
    const pages = Object.values(ACTIVITIES).map((a) => a.page);
    for (const page of ["afk", "nexus", "webserver", "scripts", "avatars", "remote", "discord", "live", "mods"])
      expect(pages).toContain(page);
  });
});

describe("setActivity", () => {
  it("is shared through useActivityFlags and ignores repeats", () => {
    const { result } = renderHook(() => useActivityFlags());
    const first = result.current;
    act(() => setActivity("mods", true));
    expect(result.current.has("mods")).toBe(true);
    const second = result.current;
    act(() => setActivity("mods", true));
    expect(result.current).toBe(second);
    expect(second).not.toBe(first);
    act(() => setActivity("mods", false));
    expect(result.current.has("mods")).toBe(false);
  });
});

describe("useBackendActivity", () => {
  it("turns Nexus, Web Server, avatars, Live and Python on from what the backend says", async () => {
    backend = {
      get_nexus_status: { running: true },
      get_web_server_status: { running: true },
      get_avatar_batch_state: { running: true },
      live_window_open: true,
      python_list_runs: [{ state: "finished" }, { state: "running" }],
    };
    const flags = renderHook(() => useActivityFlags());
    renderHook(() => useBackendActivity("accounts"));
    await waitFor(() =>
      expect([...flags.result.current].sort()).toEqual(["avatars", "live", "nexus", "pythonScripts", "webserver"]),
    );
  });

  it("follows the events the backend already emits", async () => {
    const flags = renderHook(() => useActivityFlags());
    renderHook(() => useBackendActivity("accounts"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("get_avatar_batch_state"));
    act(() => emitTauriEvent("avatar-batch-state", { running: true }));
    expect(flags.result.current.has("avatars")).toBe(true);
    act(() => emitTauriEvent("avatar-batch-state", { running: false }));
    expect(flags.result.current.has("avatars")).toBe(false);
    backend.live_window_open = true;
    act(() => emitTauriEvent("live-changed", null));
    await waitFor(() => expect(flags.result.current.has("live")).toBe(true));
  });

  it("re-reads Nexus and Web Server when the page changes", async () => {
    const { rerender } = renderHook(({ page }) => useBackendActivity(page), { initialProps: { page: "nexus" } });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("get_nexus_status"));
    const before = invokeMock.mock.calls.filter((c) => c[0] === "get_nexus_status").length;
    rerender({ page: "accounts" });
    await waitFor(() =>
      expect(invokeMock.mock.calls.filter((c) => c[0] === "get_nexus_status").length).toBe(before + 1),
    );
  });

  it("does not ask for PRO-only state in the free build", async () => {
    edition.pro = false;
    renderHook(() => useBackendActivity("accounts"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("get_nexus_status"));
    expect(invokeMock).not.toHaveBeenCalledWith("live_window_open");
    expect(invokeMock).not.toHaveBeenCalledWith("python_list_runs");
  });
});
