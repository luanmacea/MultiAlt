import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
// Build grátis: o relatório de quedas inteiro é PRO (`drop_report`, 14/11/2026).
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { DropReasonsView } from "./DropReasonsView";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { makeAccount, renderWithStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

const accounts = [makeAccount({ UserID: 10, Username: "SecretMain" })];

beforeEach(() => {
  resetTauriMocks();
  vi.mocked(openUpgradeDialog).mockClear();
  // Se a tela pedisse o relatório, viria um de verdade — e não pode aparecer.
  setInvokeHandler((cmd) => {
    if (cmd === "get_drop_report") throw new Error("the free build must not ask for the drop report");
    return undefined;
  });
});
afterEach(cleanup);

describe("Drop report in the free build", () => {
  it("shows the report's layout blurred, block by block, with the PRO way in on top", async () => {
    renderWithStore(<DropReasonsView />, { accounts });
    const head = screen.getByTestId("drop-report-locked");
    expect(within(head).getByRole("heading", { level: 2 })).toHaveTextContent("Drop report");
    expect(within(head).getByTestId("pro-badge")).toHaveAttribute("data-pro-feature", "drop_report");

    await userEvent.click(within(head).getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenCalledWith("drop_report");

    const preview = screen.getByTestId("drop-report-preview");
    // As seções do relatório estão lá, com o nome legível...
    for (const name of ["Drops", "Top reasons", "When they dropped", "Each drop", "Diagnosis"]) {
      expect(preview).toHaveTextContent(name);
    }
    // ...e os dados de cada uma borrados, em blocos separados.
    expect(preview.querySelectorAll(".drop-locked-blur").length).toBeGreaterThanOrEqual(6);
    expect(preview.querySelectorAll(".drop-locked-cell").length).toBeGreaterThan(0);
  });

  it("keeps the blurred part out of the Tab order, the mouse and screen readers", () => {
    renderWithStore(<DropReasonsView />, { accounts });
    const preview = screen.getByTestId("drop-report-preview");
    expect(preview).toHaveAttribute("aria-hidden", "true");
    expect(preview).toHaveAttribute("inert");
    expect(preview.querySelectorAll("button, a, input, [tabindex]").length).toBe(0);
    // O único controle da aba é o do upgrade (sem período, cópia ou Clear history).
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Unlock with PRO"]);
  });

  it("never asks the backend for the report and shows no real data", () => {
    renderWithStore(<DropReasonsView />, { accounts });
    expect(invokeMock.mock.calls.some((c) => c[0] === "get_drop_report")).toBe(false);
    const preview = screen.getByTestId("drop-report-preview");
    expect(preview).not.toHaveTextContent("SecretMain");
    // Dados de mentira mascarados: só zeros, nunca um número de verdade (o
    // diagnóstico borrado são as frases de exemplo de sempre).
    const data = [...preview.querySelectorAll(".drop-locked-blur:not([data-example]), .drop-locked-cell")].map(
      (el) => el.textContent ?? ""
    );
    expect(data.length).toBeGreaterThan(0);
    expect(data.join(" ")).not.toMatch(/[1-9]/);
    // Nada do relatório de verdade (PRO) foi montado.
    for (const id of ["drop-stats", "drop-reason-list", "drop-timeline", "drop-detail-list", "drop-copy-support"]) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
  });
});
