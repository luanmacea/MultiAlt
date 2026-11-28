import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());

import { cachedRootPlace, clearRootPlaceCache, resolveRootPlace } from "./useRootPlace";
import { invokeMock, resetTauriMocks, setInvokeMap } from "../test-utils/tauriMocks";

/**
 * O raiz do jogo de um place, para o Play da lista de contas (teste de ponta a
 * ponta de 13/11/2026: o histórico tinha um sub-place de teleporte em que o
 * Roblox não deixa entrar).
 */

const SUB = 112593144270962;
const ROOT = 13083893317;

beforeEach(() => {
  resetTauriMocks();
  clearRootPlaceCache();
});

describe("resolveRootPlace", () => {
  it("asks the backend once and keeps the answer for the place and its root", async () => {
    setInvokeMap({ resolve_root_place: () => ROOT });
    expect(await resolveRootPlace(SUB)).toBe(ROOT);
    expect(await resolveRootPlace(SUB)).toBe(ROOT);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("resolve_root_place", { placeId: SUB });
    expect(cachedRootPlace(ROOT)).toBe(ROOT);
  });

  it("no answer is no place, and the next click asks again", async () => {
    setInvokeMap({ resolve_root_place: () => null });
    expect(await resolveRootPlace(SUB)).toBeNull();
    setInvokeMap({ resolve_root_place: () => ROOT });
    expect(await resolveRootPlace(SUB)).toBe(ROOT);
  });

  it("a failing command or a junk answer is no place, never an error", async () => {
    setInvokeMap({
      resolve_root_place: () => {
        throw new Error("offline");
      },
    });
    expect(await resolveRootPlace(SUB)).toBeNull();
    setInvokeMap({ resolve_root_place: () => "13083893317" });
    expect(await resolveRootPlace(SUB)).toBeNull();
    setInvokeMap({ resolve_root_place: () => 0 });
    expect(await resolveRootPlace(SUB)).toBeNull();
  });

  it("an invalid place does not reach the backend", async () => {
    expect(await resolveRootPlace(0)).toBeNull();
    expect(await resolveRootPlace(-5)).toBeNull();
    expect(await resolveRootPlace(Number.NaN)).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
