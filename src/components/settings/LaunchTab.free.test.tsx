import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
// A build grátis: a pergunta do Multi Roblox voltou a ser grátis (14/11/2026),
// como a build do bootstrapper (12/11/2026); as duas funcionam igual à PRO.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));

import { LaunchTab } from "./LaunchTab";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { useSettings } from "../../hooks/useSettings";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

let userAgent: { mockRestore: () => void } | null = null;

function Harness() {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return <LaunchTab s={s} />;
}

beforeEach(() => {
  resetTauriMocks();
  vi.mocked(openUpgradeDialog).mockClear();
  setInvokeHandler((cmd) => (cmd === "get_all_settings" ? { General: { RobloxBuildSource: "Bloxstrap" } } : undefined));
  userAgent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
});
afterEach(() => {
  cleanup();
  userAgent?.mockRestore();
});

describe("Settings › Launch in the free build", () => {
  it("has the Multi Roblox prompt working, with no lock", async () => {
    render(<Harness />);
    const ask = await screen.findByRole("switch", { name: "Ask to turn on Multi Roblox when opening several accounts" });
    expect(ask).toHaveAttribute("aria-checked", "true");
    // O único selo da aba é o da opção PRO travada (esperar o PC assentar).
    const locked = screen.getByTestId("pro-locked-setting-launch-settle");
    for (const badge of screen.queryAllByTestId("pro-badge")) expect(locked.contains(badge)).toBe(true);
    // Free neighbours stay.
    expect(screen.getByText("Multi Roblox")).toBeInTheDocument();
    expect(screen.getByText("Check Bans Before Launch")).toBeInTheDocument();
  });

  it("keeps the bootstrapper build choice working, with no lock", async () => {
    render(<Harness />);
    const select = await screen.findByRole("button", { name: "Roblox build" });
    // The saved choice shows as it is (the free build no longer ignores it).
    expect(select).toHaveTextContent("Bloxstrap");
    expect(screen.queryByTestId("pro-locked-row-bootstrapper_launch")).toBeNull();
    await userEvent.click(select);
    await userEvent.click(screen.getByRole("button", { name: "Voidstrap" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", {
        section: "General",
        key: "RobloxBuildSource",
        value: "Voidstrap",
      })
    );
    expect(openUpgradeDialog).not.toHaveBeenCalled();
  });

  it("saves the Multi Roblox prompt choice", async () => {
    render(<Harness />);
    await userEvent.click(await screen.findByRole("switch", { name: "Ask to turn on Multi Roblox when opening several accounts" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", { section: "General", key: "AskEnableMultiRbx", value: "false" })
    );
    expect(openUpgradeDialog).not.toHaveBeenCalled();
  });
});

describe("Settings › Launch › Wait for the PC to settle (free build)", () => {
  it("shows the option locked with the PRO badge, never hidden, and opens the upgrade", async () => {
    render(<Harness />);
    const locked = await screen.findByTestId("pro-locked-setting-launch-settle");
    expect(locked).toHaveTextContent("Wait for the PC to settle before the next account");
    expect(locked.querySelector('[data-testid="pro-badge"]')).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenCalledWith("launch_settle");
  });

  it("keeps the retry limit free", async () => {
    render(<Harness />);
    expect(await screen.findByLabelText("Automatic retries before giving up")).not.toBeDisabled();
  });
});
