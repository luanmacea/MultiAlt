import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());

import { PasswordCsvImport, rowWrites, type PasswordImportRow } from "./PasswordCsvImport";
import { makeAccount, setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import { confirmMock, promptAnswers, resetPromptMocks } from "../../test-utils/promptMocks";

const CSV = "username,password\nann,secret-ann\nbob,secret-bob\nzed,secret-zed\n";
const PREVIEW: PasswordImportRow[] = [
  { line: 2, username: "ann", userId: 1, status: "add" },
  { line: 3, username: "bob", userId: 2, status: "replace" },
  { line: 4, username: "zed", userId: null, status: "noMatch" },
];

function setup(onDone = vi.fn()) {
  setStore({ accounts: [makeAccount({ UserID: 1, Username: "ann" }), makeAccount({ UserID: 2, Username: "bob" })] });
  render(<PasswordCsvImport onDone={onDone} />);
  return onDone;
}

async function choose() {
  const file = new File([CSV], "passwords.csv", { type: "text/csv" });
  await userEvent.upload(screen.getByLabelText("Choose a CSV file", { selector: "input" }), file);
}

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  setInvokeHandler((cmd) => {
    if (cmd === "preview_password_import") return PREVIEW;
    if (cmd === "apply_password_import") return { saved: 1, skipped: 0 };
    return undefined;
  });
});
afterEach(cleanup);

describe("PasswordCsvImport", () => {
  it("only add and replace can write", () => {
    expect(rowWrites("add") && rowWrites("replace")).toBe(true);
    for (const s of ["same", "older", "noMatch", "mismatch", "conflict", "duplicate", "emptyPassword", "notRoblox", "invalid"] as const) {
      expect(rowWrites(s)).toBe(false);
    }
  });

  it("previews the file before saving anything, and never shows a password", async () => {
    setup();
    await choose();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("preview_password_import", { csv: CSV }));
    expect(await screen.findByText(/Will replace the saved one/)).toBeInTheDocument();
    expect(screen.getByText(/no saved account with this username or ID/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/secret-/);
    expect(invokeMock).not.toHaveBeenCalledWith("apply_password_import", expect.anything());
    // Linha sem conta salva não tem como ser marcada.
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  });

  it("saves nothing without the confirmation", async () => {
    setup();
    await choose();
    await userEvent.click(await screen.findByRole("button", { name: "Save 2 password(s)" }));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(String(confirmMock.mock.calls[0][0])).toMatch(/history/);
    expect(invokeMock).not.toHaveBeenCalledWith("apply_password_import", expect.anything());
  });

  it("saves only the accounts left checked", async () => {
    promptAnswers.confirm = true;
    const onDone = setup();
    await choose();
    await userEvent.click(await screen.findByRole("checkbox", { name: /bob/ }));
    await userEvent.click(screen.getByRole("button", { name: "Save 1 password(s)" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("apply_password_import", { csv: CSV, userIds: [1] }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("Saved 1 password(s)."));
  });
});
