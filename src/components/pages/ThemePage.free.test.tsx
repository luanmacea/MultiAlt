import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// A build grátis: o degradê de fundo (`custom_gradient`) aparece travado no
// lugar dele (regra B: nada PRO some) e nunca lê nem grava o que ficou salvo.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { ThemePage } from "./ThemePage";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeMap } from "../../test-utils/tauriMocks";

beforeEach(() => {
  resetTauriMocks();
  vi.mocked(openUpgradeDialog).mockClear();
  setInvokeMap({ get_theme_presets: [] });
});
afterEach(cleanup);

describe("Theme page › Background gradient in the free build", () => {
  it("shows the gradient locked with the PRO badge and the upgrade path", async () => {
    setStore({ theme: null });
    render(<ThemePage active onLeave={vi.fn()} />);
    const section = screen.getByTestId("theme-gradient-section");
    expect(within(section).getByRole("heading", { name: "Background gradient" })).toBeInTheDocument();
    const locked = within(section).getByTestId("theme-gradient-locked");
    expect(locked).toHaveAttribute("data-pro-locked", "custom_gradient");
    expect(within(locked).getByText("PRO")).toBeInTheDocument();
    expect(within(locked).getByRole("switch", { name: "Custom gradient" })).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(within(locked).getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenCalledWith("custom_gradient");
  });

  it("never reads, writes or paints the saved gradient", async () => {
    setStore({ theme: null });
    render(<ThemePage active onLeave={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    const commands = invokeMock.mock.calls.map((c) => c[0]);
    expect(commands).not.toContain("get_custom_gradient");
    expect(commands).not.toContain("set_custom_gradient");
    // Imagem de fundo (onda 8 do lote RAM+): a grátis nunca lê, escolhe nem pinta.
    expect(commands).not.toContain("get_background_image");
    expect(commands).not.toContain("pick_background_image");
    expect(commands).not.toContain("clear_background_image");
    expect(document.documentElement.dataset.bgImage).toBeUndefined();
    expect(document.documentElement.dataset.customGradient).toBeUndefined();
    expect(screen.queryByTestId("theme-gradient-customize")).not.toBeInTheDocument();
  });
});

describe("Theme page > Background image in the free build", () => {
  it("shows the image option locked with the PRO badge and the upgrade path", async () => {
    setStore({ theme: null });
    render(<ThemePage active onLeave={vi.fn()} />);
    const section = screen.getByTestId("theme-background-section");
    expect(within(section).getByRole("heading", { name: "Background image" })).toBeInTheDocument();
    const locked = within(section).getByTestId("theme-background-locked");
    expect(locked).toHaveAttribute("data-pro-locked", "custom_gradient");
    expect(within(locked).getByText("PRO")).toBeInTheDocument();
    expect(within(locked).getByRole("switch", { name: "Background image" })).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(within(locked).getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenCalledWith("custom_gradient");
    expect(screen.queryByTestId("theme-background-choose")).not.toBeInTheDocument();
  });
});
