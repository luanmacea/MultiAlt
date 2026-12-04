import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
// A build grátis: as páginas PRO continuam na barra, com o selo.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));

import { NavSidebar } from "./NavSidebar";
import { setStore } from "../../test-utils/renderWithStore";

afterEach(cleanup);

function nav(page: string): HTMLElement {
  return document.querySelector(`[data-nav="${page}"]`) as HTMLElement;
}

describe("NavSidebar in the free build", () => {
  it("keeps Live, Groups and Discord alerts visible with the PRO badge", () => {
    setStore();
    render(<NavSidebar />);
    for (const page of ["live", "groups", "discord"]) {
      expect(within(nav(page)).getByTestId("pro-badge")).toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: /^Live/ })).toBeInTheDocument();
  });

  it("does not badge the free pages", () => {
    setStore();
    render(<NavSidebar />);
    // Avatars é grátis desde 03/12/2026 (dono).
    for (const page of ["accounts", "session", "avatars", "settings"]) {
      expect(within(nav(page)).queryByTestId("pro-badge")).toBeNull();
    }
  });

  // Pedido do dono (14/11/2026): a estrela no GitHub volta só na grátis, logo
  // acima do Discord (quem paga já apoiou). Abre o repositório público.
  it("shows Star on GitHub right above Discord", async () => {
    setStore();
    render(<NavSidebar />);
    const star = screen.getByRole("button", { name: "Star on GitHub" });
    const discord = screen.getByRole("button", { name: "Discord" });
    expect(star.compareDocumentPosition(discord) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const { invokeMock } = await import("../../test-utils/tauriMocks");
    star.click();
    expect(invokeMock).toHaveBeenCalledWith("open_repo_url");
  });
});
