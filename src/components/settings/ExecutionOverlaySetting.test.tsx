import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: true }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { ExecutionOverlaySetting } from "./ExecutionOverlaySetting";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

let saved = false;

beforeEach(() => {
  resetTauriMocks();
  saved = false;
  setInvokeHandler((cmd, args) => {
    if (cmd === "get_execution_overlay_enabled") return saved;
    if (cmd === "set_execution_overlay_enabled") {
      saved = (args as { enabled: boolean }).enabled;
      return saved;
    }
    return undefined;
  });
});
afterEach(cleanup);

describe("Settings › App › Overlay › run overlay (PRO)", () => {
  it("starts unchecked (off by default) and turning it on saves it", async () => {
    render(<ExecutionOverlaySetting />);
    const row = await screen.findByTestId("execution-overlay-setting");
    const sw = within(row).getByRole("switch");
    await waitFor(() => expect(sw).not.toBeDisabled());
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(within(row).getByTestId("pro-badge")).toBeInTheDocument();
    fireEvent.click(sw);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("set_execution_overlay_enabled", { enabled: true }));
    await waitFor(() => expect(sw).toHaveAttribute("aria-checked", "true"));
  });

  it("shows locked when the licence refuses", async () => {
    setInvokeHandler((cmd) => {
      if (cmd === "get_execution_overlay_enabled") throw "PRO_REQUIRED:execution_overlay";
      return undefined;
    });
    render(<ExecutionOverlaySetting />);
    expect(await screen.findByTestId("pro-locked-setting-execution_overlay")).toBeInTheDocument();
  });
});
