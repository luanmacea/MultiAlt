import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { ChecksTab } from "./ChecksTab";

afterEach(cleanup);

describe("Settings › Checks", () => {
  it("keeps the checklists, and Report a problem lives only on the Session page", () => {
    // Pedido do dono (15/11/2026): o relatório de quedas fica só na Session, onde
    // a pessoa vê as quedas e entende o que reportar.
    render(<ChecksTab />);
    expect(screen.getByText("Launch does nothing?")).toBeInTheDocument();
    expect(screen.getByText("Login browser does nothing?")).toBeInTheDocument();
    expect(screen.queryByText("Account dropped and did not come back?")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Report a problem" })).not.toBeInTheDocument();
  });
});
