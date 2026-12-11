/**
 * B04 contract: Settings › Optimization (`OptimizationTab`, only the parts
 * the tab itself decides): which launch profiles exist, falling back to
 * Normal when a profile goes away, the "moved to Window management" notice
 * and the FastFlags allowlist it re-exports. Free build (the profiles are
 * free; "While you play" is shown locked). See
 * docs/gpl-rewrite/specs/B04-versions-windows-optimization.md, §10.2.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { OptimizationTab, WINDOWS_FASTFLAG_ALLOWLIST as REEXPORTED } from "../../settings/OptimizationTab";
import { PerformanceTab } from "../../settings/PerformanceTab";
import { WINDOWS_FASTFLAG_ALLOWLIST } from "../../../utils/fastFlagPresets";
import { useSettings } from "../../../hooks/useSettings";
import { setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";
import type { PlatformCapabilities } from "../../../types";

let stored: Record<string, Record<string, string>> = {};

function Harness() {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  // O conteúdo foi para Settings › Performance (06/12/2026); a Optimization só aponta para lá.
  return (
    <>
      <OptimizationTab s={s} />
      <PerformanceTab s={s} />
    </>
  );
}

function renderTab(general: Record<string, string>) {
  stored = { General: general };
  setStore({ platformCapabilities: { os: "windows" } as PlatformCapabilities });
  render(<Harness />);
}

async function expectSaved(section: string, key: string, value: string) {
  await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("update_setting", { section, key, value }));
}

beforeEach(() => {
  resetTauriMocks();
  setInvokeHandler((cmd, args) => {
    if (cmd === "get_all_settings") return stored;
    if (cmd === "update_setting") {
      const a = args as { section: string; key: string; value: string };
      stored = { ...stored, [a.section]: { ...(stored[a.section] ?? {}), [a.key]: a.value } };
    }
    return undefined;
  });
});

afterEach(cleanup);

describe("OptimizationTab contract — profiles", () => {
  it("without Auto Rejoin there is only Normal (no picker) and its keys are Normal*", async () => {
    renderTab({ BottingEnabled: "false" });
    await userEvent.click(await screen.findByRole("switch", { name: "Tune the Roblox process on Windows" }));
    await expectSaved("Optimization", "NormalEnableProcessPolicy", "true");
    expect(screen.queryByRole("radiogroup", { name: "Optimization profile" })).not.toBeInTheDocument();
  });

  it("Auto Rejoin with shared settings (the default) still has only Normal", async () => {
    renderTab({ BottingEnabled: "true" });
    expect(await screen.findByRole("switch", { name: "Main account and alts share the same client settings" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    expect(screen.queryByRole("radiogroup", { name: "Optimization profile" })).not.toBeInTheDocument();
  });

  it("separate settings add Auto Rejoin Main and Alt, each with its own keys", async () => {
    renderTab({ BottingEnabled: "true", BottingUseSharedClientProfile: "false" });
    const group = await screen.findByRole("radiogroup", { name: "Optimization profile" });
    const radios = Array.from(group.querySelectorAll('[role="radio"]')).map((r) => r.textContent);
    expect(radios).toEqual(["Normal", "Auto Rejoin Main", "Auto Rejoin Alt"]);

    await userEvent.click(screen.getByRole("radio", { name: "Auto Rejoin Alt" }));
    await userEvent.click(screen.getByRole("switch", { name: "Tune the Roblox process on Windows" }));
    await expectSaved("Optimization", "BottingBotEnableProcessPolicy", "true");

    await userEvent.click(screen.getByRole("radio", { name: "Auto Rejoin Main" }));
    await userEvent.click(screen.getByRole("switch", { name: "Tune the Roblox process on Windows" }));
    await expectSaved("Optimization", "BottingPlayerEnableProcessPolicy", "true");
  });

  it("when the selected profile goes away the tab falls back to Normal", async () => {
    renderTab({ BottingEnabled: "true", BottingUseSharedClientProfile: "false" });
    await userEvent.click(await screen.findByRole("radio", { name: "Auto Rejoin Alt" }));
    await userEvent.click(screen.getByRole("switch", { name: "Main account and alts share the same client settings" }));
    await expectSaved("General", "BottingUseSharedClientProfile", "true");
    await waitFor(() =>
      expect(screen.queryByRole("radiogroup", { name: "Optimization profile" })).not.toBeInTheDocument()
    );
    await userEvent.click(screen.getByRole("switch", { name: "Tune the Roblox process on Windows" }));
    await expectSaved("Optimization", "NormalEnableProcessPolicy", "true");
  });

  it("points to Window management for window size and grid", async () => {
    renderTab({});
    expect(await screen.findByText("Window size and grid moved to Window management.")).toBeInTheDocument();
  });
});

describe("OptimizationTab contract — FastFlags allowlist mirror", () => {
  it("re-exports the Roblox list, same names and order as the backend", () => {
    expect(REEXPORTED).toBe(WINDOWS_FASTFLAG_ALLOWLIST);
    expect([...WINDOWS_FASTFLAG_ALLOWLIST]).toEqual([
      "DFIntCSGLevelOfDetailSwitchingDistance",
      "DFIntCSGLevelOfDetailSwitchingDistanceL12",
      "DFIntCSGLevelOfDetailSwitchingDistanceL23",
      "DFIntCSGLevelOfDetailSwitchingDistanceL34",
      "FFlagHandleAltEnterFullscreenManually",
      "DFFlagTextureQualityOverrideEnabled", "DFIntTextureQualityOverride",
      "FIntDebugForceMSAASamples",
      "DFFlagDisableDPIScale",
      "FFlagDebugGraphicsPreferD3D11",
      "FFlagDebugSkyGray", "DFFlagDebugPauseVoxelizer",
      "DFIntDebugFRMQualityLevelOverride",
      "FIntFRMMaxGrassDistance",
      "FIntFRMMinGrassDistance",
      "FFlagDebugGraphicsPreferVulkan",
      "FFlagDebugGraphicsPreferOpenGL",
      "FIntGrassMovementReducedMotionFactor",
    ]);
  });
});
