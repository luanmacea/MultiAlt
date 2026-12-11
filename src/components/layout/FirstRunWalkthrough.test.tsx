import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { FirstRunWalkthrough } from "./FirstRunWalkthrough";
import { WALKTHROUGH_STEPS } from "./walkthroughSteps";
import { makeAccount, setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks } from "../../test-utils/tauriMocks";

/** Abre o tour em modo "manual" (o passo de idioma ja vem liberado). */
function openTour(overrides: Record<string, unknown> = {}) {
  const store = setStore({
    accounts: [makeAccount({ UserID: 1, Username: "ann" })],
    orderedUserIds: [1],
    firstRunWalkthroughOpen: true,
    firstRunWalkthroughMode: "manual",
    ...overrides,
  });
  render(<FirstRunWalkthrough />);
  return store;
}

const title = () => screen.getByRole("heading", { level: 2 }).textContent ?? "";

/** Avanca o tour ate o passo cujo titulo casa com `wanted`. */
async function gotoStep(wanted: RegExp) {
  for (let i = 0; i < 12; i++) {
    if (wanted.test(title())) return;
    await userEvent.keyboard("{ArrowRight}");
  }
  throw new Error(`walkthrough step not reached: ${wanted}`);
}

beforeEach(() => {
  resetTauriMocks();
});

afterEach(cleanup);

describe("FirstRunWalkthrough — item 22 (06/12/2026)", () => {
  it("walks_the_steps_in_order", async () => {
    openTour();
    const seen: string[] = [];
    for (let i = 0; i < WALKTHROUGH_STEPS.length; i++) {
      seen.push(title());
      await userEvent.keyboard("{ArrowRight}");
    }
    expect(WALKTHROUGH_STEPS.map((s) => s.id)).toEqual([
      "language",
      "add-account",
      "join-select",
      "join-play",
      "join-pick",
      "optimize",
      "arrange-windows",
      "anti-afk",
      "session-preview",
      "ready",
    ]);
    expect(seen).toEqual(WALKTHROUGH_STEPS.map((s) => s.title));
  });

  it("no_step_calls_a_launch_or_apply_command", async () => {
    const store = openTour({ selectedIds: new Set([1]) });
    for (let i = 0; i < WALKTHROUGH_STEPS.length; i++) {
      // Clica a ação de cada passo que tiver uma.
      for (const button of screen.queryAllByRole("button", { name: /^Open / })) await userEvent.click(button);
      await userEvent.keyboard("{ArrowRight}");
    }
    const forbidden = ["launch_roblox", "launch_multiple", "start_afk_mode", "arrange_windows_grid", "apply_one_click_setup", "easy_setup_apply"];
    const called = invokeMock.mock.calls.map(([cmd]) => String(cmd));
    expect(called.filter((cmd) => forbidden.includes(cmd) || /launch|apply|start_afk|arrange/.test(cmd))).toEqual([]);
    expect(store.startAfkMode).not.toHaveBeenCalled();
  });

  it("join_pick_opens_choose_game_and_closes_it_when_leaving", async () => {
    const store = openTour({ selectedIds: new Set([1]) });
    await gotoStep(/Choose the game, then the server/);
    await waitFor(() => expect(store.setChooseGameOpen).toHaveBeenCalledWith(true));
    await userEvent.keyboard("{ArrowRight}");
    expect(store.setChooseGameOpen).toHaveBeenLastCalledWith(false);
  });

  it("join_play_hides_its_action_without_a_selection", async () => {
    openTour({ accounts: [], orderedUserIds: [] });
    await gotoStep(/Play opens Choose Game/);
    expect(screen.queryByRole("button", { name: /Open Choose Game/ })).not.toBeInTheDocument();
  });

  it("every_step_renders_with_zero_accounts", async () => {
    openTour({ accounts: [], orderedUserIds: [] });
    for (const step of WALKTHROUGH_STEPS) {
      expect(title()).toBe(step.title);
      if (step.id !== "language") {
        // Nada na tela (teste isolado): cada passo explica onde olhar.
        expect(screen.getByTestId("walkthrough-hint"), step.id).toBeInTheDocument();
      }
      await userEvent.keyboard("{ArrowRight}");
    }
  });

  it("join_steps_show_the_demo_sentence_without_accounts", async () => {
    openTour({ accounts: [], orderedUserIds: [] });
    await gotoStep(/Pick the accounts to play/);
    expect(screen.getByTestId("walkthrough-hint")).toHaveTextContent("Once you add an account, select it here, then Play");
  });

  it("no_longer_says_the_side_panel_is_the_way_to_join", async () => {
    openTour();
    for (let i = 0; i < WALKTHROUGH_STEPS.length; i++) {
      expect(document.body.textContent ?? "").not.toMatch(/Place ID is a must|launch panel/i);
      await userEvent.keyboard("{ArrowRight}");
    }
  });
});

describe("FirstRunWalkthrough — status dot lesson", () => {
  it("teaches the same colors the status bar legend draws", async () => {
    openTour();
    await gotoStep(/Pick the accounts to play/);
    const text = screen.getByText(/Red means invalid session/).textContent ?? "";
    // Ambar e "launched", nao "aged" — o tour ensinava o contrario.
    expect(text).toMatch(/amber means launched/i);
    expect(text).toMatch(/orange means idle 20d\+/i);
    expect(text).toMatch(/sky.*green.*violet/i);
  });
});

describe("FirstRunWalkthrough — pages", () => {
  it("brings the account page back for the account steps", async () => {
    const store = openTour({ activePage: "settings" });
    await gotoStep(/Start with one account/);
    expect(store.setActivePage).toHaveBeenCalledWith("accounts");
  });

  it("opens AFK Mode and Window management from their steps", async () => {
    const store = openTour();
    await gotoStep(/Put the windows in a grid/);
    await userEvent.click(screen.getByRole("button", { name: /Open Window management/ }));
    expect(store.setActivePage).toHaveBeenCalledWith("windows");
    await gotoStep(/Stay in game/);
    await userEvent.click(screen.getByRole("button", { name: /Open AFK Mode/ }));
    expect(store.setActivePage).toHaveBeenCalledWith("afk");
  });
});

describe("FirstRunWalkthrough — final step", () => {
  it("talks about the status bar it is highlighting", async () => {
    openTour();
    await gotoStep(/All set/);
    expect(screen.getAllByText(/status bar/i).length).toBeGreaterThan(0);
  });

  it("goes back to the account list before finishing", async () => {
    const store = openTour({ activePage: "session" });
    await gotoStep(/All set/);
    expect(store.setActivePage).toHaveBeenLastCalledWith("accounts");
  });
});

describe("FirstRunWalkthrough — passo de idioma", () => {
  it("oferece os mesmos idiomas que o app suporta", async () => {
    openTour({ firstRunWalkthroughMode: "firstRun" });
    await userEvent.click(screen.getByText("English"));
    for (const name of ["Deutsch", "Português (Brasil)", "Español", "Français", "Русский", "Türkçe", "Bahasa Indonesia", "العربية", "简体中文", "日本語", "한국어"]) {
      expect(screen.getByText(name)).toBeInTheDocument();
    }
  });

  it("mostra o idioma salvo em vez do codigo cru quando ele e portugues", async () => {
    openTour({
      firstRunWalkthroughMode: "firstRun",
      settings: { General: { Language: "pt" } },
    });
    expect(screen.getByText("Português (Brasil)")).toBeInTheDocument();
    expect(screen.queryByText("pt")).not.toBeInTheDocument();
  });
});
