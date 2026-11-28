import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "2.4.0") }));
// A build grátis (14/11/2026): criar e restaurar backups é PRO (apagar é grátis)
// (`backups`). Os backups que já existem aparecem e ficam como estão; exportar
// as contas na hora continua grátis.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { BackupsTab } from "./BackupsTab";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { setStore } from "../../test-utils/renderWithStore";
import { confirmMock, promptMock, resetPromptMocks } from "../../test-utils/promptMocks";
import { invokeMock, resetTauriMocks, setInvokeMap } from "../../test-utils/tauriMocks";
import type { BackupAccountsExport, BackupEntry } from "../../types";

const SAVED: BackupEntry = {
  id: "b1",
  fileName: "backup-20260924-100000-before-the-move.zip",
  createdAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
  label: "Before the move",
  sizeBytes: 1536 * 1024,
  files: ["AccountData.json", "RAMSettings.ini"],
  valid: true,
};

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  vi.mocked(openUpgradeDialog).mockClear();
  setInvokeMap({
    list_backups: [SAVED],
    backups_info: { dir: "C:/Users/tester/AppData/Local/MultiAlt", portable: false, totalBytes: 1536 * 1024, count: 1 },
  });
  setStore({});
});
afterEach(cleanup);

const asked = () => invokeMock.mock.calls.map((call) => String(call[0]));

describe("Settings › Backups in the free build", () => {
  it("lists the backups already on disk, untouched", async () => {
    render(<BackupsTab active />);
    const row = await screen.findByTestId("backup-b1");
    expect(within(row).getByText("Before the move")).toBeInTheDocument();
    expect(screen.getByTestId("backups-pro-hint")).toBeInTheDocument();
  });

  it("Create backup is shown with the PRO badge and only opens the upgrade", async () => {
    render(<BackupsTab active />);
    await screen.findByTestId("backup-b1");
    const create = screen.getByRole("button", { name: /Create backup/ });
    expect(within(create).getByTestId("pro-badge")).toBeInTheDocument();
    await userEvent.click(create);
    expect(openUpgradeDialog).toHaveBeenCalledWith("backups");
    expect(promptMock).not.toHaveBeenCalled();
    expect(asked()).not.toContain("create_backup");
  });

  it("Restore only opens the upgrade", async () => {
    render(<BackupsTab active />);
    const row = await screen.findByTestId("backup-b1");
    const restore = within(row).getByRole("button", { name: /Restore/ });
    expect(within(restore).getByTestId("pro-badge")).toBeInTheDocument();
    await userEvent.click(restore);
    expect(openUpgradeDialog).toHaveBeenCalledWith("backups");
    expect(asked()).not.toContain("restore_backup");
  });

  it("Delete works without PRO (no badge, no upgrade)", async () => {
    confirmMock.mockResolvedValue(true);
    render(<BackupsTab active />);
    const row = await screen.findByTestId("backup-b1");
    const del = within(row).getByRole("button", { name: "Delete this backup" });
    expect(del).not.toBeDisabled();
    expect(within(del).queryByTestId("pro-badge")).toBeNull();
    await userEvent.click(del);
    expect(openUpgradeDialog).not.toHaveBeenCalled();
    expect(confirmMock).toHaveBeenCalled();
    expect(asked()).toContain("delete_backup");
  });

  it("keeps exporting the accounts right away", async () => {
    render(<BackupsTab active />);
    await screen.findByTestId("backup-b1");
    expect(screen.getByRole("button", { name: "Export accounts" })).not.toBeDisabled();
  });
});

/**
 * Pedido do dono (21/11/2026): restaurar é PRO, então ninguém pode ficar com as
 * contas presas num backup. "Export as .txt" é grátis, avisa que o arquivo é
 * legível antes de gravar, pede a senha do app quando ela existe e diz que
 * backup não deu para abrir.
 */
