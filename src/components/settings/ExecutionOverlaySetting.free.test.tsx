import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
// A build grátis: o overlay de execução é PRO e aparece travado no lugar (nada PRO some).
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { ExecutionOverlaySetting } from "./ExecutionOverlaySetting";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { invokeMock, resetTauriMocks } from "../../test-utils/tauriMocks";

beforeEach(() => {
  resetTauriMocks();
  vi.mocked(openUpgradeDialog).mockClear();
});
afterEach(cleanup);

describe("run overlay in the free build", () => {
  it("shows locked with the PRO badge and calls no run overlay command", async () => {
    render(<ExecutionOverlaySetting />);
    const row = await screen.findByTestId("pro-locked-setting-execution_overlay");
    expect(within(row).getByTestId("pro-badge")).toBeInTheDocument();
    expect(within(row).getByText("Show run progress on the account window")).toBeInTheDocument();
    await userEvent.click(within(row).getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenLastCalledWith("execution_overlay");
    for (const call of invokeMock.mock.calls) {
      expect(String(call[0])).not.toContain("execution_overlay");
    }
  });
});
