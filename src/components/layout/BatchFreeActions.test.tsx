import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { CheckAccountsMenuItem } from "./BatchFreeActions";
import { makeAccount, renderWithStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeMap } from "../../test-utils/tauriMocks";

const ACCOUNTS = [makeAccount({ UserID: 1, Username: "one" }), makeAccount({ UserID: 2, Username: "two" })];

beforeEach(() => resetTauriMocks());
afterEach(cleanup);

/**
 * "Check emails" em lote (lote RAM+, onda 6): o mesmo ritmo do "Check
 * accounts" (backend), resultado na janela das ações, endereço mascarado.
 */
describe("Check emails in the Actions menu", () => {
  it("reads the emails of the selected accounts and shows them masked in the results window", async () => {
    setInvokeMap({
      check_accounts_email: [
        { userId: 1, state: "verified", masked: "alice@example.com", error: null },
        { userId: 2, state: "none", masked: null, error: null },
      ],
    });
    const onClose = vi.fn();
    const { store } = renderWithStore(<CheckAccountsMenuItem accounts={ACCOUNTS} count={2} onClose={onClose} />, {
      accounts: ACCOUNTS,
    });
    await userEvent.click(screen.getByRole("button", { name: /Check Emails \(2\)/ }));
    expect(onClose).toHaveBeenCalled();
    expect(invokeMock).toHaveBeenCalledWith("check_accounts_email", { userIds: [1, 2] });
    expect(store.startActionReport).toHaveBeenCalledWith("check-emails", "Check emails", [1, 2]);
    await waitFor(() => expect(store.finishActionReport).toHaveBeenCalled());
    const report = vi.mocked(store.finishActionReport).mock.calls[0][0];
    expect(report?.rows).toEqual([
      { userId: 1, outcome: "ok", detail: "Verified: a***@example.com" },
      { userId: 2, outcome: "skipped", detail: "No email on this account" },
    ]);
    expect(JSON.stringify(report)).not.toContain("alice");
  });

  it("is waiting while a Check accounts batch runs (one batch at a time)", () => {
    renderWithStore(<CheckAccountsMenuItem accounts={ACCOUNTS} count={2} onClose={vi.fn()} />, {
      accounts: ACCOUNTS,
      accountCheckProgress: { done: 1, total: 2 },
    });
    expect(screen.getByRole("button", { name: /Check Emails \(2\)/ })).toBeDisabled();
  });
});
