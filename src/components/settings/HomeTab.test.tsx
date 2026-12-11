import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));

import { HomeTab } from "./HomeTab";
import { useSettings } from "../../hooks/useSettings";
import { setStore, storeRef } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import i18n from "../../i18n";

// Itens 4 e 5 do lote de referência (06/12/2026): a Home de Settings
// mostra o essencial — configuração pronta e as FastFlags de desempenho.

let stored: Record<string, Record<string, string>> = {};

function Harness({ onRequestReset }: { onRequestReset?: () => void }) {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return <HomeTab s={s} onRequestReset={onRequestReset} />;
}

beforeEach(async () => {
  resetTauriMocks();
  window.localStorage.clear();
  await i18n.changeLanguage("en");
  stored = { Optimization: { NormalEnableFastFlags: "false", NormalFastFlagsJson: "" } };
  setStore({});
  setInvokeHandler((cmd) => (cmd === "get_all_settings" ? stored : undefined));
});
afterEach(cleanup);

describe("Settings › Home", () => {
  it("home_shows_anti_aliasing_and_texture_quality", async () => {
    render(<Harness />);
    expect(await screen.findByTestId("fastflag-control-textures")).toHaveTextContent("Texture quality");
    expect(screen.getByTestId("fastflag-control-msaa")).toHaveTextContent("Anti-aliasing");
    expect(screen.getByRole("switch", { name: /Use allowed FastFlags/ })).toBeInTheDocument();
  });

  it("picking_texture_quality_writes_the_normal_profile_json", async () => {
    render(<Harness />);
    const row = await screen.findByTestId("fastflag-control-textures");
    await userEvent.click(within(row).getByRole("button", { name: "Texture quality" }));
    await userEvent.click(await within(row).findByRole("button", { name: "Lowest" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", {
        section: "Optimization",
        key: "NormalEnableFastFlags",
        value: "true",
      })
    );
    const saved = invokeMock.mock.calls
      .filter((c) => c[0] === "update_setting" && (c[1] as { key: string }).key === "NormalFastFlagsJson")
      .map((c) => JSON.parse((c[1] as { value: string }).value))
      .pop();
    expect(saved).toEqual({ DFFlagTextureQualityOverrideEnabled: "True", DFIntTextureQualityOverride: "0" });
  });

  it("easy_setup_button_opens_the_page", async () => {
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: /Open Easy setup/ }));
    expect(storeRef.current!.setActivePage).toHaveBeenCalledWith("easySetup");
  });

  it("reset_to_default_opens_the_reset_dialog_of_the_page", async () => {
    const onRequestReset = vi.fn();
    render(<Harness onRequestReset={onRequestReset} />);
    await userEvent.click(await screen.findByRole("button", { name: /Reset to default/ }));
    expect(onRequestReset).toHaveBeenCalledTimes(1);
  });

  it("home_has_no_pro_apply_button_in_free", async () => {
    render(<Harness />);
    await screen.findByTestId("fastflag-control-textures");
    expect(screen.queryByRole("button", { name: /Apply optimizations/ })).toBeNull();
  });

  it("has the three groups in order", async () => {
    const { container } = render(<Harness />);
    await screen.findByTestId("fastflag-control-textures");
    expect(Array.from(container.querySelectorAll<HTMLElement>("[data-settings-group]")).map((g) => g.dataset.settingsGroup)).toEqual([
      "home-defaults",
      "home-performance",
      "home-share",
    ]);
  });
});
