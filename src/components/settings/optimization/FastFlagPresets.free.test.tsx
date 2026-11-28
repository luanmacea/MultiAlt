import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
// A build grátis (14/11/2026): os padrões prontos de FastFlags
// (`fastflag_presets`) são PRO. Os cartões aparecem no lugar, travados, e os
// menus "Or pick each one" continuam grátis.
vi.mock("../../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { OptimizationTab } from "../OptimizationTab";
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
  return <OptimizationTab s={s} />;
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
  it("shows the three cards in place, locked, with the PRO badge and their descriptions", async () => {
    render(<Harness />);
    const locked = await screen.findByTestId("pro-locked-fastflag-presets");
    expect(locked).toHaveAttribute("data-pro-locked", "fastflag_presets");
    const row = screen.getByText("Ready-made profiles").closest(".set-row") as HTMLElement;
    expect(within(row).getByTestId("pro-badge")).toHaveAttribute("data-pro-feature", "fastflag_presets");
    for (const [id, name] of [
      ["nuke", "Nuke rendering"],
      ["fps", "More FPS"],
      ["memory", "Less video memory"],
    ]) {
      const card = within(locked).getByTestId(`fastflag-preset-${id}`);
      expect(card).toHaveTextContent(name);
      expect(card.querySelector(".set-tile-hint")?.textContent?.length ?? 0).toBeGreaterThan(20);
      // Nada de "+": o botão do cartão é o cadeado do upgrade.
      expect(within(card).queryByRole("button", { name: `Add ${name}` })).toBeNull();
      expect(within(card).getByRole("button", { name: `Unlock with PRO: ${name}` })).toBeInTheDocument();
    }
    // O "+" de verdade (só PRO) não está na tela.
    expect(document.querySelector('[data-testid^="fastflag-preset-add-"]')).toBeNull();
  });

  it("opens the upgrade dialog and never adds flags or rewrites what was saved", async () => {
    render(<Harness />);
    const locked = await screen.findByTestId("pro-locked-fastflag-presets");
    await userEvent.click(within(locked).getByRole("button", { name: "Unlock with PRO: Nuke rendering" }));
    expect(openUpgradeDialog).toHaveBeenLastCalledWith("fastflag_presets");
    vi.mocked(openUpgradeDialog).mockClear();
    await userEvent.click(within(locked).getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenLastCalledWith("fastflag_presets");
    expect(fastFlagWrites()).toEqual([]);
    // As chaves que vieram de um padrão continuam no JSON e nos menus.
    expect(screen.getByLabelText("Allowed FastFlags (JSON)")).toHaveValue(SAVED_JSON);
    expect(within(screen.getByTestId("fastflag-control-textures")).getByRole("button", { name: "Texture quality" })).toHaveTextContent(
      "Lowest"
    );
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
