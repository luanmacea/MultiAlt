import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// Build grátis: copiar o avatar para várias contas é grátis desde 03/12/2026 (dono).
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));

import { AccountUtilsDialog } from "./AccountUtilsDialog";
import { makeAccount, setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks } from "../../test-utils/tauriMocks";

beforeEach(resetTauriMocks);
afterEach(cleanup);

describe("Account Utilities in the free build", () => {
  it("offers copying the avatar to other accounts, with no lock and no PRO badge of its own", async () => {
    const account = makeAccount({ UserID: 42, Username: "ann" });
    setStore({ accounts: [account, makeAccount({ UserID: 43 })], selectedIds: new Set([42]), selectedAccounts: [account] });
    render(<AccountUtilsDialog open onClose={() => {}} />);
    await userEvent.click(screen.getByRole("tab", { name: "Avatar" }));
    expect(await screen.findByRole("button", { name: /^Copy to/ })).toBeInTheDocument();
    expect(screen.queryByTestId("pro-locked-copy-avatar")).toBeNull();
    // Os únicos selos da aba são os do guarda-roupa e do código de roupa (PRO desde 05/12/2026).
    const badges = screen.queryAllByTestId("pro-badge").map((b) => b.getAttribute("data-pro-feature"));
    expect(badges.sort()).toEqual(["avatar_wardrobe", "outfit_codes"]);
  });

  /** O relatório da conta é grátis desde 03/12/2026: o Premium dele aparece aqui também. */
  it("reads the account report for the Premium line", async () => {
    const account = makeAccount({ UserID: 42, Username: "ann" });
    setStore({ accounts: [account], selectedIds: new Set([42]), selectedAccounts: [account] });
    render(<AccountUtilsDialog open onClose={() => {}} />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("get_account_report", { userId: 42 }));
  });
});
