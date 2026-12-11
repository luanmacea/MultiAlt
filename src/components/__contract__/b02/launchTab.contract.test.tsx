/**
 * B02 contract: Settings › Launch (`LaunchTab`). The INI key and default of
 * every switch, the number limits, the Windows-only rows and the "wrong
 * account" picker. See docs/gpl-rewrite/specs/B02-launch-multiroblox-tracking.md,
 * §1.6 and §11.4.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());

import { LaunchTab } from "../../settings/LaunchTab";
import { useSettings } from "../../../hooks/useSettings";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";

let stored: Record<string, Record<string, string>> = {};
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

function renderTab(general: Record<string, string> = {}, agent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)") {
  stored = { General: general };
  userAgent?.mockRestore();
  userAgent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
  render(<Harness />);
}

async function expectSaved(key: string, value: string) {
  await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("update_setting", { section: "General", key, value }));
}

beforeEach(() => {
  resetTauriMocks();
  setInvokeHandler((cmd) => (cmd === "get_all_settings" ? stored : undefined));
});
afterEach(() => {
  cleanup();
  userAgent?.mockRestore();
  userAgent = null;
});

describe("LaunchTab contract", () => {
  it.each([
    [/^Multi Roblox/, "EnableMultiRbx", "true", "false"],
    [/^Close Roblox when Multi Roblox needs it/, "AutoCloseRobloxForMultiRbx", "false", "true"],
    [/^Launch one account at a time/, "AsyncJoin", "false", "true"],
    [/^Random delay between accounts/, "AccountJoinDelayRandom", "false", "true"],
    [/^Start the next account once the previous one is in the game/, "WaitForGameJoin", "true", "false"],
    [/^Clear the last Roblox sign-in before launching/, "ClearRobloxSignInBeforeLaunch", "true", "false"],
    [/^Check Bans Before Launch/, "CheckModerationBeforeLaunch", "true", "false"],
    [/^Warn before joining with online accounts/, "WarnOnOnlineJoin", "true", "false"],
    [/^Close the previous client on its own/, "AutoCloseLastProcess", "false", "true"],
    [/^Random Job ID/, "ShuffleJobId", "false", "true"],
  ])("%s writes General.%s (default %s)", async (label, key, initial, toggled) => {
    // EnableMultiRbx is written as true by the settings defaults (B13); here
    // it starts as the stored value so the switch shows it.
    renderTab(key === "EnableMultiRbx" ? { EnableMultiRbx: "true" } : {});
    const toggle = await screen.findByRole("switch", { name: label });
    expect(toggle).toHaveAttribute("aria-checked", initial);
    await userEvent.click(toggle);
    await expectSaved(key, toggled);
  });

  it("keeps the teleport reservation off and disabled while Multi Roblox is off", async () => {
    renderTab({ EnableMultiRbx: "false" });
    const reserve = await screen.findByRole("switch", { name: /^Experimental: keep clients open across teleports/ });
    expect(reserve).toHaveAttribute("aria-checked", "false");
    expect(reserve).toHaveAttribute("aria-disabled", "true");
    cleanup();
    invokeMock.mockClear();
    renderTab({ EnableMultiRbx: "true" });
    const enabled = await screen.findByRole("switch", { name: /^Experimental: keep clients open across teleports/ });
    expect(enabled).not.toHaveAttribute("aria-disabled");
    await userEvent.click(enabled);
    await expectSaved("ReserveSingletonEvent", "true");
  });

  // Item 14 (dono, 06/12): o piso fixo de 8 s virou um piso técnico de 1 s.
  it("never saves a join delay below 1 s or above 60 s", async () => {
    renderTab({ AccountJoinDelay: "10" });
    const field = await screen.findByRole("textbox", { name: "Delay between accounts" });
    fireEvent.change(field, { target: { value: "0" } });
    await expectSaved("AccountJoinDelay", "1");
    fireEvent.change(field, { target: { value: "500" } });
    await expectSaved("AccountJoinDelay", "60");
  });

  it("turning the random delay on gives it a top above the minimum, shown as its own field", async () => {
    renderTab({ AccountJoinDelay: "10", AccountJoinDelayMax: "0" });
    expect(screen.queryByRole("textbox", { name: "Delay between accounts: top" })).toBeNull();
    await userEvent.click(await screen.findByRole("switch", { name: /^Random delay between accounts/ }));
    await expectSaved("AccountJoinDelayRandom", "true");
    await expectSaved("AccountJoinDelayMax", "20");
    expect(await screen.findByRole("textbox", { name: "Delay between accounts: top" })).toBeInTheDocument();
  });

  it("asks by default when an account opens as another one, and saves the choice", async () => {
    renderTab();
    const picker = await screen.findByRole("button", { name: "When an account opens as a different Roblox account" });
    expect(picker).toHaveTextContent("Ask me");
    await userEvent.click(picker);
    await userEvent.click(await screen.findByRole("button", { name: "Stop the queue" }));
    await expectSaved("WrongAccountQueue", "stop");
  });

  it("shows the Windows-only rows only on Windows", async () => {
    renderTab({}, "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)");
    await screen.findByRole("switch", { name: /^Multi Roblox/ });
    for (const label of [
      /^Experimental: keep clients open across teleports/,
      /^Start the next account once the previous one is in the game/,
      /^Clear the last Roblox sign-in before launching/,
    ]) {
      expect(screen.queryByRole("switch", { name: label })).toBeNull();
    }
    expect(screen.queryByRole("button", { name: "When an account opens as a different Roblox account" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Roblox build" })).toBeNull();
    expect(screen.getByRole("switch", { name: /^Close Roblox when Multi Roblox needs it/ })).toBeInTheDocument();
  });
});
