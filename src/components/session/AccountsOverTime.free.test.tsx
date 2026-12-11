import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { AccountsOverTime } from "./AccountsOverTime";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { renderWithStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks } from "../../test-utils/tauriMocks";

describe("AccountsOverTime (free build)", () => {
  beforeEach(resetTauriMocks);
  afterEach(cleanup);

  it("shows the chart locked with the PRO badge, never hidden, and asks the backend for nothing", () => {
    renderWithStore(<AccountsOverTime />);
    const card = screen.getByTestId("accounts-over-time-locked");
    expect(card).toHaveTextContent("Accounts over time");
    expect(screen.getByTestId("pro-badge")).toHaveAttribute("data-pro-feature", "session_history");
    expect(card.querySelector("svg")?.closest("[aria-hidden=true]")).not.toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("opens the upgrade dialog for session history", async () => {
    renderWithStore(<AccountsOverTime />);
    await userEvent.click(screen.getByRole("button", { name: /Unlock with PRO/ }));
    expect(openUpgradeDialog).toHaveBeenCalledWith("session_history");
  });
});
