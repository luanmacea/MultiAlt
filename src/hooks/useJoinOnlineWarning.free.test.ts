import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Account } from "../types";

/**
 * Build grátis: a aba Webview é grátis desde 03/12/2026 (dono), então o aviso
 * de conta online também desconta a presença no site que ela causou.
 */
vi.mock("../pro/edition", () => ({ IS_PRO_BUILD: false }));

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => invokeMock(cmd, args),
  isTauri: () => false,
  convertFileSrc: (p: string) => p,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));

import { StoreProvider, useStore } from "../store";
import { PromptProvider } from "./usePrompt";
import { useJoinOnlineWarning } from "./useJoinOnlineWarning";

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
  UserID: 1,
  Fields: {},
  LastAttemptedRefresh: new Date().toISOString(),
  BrowserTrackerID: "",
};

afterEach(cleanup);

describe("useJoinOnlineWarning in the free build", () => {
  it("does not warn about the website presence the Webview tab caused", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case "get_accounts":
          return [ACCOUNT];
        case "get_all_settings":
          return {};
        case "get_presence":
          return [{ userId: 1, userPresenceType: 1 }];
        case "roblox_web_site_presence":
          return [1];
        case "needs_password":
        case "is_accounts_encrypted":
          return false;
        case "batched_get_avatar_headshots":
        case "get_running_instances":
          return [];
        case "get_theme":
          return {};
        default:
          return null;
      }
    });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(StoreProvider, null, createElement(PromptProvider, null, children));
    const { result } = renderHook(() => ({ confirmJoin: useJoinOnlineWarning(), store: useStore() }), { wrapper });
    await waitFor(() => expect(result.current.store.initialized).toBe(true));

    let allowed: boolean | undefined;
    await act(async () => {
      allowed = await result.current.confirmJoin([1]);
    });
    expect(allowed).toBe(true);
    expect(invokeMock.mock.calls.filter((c) => c[0] === "roblox_web_site_presence")).toHaveLength(1);
  });
});
