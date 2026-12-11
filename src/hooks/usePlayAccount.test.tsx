import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../store", async () => (await import("../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../test-utils/tauriMocks")).tauriEventMock());

const confirmJoin = vi.fn(async (_ids: number[]) => true);
vi.mock("./useJoinOnlineWarning", () => ({ useJoinOnlineWarning: () => confirmJoin }));
vi.mock("./useRootPlace", () => ({ resolveRootPlace: async (id: number) => id }));
vi.mock("./useAccountLiveState", () => ({
  useAccountLiveState: () => ({ state: "idle" }),
  useLastPlace: () => ({ placeId: 606849621 }),
}));

import { usePlayAccount } from "./usePlayAccount";
import { makeAccount, setStore } from "../test-utils/renderWithStore";
import { resetTauriMocks } from "../test-utils/tauriMocks";

beforeEach(() => {
  resetTauriMocks();
  confirmJoin.mockClear();
});
afterEach(cleanup);

describe("usePlayAccount launch origin", () => {
  it("row_play_sends_ask_roblox_update", async () => {
    const store = setStore({ accounts: [makeAccount({ UserID: 7 })] });
    const { result } = renderHook(() => usePlayAccount(7));
    await act(async () => {
      await result.current.play();
    });
    expect(store.joinServer).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ placeId: "606849621", askRobloxUpdate: true })
    );
  });
});
