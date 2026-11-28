/**
 * Contrato B16, build grátis (`IS_PRO_BUILD = false`): o store não chama nem
 * ouve nada das funções PRO e abre a página Plans no lugar. A superfície do
 * contexto é a mesma das duas builds (o grátis mostra o PRO travado, nunca
 * esconde).
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LaunchPresetView } from "../../types";

const h = vi.hoisted(() => ({ invoke: vi.fn(), listened: [] as string[], upgrade: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => h.invoke(cmd, args),
  isTauri: () => false,
  convertFileSrc: (p: string) => p,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string) => {
    h.listened.push(event);
    return Promise.resolve(() => {});
  },
}));
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: (...args: unknown[]) => h.upgrade(...args) }));

import { StoreProvider, useStore } from "../../store";

const PRESET: LaunchPresetView = {
  id: "p1",
  name: "Farm",
  userIds: [1],
  placeId: 1,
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

const PRO_COMMANDS = ["check_accounts", "launch_preset", "get_friend_link_state", "get_follow_user_state"];
const PRO_EVENTS = ["launch-preset", "account-check-progress", "friend-link-state", "follow-user-state"];

beforeEach(() => {
  h.invoke.mockReset();
  h.upgrade.mockReset();
  h.listened.length = 0;
  h.invoke.mockImplementation(async (cmd: string) => {
    switch (cmd) {
      case "needs_password":
      case "is_accounts_encrypted":
        return false;
      case "get_accounts":
      case "get_running_instances":
      case "get_unidentified_clients":
      case "batched_get_avatar_headshots":
        return [];
      case "get_all_settings":
        return {};
      default:
        return null;
    }
  });
});

afterEach(() => cleanup());

async function renderStore() {
  const wrapper = ({ children }: { children: ReactNode }) => createElement(StoreProvider, null, children);
  const view = renderHook(() => useStore(), { wrapper });
  await waitFor(() => expect(view.result.current.initialized).toBe(true));
  return view;
}

describe("B16 — build grátis", () => {
  it("não ouve eventos nem lê estados que só a PRO tem", async () => {
    await renderStore();
    await waitFor(() => expect(h.listened).toContain("closed-clients"));
    for (const event of PRO_EVENTS) expect(h.listened).not.toContain(event);
    const sent = h.invoke.mock.calls.map((c) => c[0]);
    for (const cmd of PRO_COMMANDS) expect(sent).not.toContain(cmd);
  });

  it("checkAccounts abre a página Plans em batch_actions e devolve null sem chamar o backend", async () => {
    const { result } = await renderStore();
    let summary: unknown = "x";
    await act(async () => {
      summary = await result.current.checkAccounts([1, 2]);
    });
    expect(summary).toBeNull();
    expect(h.upgrade).toHaveBeenCalledWith("batch_actions");
    expect(h.invoke.mock.calls.map((c) => c[0])).not.toContain("check_accounts");
  });

  it("launchPreset abre a página Plans em launch_presets e devolve 'refused'", async () => {
    const { result } = await renderStore();
    let attempt = "";
    await act(async () => {
      attempt = await result.current.launchPreset(PRESET);
    });
    expect(attempt).toBe("refused");
    expect(h.upgrade).toHaveBeenCalledWith("launch_presets");
    expect(h.invoke.mock.calls.map((c) => c[0])).not.toContain("launch_preset");
  });

  it("começa com a edição grátis padrão", async () => {
    const { result } = await renderStore();
    expect(result.current.runningEdition).toBe("standard");
  });
});
