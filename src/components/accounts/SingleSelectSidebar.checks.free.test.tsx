import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// A build grátis: o banimento e os termos ficam em linhas soltas. Na PRO elas
// viram linhas do relatório "Check account" (AccountReportCard.test.tsx).
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { DetailSidebar } from "./DetailSidebar";
import { makeAccount, setStore } from "../../test-utils/renderWithStore";
import { resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import { promptAnswers, resetPromptMocks } from "../../test-utils/promptMocks";
import type { StoreValue } from "../../store";

const A = makeAccount({ UserID: 1, Username: "ann", Description: "farm alt" });
const B = makeAccount({ UserID: 2, Username: "bob" });

function renderSidebar(overrides: Partial<StoreValue> = {}, selected = [A]) {
  const store = setStore({
    accounts: [A, B],
    selectedIds: new Set(selected.map((a) => a.UserID)),
    selectedAccounts: selected,
    ...overrides,
  });
  render(<DetailSidebar />);
  return store;
}

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  setInvokeHandler((cmd) => (cmd === "versions_list_installed" ? [] : undefined));
});

afterEach(cleanup);

/** Ideia 8: moderação no painel da conta, com consulta sob demanda. */
describe("DetailSidebar — moderation", () => {
  it("checks the ban status on demand", async () => {
    const store = renderSidebar();
    await userEvent.click(screen.getByRole("button", { name: "Check ban status" }));
    expect(store.checkModeration).toHaveBeenCalledWith(1);
  });

  it("says nothing was checked yet before the first check", () => {
    renderSidebar();
    expect(screen.getByText("Ban status not checked yet")).toBeInTheDocument();
  });

  it("shows the state and the moderator note once known", () => {
    renderSidebar({
      moderationByUserId: new Map([
        [1, { state: "warned", until: null, note: "Be nice in chat", punishment: "Warn" }],
      ]),
    });
    expect(screen.getByText("Warned")).toBeInTheDocument();
    expect(screen.getByText(/Be nice in chat/)).toBeInTheDocument();
  });

  it("shows a clean account as such", () => {
    renderSidebar({
      moderationByUserId: new Map([[1, { state: "clean", until: null, note: null, punishment: null }]]),
    });
    expect(screen.getByText("No moderation")).toBeInTheDocument();
  });
});

/** Acordos atualizados (Termos / Privacidade): o mesmo desenho da moderação. */
describe("DetailSidebar — terms", () => {
  it("says nothing was checked yet and checks on demand", async () => {
    const store = renderSidebar();
    expect(screen.getByText("Terms not checked yet")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Check terms" }));
    expect(store.checkTerms).toHaveBeenCalledWith(1);
  });

  it("shows a clean account as having no pending terms", () => {
    renderSidebar({ termsByUserId: new Map([[1, { kind: "none" }]]) });
    expect(screen.getByText("No pending terms")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accept terms" })).not.toBeInTheDocument();
  });

  it("lists the pending titles and accepts only after the confirmation", async () => {
    const pending = new Map([
      [
        1,
        {
          kind: "pending" as const,
          pending: [
            { id: "a-1", title: "Terms of Use" },
            { id: "a-2", title: "Privacy Policy" },
          ],
        },
      ],
    ]);
    promptAnswers.confirm = false;
    const store = renderSidebar({ termsByUserId: pending });
    expect(screen.getByTestId("terms-status-text")).toHaveTextContent("Terms pending: Terms of Use, Privacy Policy");

    await userEvent.click(screen.getByRole("button", { name: "Accept terms" }));
    expect(store.acceptTerms).not.toHaveBeenCalled();

    promptAnswers.confirm = true;
    await userEvent.click(screen.getByRole("button", { name: "Accept terms" }));
    await waitFor(() => expect(store.acceptTerms).toHaveBeenCalledWith(1));
  });

  it("always offers the browser as the way out for a pending account", async () => {
    const store = renderSidebar({
      termsByUserId: new Map([[1, { kind: "pending" as const, pending: [{ id: "", title: "Agreement" }] }]]),
    });
    // Sem id do acordo, a API não é tentada: só "Check terms" e o navegador.
    expect(screen.queryByRole("button", { name: "Accept terms" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Open in browser" }));
    expect(store.openAccountBrowser).toHaveBeenCalledWith(1);
  });

  it("shows why the check failed instead of a clean account", () => {
    renderSidebar({ termsByUserId: new Map([[1, { kind: "error", message: "Try again in a minute." }]]) });
    expect(screen.getByTestId("terms-status-text")).toHaveTextContent("Couldn't check terms: Try again in a minute.");
  });
});

