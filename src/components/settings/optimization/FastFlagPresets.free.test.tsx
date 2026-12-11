import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
// A build grátis: os padrões prontos de FastFlags são grátis desde 05/12/2026
// (foram PRO de 14/11 a 05/12), com a prévia das mudanças antes de gravar.
vi.mock("../../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { OptimizationTab } from "../OptimizationTab";
import { PerformanceTab } from "../PerformanceTab";
import { openUpgradeDialog } from "../../../pro/upgradeDialogState";
import { useSettings } from "../../../hooks/useSettings";
import { setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";
import type { PlatformCapabilities } from "../../../types";

// O que um "Nuke rendering" de uma versão anterior deixou gravado.
const SAVED_JSON = '{\n  "DFFlagTextureQualityOverrideEnabled": "True",\n  "DFIntTextureQualityOverride": "0",\n  "FFlagDebugSkyGray": "True"\n}';
let stored: Record<string, Record<string, string>> = {};

function Harness() {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return <><OptimizationTab s={s} /><PerformanceTab s={s} /></>;
}

const fastFlagWrites = () =>
  invokeMock.mock.calls.filter(
    (c) => c[0] === "update_setting" && /FastFlags/.test(String((c[1] as { key: string }).key))
  );

beforeEach(() => {
  resetTauriMocks();
  vi.mocked(openUpgradeDialog).mockClear();
  stored = { Optimization: { NormalEnableFastFlags: "true", NormalFastFlagsJson: SAVED_JSON } };
  setStore({ platformCapabilities: { os: "windows" } as PlatformCapabilities });
  setInvokeHandler((cmd) => (cmd === "get_all_settings" ? stored : undefined));
});
afterEach(cleanup);

describe("Ready-made FastFlag profiles in the free build", () => {
  it("shows the three cards with their + and no PRO badge (free since 05/12/2026)", async () => {
    render(<Harness />);
    const row = (await screen.findByText("Ready-made profiles")).closest(".set-row") as HTMLElement;
    expect(within(row).queryByTestId("pro-badge")).toBeNull();
    expect(screen.queryByTestId("pro-locked-fastflag-presets")).toBeNull();
    for (const [id, name] of [
      ["nuke", "Nuke rendering"],
      ["fps", "More FPS"],
      ["memory", "Less video memory"],
    ]) {
      const card = within(row).getByTestId(`fastflag-preset-${id}`);
      expect(card).toHaveTextContent(name);
      expect(card.querySelector(".set-tile-hint")?.textContent?.length ?? 0).toBeGreaterThan(20);
      expect(within(card).getByTestId(`fastflag-preset-add-${id}`)).toBeInTheDocument();
    }
    expect(openUpgradeDialog).not.toHaveBeenCalled();
  });

  it("shows every flag that changes, old to new, and Cancel writes nothing", async () => {
    render(<Harness />);
    await userEvent.click(await screen.findByTestId("fastflag-preset-add-memory"));
    const dialog = await screen.findByTestId("confirm-changes-dialog");
    // "Less video memory": duas chaves já estavam (de um "Nuke rendering" antigo), só a MSAA muda.
    const rows = within(dialog).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("FIntDebugForceMSAASamples");
    expect(within(rows[0]).getByTestId("confirm-changes-before")).toHaveTextContent("not set");
    expect(within(rows[0]).getByTestId("confirm-changes-after")).toHaveTextContent("0");
    await userEvent.click(within(dialog).getByTestId("confirm-changes-cancel"));
    await waitFor(() => expect(screen.queryByTestId("confirm-changes-dialog")).toBeNull());
    expect(fastFlagWrites()).toEqual([]);
    expect(screen.getByLabelText("Allowed FastFlags (JSON)")).toHaveValue(SAVED_JSON);
  });

  it("adds the preset's flags only after Apply, keeping the flags already there", async () => {
    stored = { Optimization: { NormalEnableFastFlags: "false", NormalFastFlagsJson: SAVED_JSON } };
    render(<Harness />);
    await userEvent.click(await screen.findByTestId("fastflag-preset-add-fps"));
    const dialog = await screen.findByTestId("confirm-changes-dialog");
    expect(fastFlagWrites()).toEqual([]);
    const labels = within(dialog).getAllByRole("listitem").map((li) => li.textContent ?? "");
    // O nome da tela, não a chave do INI (auditoria de 05/12/2026).
    expect(labels.some((l) => l.includes("Use allowed FastFlags"))).toBe(true);
    expect(labels.some((l) => l.includes("NormalEnableFastFlags"))).toBe(false);
    expect(labels.some((l) => l.includes("DFFlagDebugPauseVoxelizer"))).toBe(true);
    await userEvent.click(within(dialog).getByTestId("confirm-changes-apply"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", {
        section: "Optimization",
        key: "NormalEnableFastFlags",
        value: "true",
      })
    );
    const saved = fastFlagWrites()
      .filter((c) => (c[1] as { key: string }).key === "NormalFastFlagsJson")
      .map((c) => JSON.parse((c[1] as { value: string }).value))
      .pop();
    expect(saved).toEqual({
      DFFlagTextureQualityOverrideEnabled: "True",
      DFIntTextureQualityOverride: "0",
      FFlagDebugSkyGray: "True",
      FIntDebugForceMSAASamples: "0",
      DFFlagDebugPauseVoxelizer: "True",
      FIntFRMMinGrassDistance: "0",
      FIntFRMMaxGrassDistance: "0",
      FIntGrassMovementReducedMotionFactor: "0",
    });
    expect(openUpgradeDialog).not.toHaveBeenCalled();
  });

  it("keeps the manual pickers free: a menu still writes its flags", async () => {
    stored = { Optimization: { NormalEnableFastFlags: "false", NormalFastFlagsJson: "" } };
    render(<Harness />);
    const row = await screen.findByTestId("fastflag-control-msaa");
    await userEvent.click(within(row).getByRole("button", { name: "Anti-aliasing" }));
    await userEvent.click(await within(row).findByRole("button", { name: "Off" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", {
        section: "Optimization",
        key: "NormalEnableFastFlags",
        value: "true",
      })
    );
    const saved = fastFlagWrites()
      .filter((c) => (c[1] as { key: string }).key === "NormalFastFlagsJson")
      .map((c) => JSON.parse((c[1] as { value: string }).value))
      .pop();
    expect(saved).toEqual({ FIntDebugForceMSAASamples: "0" });
  });

  /**
   * Dono (14/11/2026): com `auto-fill` os cartões tinham ~180px até numa janela
   * de 2000px e a descrição ia a 6-7 linhas. `auto-fit` divide a largura toda.
   */
  it("lets the cards share the full width instead of squeezing them", () => {
    const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");
    const rule = /\.set-tiles\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/repeat\(auto-fit,\s*minmax\(min\(15rem,\s*100%\),\s*1fr\)\)/);
  });
});
