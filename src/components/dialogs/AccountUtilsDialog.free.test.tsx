import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// Build grátis: copiar o avatar para várias contas é do lote de avatares (PRO).
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));

import { AccountUtilsDialog } from "./AccountUtilsDialog";
import { makeAccount, setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks } from "../../test-utils/tauriMocks";

beforeEach(resetTauriMocks);
afterEach(cleanup);

describe("Account Utilities in the free build", () => {
  it("shows copying the avatar to other accounts locked, without the batch", async () => {
    const account = makeAccount({ UserID: 42, Username: "ann" });
    setStore({ accounts: [account, makeAccount({ UserID: 43 })], selectedIds: new Set([42]), selectedAccounts: [account] });
    render(<AccountUtilsDialog open onClose={() => {}} />);
    await userEvent.click(screen.getByRole("tab", { name: "Avatar" }));
    expect(screen.getByTestId("pro-locked-copy-avatar")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Copy to/ })).toBeNull();
    expect(invokeMock).not.toHaveBeenCalledWith("avatar_copy_to_accounts", expect.anything());
  });
});
