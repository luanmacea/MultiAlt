/**
 * B01 contract: Settings › Backups in the FREE build (`IS_PRO_BUILD` false).
 * Existing backups are listed and can be deleted; creating and restoring send
 * the person to the upgrade dialog and never reach the backend; exporting the
 * accounts stays free. Nothing reaches the backend: every command is a mock.
 * See docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../../hooks/usePrompt", async () => (await import("../../../test-utils/promptMocks")).promptModuleMock());
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "2.4.0") }));
vi.mock("../../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { BackupsTab } from "../../settings/BackupsTab";
import { openUpgradeDialog } from "../../../pro/upgradeDialogState";
import { setStore } from "../../../test-utils/renderWithStore";
import { confirmMock, promptAnswers, promptMock, resetPromptMocks } from "../../../test-utils/promptMocks";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";
import type { BackupEntry } from "../../../types";

const SAVED: BackupEntry = {
  id: "b1",
  fileName: "backup-20260924-100000.zip",
  createdAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
  label: "Before the move",
  sizeBytes: 1536 * 1024,
  files: ["AccountData.json"],
  valid: true,
};

const commands = () => invokeMock.mock.calls.map((c) => String(c[0]));

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  vi.mocked(openUpgradeDialog).mockClear();
  setInvokeHandler((cmd) => {
    if (cmd === "list_backups") return [SAVED];
    if (cmd === "backups_info") return { dir: "C:/data", portable: false, totalBytes: 1536 * 1024, count: 1 };
    if (cmd === "delete_backup") return true;
    if (cmd === "export_accounts_with_password") return "C:/data/exports/x.json";
    return undefined;
  });
  setStore({});
});
afterEach(cleanup);

describe("Backups in the free build", () => {
  it("lists what is already on disk", async () => {
    render(<BackupsTab active />);
    expect(await screen.findByText("Before the move")).toBeInTheDocument();
    expect(screen.getByTestId("backups-pro-hint")).toBeInTheDocument();
  });

  it("Create backup opens the upgrade dialog for `backups` without prompting or calling the backend", async () => {
    render(<BackupsTab active />);
    await screen.findByText("Before the move");
    await userEvent.click(screen.getByRole("button", { name: /Create backup/ }));
    expect(openUpgradeDialog).toHaveBeenCalledWith("backups");
    expect(promptMock).not.toHaveBeenCalled();
    expect(commands()).not.toContain("create_backup");
  });

  it("Restore opens the upgrade dialog without confirming or calling the backend", async () => {
    render(<BackupsTab active />);
    await screen.findByText("Before the move");
    await userEvent.click(within(screen.getByTestId("backup-b1")).getByRole("button", { name: /Restore/ }));
    expect(openUpgradeDialog).toHaveBeenCalledWith("backups");
    expect(confirmMock).not.toHaveBeenCalled();
    expect(commands()).not.toContain("restore_backup");
  });

  it("Delete still works, after the confirmation", async () => {
    promptAnswers.confirm = true;
    render(<BackupsTab active />);
    await screen.findByText("Before the move");
    await userEvent.click(within(screen.getByTestId("backup-b1")).getByRole("button", { name: "Delete this backup" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_backup", { id: "b1" }));
  });

  it("Export accounts stays free", async () => {
    render(<BackupsTab active />);
    await userEvent.click(await screen.findByRole("button", { name: "Export accounts" }));
    const fields = document.querySelectorAll<HTMLInputElement>('input[type="password"]');
    await userEvent.type(fields[0], "longenough1");
    await userEvent.type(fields[1], "longenough1");
    await userEvent.click(screen.getByRole("button", { name: "Export" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("export_accounts_with_password", { password: "longenough1" }));
    expect(openUpgradeDialog).not.toHaveBeenCalled();
  });
});