describe("Settings › Backups › accounts in your backups (.txt, free)", () => {
  const EXPORTED: BackupAccountsExport = {
    path: "C:/Users/tester/AppData/Local/MultiAlt/exports/MultiAlt-backup-accounts-unprotected-20261121-103000.txt",
    accounts: 3,
    backups: [
      { fileName: SAVED.fileName, label: "Before the move", createdAt: SAVED.createdAt, status: "exported", accounts: 3 },
      { fileName: "backup-20261001-000000-old-pc.zip", label: "Old PC", createdAt: "2026-10-01T00:00:00Z", status: "locked", accounts: 0 },
      { fileName: "backup-20260901-000000.zip", label: null, createdAt: "2026-09-01T00:00:00Z", status: "damaged", accounts: 0 },
    ],
  };

  const exportButton = () => screen.getByRole("button", { name: "Export as .txt" });
  const exportCalls = () => invokeMock.mock.calls.filter((call) => call[0] === "export_backup_accounts_txt");

  it("is free: no PRO badge, no upgrade", async () => {
    render(<BackupsTab active />);
    await screen.findByTestId("backup-b1");
    expect(exportButton()).not.toBeDisabled();
    expect(within(exportButton()).queryByTestId("pro-badge")).toBeNull();
  });

  it("warns that the file is readable before writing, and writes nothing when cancelled", async () => {
    confirmMock.mockResolvedValue(false);
    render(<BackupsTab active />);
    await screen.findByTestId("backup-b1");
    await userEvent.click(exportButton());
    expect(confirmMock).toHaveBeenCalledWith(
      expect.stringMatching(/anyone who gets it can log in to these accounts/),
      true,
      expect.anything()
    );
    expect(exportCalls()).toHaveLength(0);
    expect(openUpgradeDialog).not.toHaveBeenCalled();
  });

  it("exports and says where the file is and which backups could not be opened", async () => {
    confirmMock.mockResolvedValue(true);
    setInvokeMap({
      list_backups: [SAVED],
      backups_info: { dir: "C:/x", portable: false, totalBytes: 1, count: 1 },
      export_backup_accounts_txt: EXPORTED,
    });
    render(<BackupsTab active />);
    await screen.findByTestId("backup-b1");
    await userEvent.click(exportButton());
    expect(exportCalls()).toEqual([["export_backup_accounts_txt", { password: null }]]);
    expect(promptMock).not.toHaveBeenCalled();
    expect(await screen.findByText("Accounts exported: 3")).toBeInTheDocument();
    expect(screen.getByText(EXPORTED.path!)).toBeInTheDocument();
    expect(screen.getByText(/This file is not protected/)).toBeInTheDocument();
    expect(screen.getByText(/Not exported from Old PC: it is locked with a password or key from another time/)).toBeInTheDocument();
    expect(screen.getByText("Not exported from backup-20260901-000000.zip: the file is damaged.")).toBeInTheDocument();
  });

  it("asks for the app password when the app has one, and sends it", async () => {
    confirmMock.mockResolvedValue(true);
    promptMock.mockResolvedValue("app-password");
    setStore({ accountsEncrypted: true });
    setInvokeMap({
      list_backups: [SAVED],
      backups_info: { dir: "C:/x", portable: false, totalBytes: 1, count: 1 },
      export_backup_accounts_txt: EXPORTED,
    });
    render(<BackupsTab active />);
    await screen.findByTestId("backup-b1");
    await userEvent.click(exportButton());
    expect(promptMock).toHaveBeenCalledWith(expect.stringMatching(/app password/), "", { masked: true });
    expect(exportCalls()).toEqual([["export_backup_accounts_txt", { password: "app-password" }]]);
  });

  it("cancelling the password writes nothing, and a wrong one is shown", async () => {
    confirmMock.mockResolvedValue(true);
    promptMock.mockResolvedValue(null);
    setStore({ accountsEncrypted: true });
    render(<BackupsTab active />);
    await screen.findByTestId("backup-b1");
    await userEvent.click(exportButton());
    expect(exportCalls()).toHaveLength(0);

    promptMock.mockResolvedValue("wrong");
    setInvokeMap({
      list_backups: [SAVED],
      backups_info: { dir: "C:/x", portable: false, totalBytes: 1, count: 1 },
      export_backup_accounts_txt: () => {
        throw "Wrong password.";
      },
    });
    await userEvent.click(exportButton());
    expect(await screen.findByText("Wrong password.")).toBeInTheDocument();
  });

  it("asks for the password when the backend says the app has one", async () => {
    confirmMock.mockResolvedValue(true);
    promptMock.mockResolvedValue("app-password");
    setInvokeMap({
      list_backups: [SAVED],
      backups_info: { dir: "C:/x", portable: false, totalBytes: 1, count: 1 },
      export_backup_accounts_txt: ({ password }: { password: string | null }) => {
        if (!password) throw "APP_PASSWORD_REQUIRED";
        return EXPORTED;
      },
    } as never);
    render(<BackupsTab active />);
    await screen.findByTestId("backup-b1");
    await userEvent.click(exportButton());
    expect(await screen.findByText("Accounts exported: 3")).toBeInTheDocument();
    expect(exportCalls().map((call) => call[1])).toEqual([{ password: null }, { password: "app-password" }]);
  });

  it("without backups there is nothing to export", async () => {
    setInvokeMap({ list_backups: [], backups_info: { dir: "C:/x", portable: false, totalBytes: 0, count: 0 } });
    render(<BackupsTab active />);
    await screen.findByText(/No backups yet/);
    expect(exportButton()).toBeDisabled();
  });
});
