import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
// A build grátis (14/11/2026): os perfis de otimização vieram do projeto
// original e são grátis; "While you play" e a devolução das configurações do
// Roblox são PRO e aparecem no lugar, travados (regra B: nada PRO some).
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { OptimizationTab as OptTab } from "./OptimizationTab";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { useSettings } from "../../hooks/useSettings";
import { setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import type { PlatformCapabilities } from "../../types";

let stored: Record<string, Record<string, string>> = {};

function Harness() {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return <OptTab s={s} />;
}

beforeEach(() => {
  resetTauriMocks();
  vi.mocked(openUpgradeDialog).mockClear();
  // Quem já usava tudo isso numa versão anterior: as escolhas ficam gravadas.
  stored = {
    General: {
      BottingEnabled: "true",
      BottingUseSharedClientProfile: "false",
      RestoreRobloxSettingsOnExit: "false",
      UnlockFPS: "true",
      // "Best size for each monitor" é PRO (13/11/2026): gravado ligado, não
      // pode desabilitar nada na grátis.
      OverrideClientWindowSize: "true",
      GridAutoFit: "true",
    },
    Optimization: { FollowFocus: "true", MuteBackgroundClients: "true", MemoryLimit: "2048" },
  };
  // Com `live-audio` no binário a opção de mudo aparece (travada) na grátis.
  setStore({
    platformCapabilities: { os: "windows", supportsLiveAudio: true, supportsMemoryTrim: true } as PlatformCapabilities,
  });
  setInvokeHandler((cmd) => (cmd === "get_all_settings" ? stored : undefined));
});
afterEach(cleanup);

describe("Settings › Optimization in the free build", () => {
  it("shows the optimization profiles working, main and alt profiles included", async () => {
    render(<Harness />);
    const unlock = await screen.findByRole("switch", { name: /Unlock FPS/ });
    expect(unlock).toHaveAttribute("aria-checked", "true");
    expect(unlock).not.toHaveAttribute("aria-disabled");
    for (const label of [/Tune the Roblox process on Windows/, /Use allowed FastFlags/, /Main account and alts share the same client settings/]) {
      expect(screen.getByRole("switch", { name: label })).not.toHaveAttribute("aria-disabled");
    }
    // Perfis separados de main/alt gravados: o seletor aparece com os três.
    const picker = screen.getByRole("radiogroup", { name: "Optimization profile" });
    expect(within(picker).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Normal", "Auto Rejoin Main", "Auto Rejoin Alt"]);
    expect(screen.queryByTestId("pro-locked-row-optimization")).toBeNull();
    // Tamanho de janela e grade foram para a página Window management.
    expect(screen.getByTestId("moved-to-window-management")).toBeInTheDocument();
  });

  it("saves a profile setting like any free option", async () => {
    render(<Harness />);
    const unlock = await screen.findByRole("switch", { name: /Unlock FPS/ });
    await userEvent.click(unlock);
    expect(unlock).toHaveAttribute("aria-checked", "false");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", { section: "General", key: "UnlockFPS", value: "false" })
    );
  });

  // Grátis desde 28/11/2026 (pedido do dono): liga e grava, sem selo PRO.
  it("restoring the Roblox settings is free: the switch works and saves", async () => {
    render(<Harness />);
    await screen.findByText("Restore Roblox settings when no game is open");
    const toggle = screen.getByRole("switch", { name: /Restore Roblox settings when no game is open/ });
    expect(toggle).not.toHaveAttribute("aria-disabled", "true");
    await userEvent.click(toggle);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", { section: "General", key: "RestoreRobloxSettingsOnExit", value: "true" })
    );
  });

  it("shows every PRO option in place, locked, with the badge and the upgrade", async () => {
    render(<Harness />);
    const expected: Array<[string, string]> = [
      ["pro-locked-setting-free-background-memory", "background_windows"],
      ["pro-locked-setting-mute-background", "background_windows"],
      ["pro-locked-setting-memory-limit", "memory_limit"],
      ["pro-locked-setting-close-over-limit", "memory_limit"],
    ];
    for (const [testId, feature] of expected) {
      const row = await screen.findByTestId(testId);
      expect(within(row).getByTestId("pro-badge")).toBeInTheDocument();
      const toggle = within(row).queryByRole("switch");
      if (toggle) {
        expect(toggle).toHaveAttribute("aria-disabled", "true");
        expect(toggle).toHaveAttribute("aria-checked", "false");
      }
      await userEvent.click(within(row).getByRole("button", { name: "Unlock with PRO" }));
      expect(openUpgradeDialog).toHaveBeenLastCalledWith(feature);
    }
    expect(screen.queryByTestId("pro-locked-setting-restore_roblox_settings")).not.toBeInTheDocument();
    // Nenhuma opção PRO é gravada (o que estava gravado fica como está).
    for (const key of ["FollowFocus", "MuteBackgroundClients", "MemoryLimit"]) {
      expect(invokeMock).not.toHaveBeenCalledWith("update_setting", expect.objectContaining({ key }));
    }
  });
});
