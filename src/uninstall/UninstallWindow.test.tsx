import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());

import i18n from "../i18n";
import { UninstallWindow } from "./UninstallWindow";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../test-utils/tauriMocks";
import type { UninstallOverview, UninstallReport } from "./uninstallFlow";

function overview(partial: Partial<UninstallOverview> = {}): UninstallOverview {
  return {
    language: null,
    dataDir: "C:\\Users\\me\\AppData\\Local\\Roblox Account Manager",
    testMode: false,
    otherInstanceRunning: false,
    robloxRunning: true,
    canRemoveProgram: true,
    choices: [
      { choice: "keepData", bytes: 0, items: [] },
      { choice: "accounts", bytes: 2048, items: [{ item: "accountFile", path: "a", bytes: 2048 }] },
      { choice: "everything", bytes: 5 * 1024 * 1024, items: [{ item: "dataFolder", path: "d", bytes: 5 * 1024 * 1024 }] },
    ],
    ...partial,
  };
}

const okReport = (choice: UninstallReport["choice"]): UninstallReport => ({
  choice,
  targets: [],
  deleted: choice === "keepData" ? 0 : 3,
  failed: 0,
  refused: 0,
  keptSettingsRestore: false,
  canRemoveProgram: true,
});

let current = overview();

beforeEach(() => {
  resetTauriMocks();
  current = overview();
  setInvokeHandler((cmd, args) => {
    if (cmd === "uninstall_overview") return current;
    if (cmd === "uninstall_run") return okReport((args as { choice: UninstallReport["choice"] }).choice);
    if (cmd === "uninstall_remove_program") return true;
    return undefined;
  });
});
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});

describe("Uninstall screen", () => {
  it("opens with Keep my data selected and keeps it without asking for a confirmation", async () => {
    render(<UninstallWindow />);
    const keep = await screen.findByRole("radio", { name: /Keep my data/ });
    expect(keep).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: /Delete everything/ })).toHaveAttribute("aria-checked", "false");
    await userEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await screen.findByText("Your data was kept.");
    expect(invokeMock).toHaveBeenCalledWith("uninstall_run", { choice: "keepData", confirmed: false });
    expect(screen.queryByText("Saved passwords cannot be recovered.")).toBeNull();
  });

  it("deleting needs a second screen that says in bold that passwords cannot be recovered", async () => {
    render(<UninstallWindow />);
    await userEvent.click(await screen.findByRole("radio", { name: /Delete everything/ }));
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    const warning = await screen.findByText("Saved passwords cannot be recovered.");
    expect(warning.tagName).toBe("STRONG");
    expect(invokeMock).not.toHaveBeenCalledWith("uninstall_run", expect.anything());
    const destroy = screen.getByRole("button", { name: "Delete and uninstall" });
    expect(destroy).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox", { name: "I understand that this cannot be undone" }));
    expect(destroy).toBeEnabled();
    await userEvent.click(destroy);
    await screen.findByText("3 item(s) deleted.");
    expect(invokeMock).toHaveBeenCalledWith("uninstall_run", { choice: "everything", confirmed: true });
    await userEvent.click(screen.getByRole("button", { name: "Remove the program" }));
    expect(invokeMock).toHaveBeenCalledWith("uninstall_remove_program");
  });

  it("Back from the confirmation deletes nothing", async () => {
    render(<UninstallWindow />);
    await userEvent.click(await screen.findByRole("radio", { name: /Delete my accounts/ }));
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await userEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(await screen.findByRole("radio", { name: /Delete my accounts/ })).toHaveAttribute("aria-checked", "true");
    expect(invokeMock).not.toHaveBeenCalledWith("uninstall_run", expect.anything());
  });

  it("shows the size of each choice and what it deletes", async () => {
    render(<UninstallWindow />);
    expect(await screen.findByRole("radio", { name: /Delete everything.*5\.0 MB on this PC/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: /Delete my accounts/ }));
    expect(screen.getByRole("list", { name: "What will be deleted" })).toHaveTextContent("Saved accounts and their key");
  });

  it("waits while another MultiAlt is open", async () => {
    current = overview({ otherInstanceRunning: true });
    render(<UninstallWindow />);
    await screen.findByText(/Waiting for MultiAlt to close/);
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    current = overview({ otherInstanceRunning: false });
    await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled(), { timeout: 3000 });
  });

  it("without a known installation it points to Windows Settings instead", async () => {
    setInvokeHandler((cmd, args) => {
      if (cmd === "uninstall_overview") return overview({ canRemoveProgram: false });
      if (cmd === "uninstall_run") return { ...okReport((args as { choice: UninstallReport["choice"] }).choice), canRemoveProgram: false };
      return undefined;
    });
    render(<UninstallWindow />);
    await userEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await screen.findByText(/open Windows Settings › Apps/);
    expect(screen.queryByRole("button", { name: "Remove the program" })).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("follows the app language and has the texts in Portuguese and Spanish", async () => {
    current = overview({ language: "pt" });
    render(<UninstallWindow />);
    expect(await screen.findByRole("radio", { name: /Manter meus dados/ })).toBeInTheDocument();
    cleanup();
    current = overview({ language: "es" });
    render(<UninstallWindow />);
    expect(await screen.findByRole("radio", { name: /Conservar mis datos/ })).toBeInTheDocument();
  });
});
