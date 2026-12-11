import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { SessionSettingsTab } from "./SessionSettingsTab";
import { makePlatformCapabilities, renderWithStore } from "../../test-utils/renderWithStore";
import { resetTauriMocks } from "../../test-utils/tauriMocks";

beforeEach(resetTauriMocks);
afterEach(cleanup);

describe("SessionSettingsTab", () => {
  it("the show-minimized switch moved next to the view tabs (no copy here)", () => {
    renderWithStore(<SessionSettingsTab isWindows />, { platformCapabilities: makePlatformCapabilities(), settings: {} });
    expect(screen.queryByRole("switch", { name: /minimized/i })).toBeNull();
  });

  it("More in Settings opens Settings › Performance", async () => {
    const { store } = renderWithStore(<SessionSettingsTab isWindows />, { platformCapabilities: makePlatformCapabilities() });
    await userEvent.click(screen.getByRole("button", { name: "More in Settings" }));
    expect(store.openSettingsSection).toHaveBeenCalledWith("performance");
  });

  // Layout (dono, 06/12/2026: "inaceitável"). Os botões de FPS dividiam a
  // linha com o texto e a descrição virava uma palavra por linha; os cartões
  // esticavam até o fim da tela; só um cartão tinha marca no cabeçalho.
  it("FPS buttons sit below the description, never in the same row", () => {
    renderWithStore(<SessionSettingsTab isWindows />, { platformCapabilities: makePlatformCapabilities(), settings: {} });
    const card = screen.getByTestId("session-performance");
    const buttons = card.querySelector('[data-testid="quick-fps-buttons"]');
    expect(buttons).not.toBeNull();
    expect(buttons!.closest(".set-row-control")).toBeNull();
    expect(buttons!.closest(".set-row-below")).not.toBeNull();
  });

  it("More in Settings looks like a link, not a floating ghost button", () => {
    renderWithStore(<SessionSettingsTab isWindows />, { platformCapabilities: makePlatformCapabilities() });
    const link = screen.getByRole("button", { name: "More in Settings" });
    expect(link).toHaveClass("session-card-link");
    expect(link.querySelector("svg")).not.toBeNull();
  });

  it("every card uses the shared header with an icon", () => {
    renderWithStore(<SessionSettingsTab isWindows />, {
      platformCapabilities: makePlatformCapabilities({ supportsMemoryTrim: true }),
      settings: {},
    });
    const cards = [...screen.getByTestId("session-settings-grid").querySelectorAll(".session-card")];
    expect(cards.length).toBeGreaterThanOrEqual(4);
    for (const card of cards) {
      expect(card.querySelector(".session-card-head > .session-card-icon")).not.toBeNull();
    }
    // O antigo ponto de status do "Keep accounts in game" saiu: o ícone faz o papel.
    expect(screen.getByTestId("session-settings-grid").querySelector(".ui-dot")).toBeNull();
  });

  // Dono, 07/12/2026: "texto demais". Cada opção mostra só o nome; a explicação
  // fica num (i) com tooltip, e o leitor de tela a lê pelo nome do botão.
  it("explanations live behind an info icon, not as paragraphs", async () => {
    const { store } = renderWithStore(<SessionSettingsTab isWindows />, {
      platformCapabilities: makePlatformCapabilities({ supportsMemoryTrim: true }),
      settings: {},
    });
    const grid = screen.getByTestId("session-settings-grid");
    const long = [
      /Reopens an account in the same game/,
      /still over its limit a minute after/,
      /asks Windows to free its memory first/,
      /Plays a recorded sequence of clicks/,
      /Turns on Unlock FPS with this cap/,
      /High clients get it first/,
      /really slows the client down/,
      /runs the client slower and cooler/,
      /without the hard limit, efficiency mode or core choice/,
      /no GPU limit/,
    ];
    for (const text of long) {
      expect(within(grid).getByRole("button", { name: text })).toHaveClass("afk-info");
      expect(within(grid).queryByText(text)).toBeNull();
    }
    // O (i) nunca fica dentro do interruptor (controle dentro de controle).
    for (const sw of within(grid).getAllByRole("switch")) {
      expect(sw.querySelector("button")).toBeNull();
    }
    // Clicar no (i) não vira o interruptor ao lado.
    await userEvent.click(within(grid).getByRole("button", { name: /Reopens an account/ }));
    expect(store.updateSetting).not.toHaveBeenCalledWith("General", "AutoReconnect", expect.anything());
  });

  it("CPU control fields sit in a two-column grid, each with its own label", () => {
    renderWithStore(<SessionSettingsTab isWindows />, { platformCapabilities: makePlatformCapabilities(), settings: {} });
    const fieldGrid = screen.getByTestId("cpu-field-grid");
    const cells = [...fieldGrid.querySelectorAll(".session-field-cell")].map((c) => c.getAttribute("data-field"));
    expect(cells).toEqual(["priority", "cap", "eco", "cores", "background"]);
    expect(screen.getByLabelText("Priority")).toHaveAttribute("aria-label", "CPU priority for every client");
    const css = readFileSync("src/index.css", "utf8");
    const rule = /^\.session-field-grid\s*\{([^}]*)\}/m.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/display:\s*grid/);
    expect(rule).toMatch(/grid-template-columns:\s*repeat\(auto-fill, minmax\(min\(100%, 10\.5rem\), 1fr\)\)/);
  });

  it("cards are stacked by content, not stretched in one flex row", () => {
    renderWithStore(<SessionSettingsTab isWindows />, { platformCapabilities: makePlatformCapabilities(), settings: {} });
    const grid = screen.getByTestId("session-settings-grid");
    const stacks = [...grid.children].map((el) => el.getAttribute("data-stack"));
    expect(stacks).toEqual(["keep", "resources", "graphics", "cpu", "flags"]);
    const css = readFileSync("src/index.css", "utf8");
    const rule = /^\.session-settings-grid\s*\{([^}]*)\}/m.exec(css)?.[1] ?? "";
    // Colunas que se equilibram (09/12/2026): sem vão no fim de uma coluna.
    expect(rule).toMatch(/column-count:\s*1/);
    expect(css).toMatch(/@container session-settings \(min-width: 50rem\)\s*\{\s*\.session-settings-grid\s*\{\s*column-count:\s*2/);
    expect(css).toMatch(/@container session-settings \(min-width: 74rem\)\s*\{\s*\.session-settings-grid\s*\{\s*column-count:\s*3/);
    expect(/\.session-settings-stack\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(/display:\s*contents/);
    expect(/\.session-settings-grid \.session-card\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(/break-inside:\s*avoid/);
    // Menus das FastFlags: no máximo 3 colunas (2 em 1366), nunca 5 espremidas.
    const flagGrid = /\.session-flag-grid\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(flagGrid).toMatch(/minmax\(max\(26rem, calc\(\(100% - 2 \* var\(--space-4\)\) \/ 3\)\), 1fr\)/);
    // O cartão das FastFlags fecha a aba, em todas as colunas.
    expect(/data-stack="flags"\] > \.session-card\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(/column-span:\s*all/);
  });

  // Free build: the two background-window options are PRO. They stay on the
  // tab, locked with the badge (never hidden); volume, graphics and FastFlags
  // are free and carry no badge.
  it("mute background and free-memory windows are locked with the PRO badge", () => {
    renderWithStore(<SessionSettingsTab isWindows />, {
      platformCapabilities: makePlatformCapabilities({ supportsLiveAudio: false }),
      settings: {},
    });
    for (const id of ["session-mute-locked", "session-free-memory-locked"]) {
      const row = screen.getByTestId(id);
      expect(row.textContent).toMatch(/PRO/);
    }
    expect(screen.queryByRole("switch", { name: "Mute the Roblox windows you're not using" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "Free memory from the windows you're not using" })).toBeNull();
  });

  it("volume, graphics and FastFlags carry no PRO badge in the free build", () => {
    renderWithStore(<SessionSettingsTab isWindows />, {
      platformCapabilities: makePlatformCapabilities({ supportsLiveAudio: false }),
      settings: {},
    });
    for (const id of ["session-graphics"]) expect(screen.getByTestId(id).textContent).not.toMatch(/PRO/);
    const audio = screen.getByTestId("session-audio");
    expect(within(audio).getByRole("switch", { name: "Set the client volume" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Use allowed FastFlags" })).toBeInTheDocument();
    expect(screen.getByText("Edit the JSON by hand (advanced)")).toBeInTheDocument();
  });
});
