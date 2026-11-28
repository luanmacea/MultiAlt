import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// A build grátis (14/11/2026): o diagnóstico vale, mas nada é aplicado
// sozinho — as recomendações grátis vêm como texto, com onde mudar cada uma, e
// as que só o PRO faz aparecem borradas (`easy_setup`).
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { EasySetupPage, resetEasySetupPageStateForTests } from "./EasySetupPage";
import { SessionPage } from "./SessionPage";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { makeAccount, renderWithStore } from "../../test-utils/renderWithStore";
import { resetPromptMocks } from "../../test-utils/promptMocks";
import { resetTauriMocks, setInvokeMap } from "../../test-utils/tauriMocks";
import type { Account } from "../../types";
import { EASY_SETUP_UNDO_KEY } from "../../utils/easySetupUndo";

const SAMPLE_PC = {
  cpuName: "Intel(R) Core(TM) i7-7700 CPU @ 3.60GHz",
  logicalThreads: 8,
  ramTotalMb: 16384,
  ramFreeMb: 12000,
  commitLimitMb: 32768,
  gpuName: "NVIDIA GeForce GTX 1660 SUPER",
  vramMb: 6144,
};

function renderFree() {
  const list: Account[] = Array.from({ length: 13 }, (_, i) => makeAccount({ UserID: 100 + i, Username: `alt${i + 1}` }));
  const settings: Record<string, Record<string, string>> = { General: { ClientWindowWidth: "1280" }, Optimization: {} };
  const updateSetting = vi.fn(async (section: string, key: string, value: string) => {
    settings[section] = { ...(settings[section] ?? {}), [key]: value };
  });
  const result = renderWithStore(<EasySetupPage active onLeave={vi.fn()} analyzeMs={0} />, {
    accounts: list,
    settings,
    updateSetting,
  });
  return { ...result, settings, updateSetting };
}

async function analyze() {
  await screen.findByText("Intel Core i7-7700");
  await userEvent.click(screen.getByTestId("easy-setup-analyze"));
  return screen.findByTestId("easy-setup-result");
}

beforeEach(() => {
  resetTauriMocks();
  resetEasySetupPageStateForTests();
  resetPromptMocks();
  localStorage.clear();
  vi.mocked(openUpgradeDialog).mockClear();
  setInvokeMap({ get_pc_specs: SAMPLE_PC, get_nexus_accounts: [] });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("Easy setup in the free build", () => {
  it("diagnoses the PC and gives the same honest answer", async () => {
    renderFree();
    const result = await analyze();
    // 16 GB com 12000 MB livres: os outros programas usam 4384 MB. Sem o teto de
    // memória (PRO), ~1,1 GB por janela: (16384 − 4384) ÷ (1094 × 1,1) = 9.
    expect(within(result).getByRole("heading", { name: "For 13 accounts, this PC holds about 9 comfortably" })).toBeInTheDocument();
    // Por conta e para o grupo, dizendo quantas.
    const usage = within(result).getByTestId("easy-setup-usage");
    expect(within(usage).getByText("All 13 accounts")).toBeInTheDocument();
    expect(within(usage).getByText(/Measured in one game/)).toBeInTheDocument();
  });

  it("has no PRO apply: the PRO list is blurred, the one-click button is locked and opens the upgrade", async () => {
    const { updateSetting, store } = renderFree();
    const result = await analyze();
    expect(screen.queryByTestId("easy-setup-pro-apply")).toBeNull();
    const locked = within(result).getByTestId("easy-setup-pro-locked");
    // Dá para ver que existe, não para copiar à mão (regra C): o nome aparece,
    // o valor vem mascarado e borrado.
    expect(within(locked).getByText("Memory limit per window")).toBeInTheDocument();
    expect(within(locked).getByText("Performance FastFlags")).toBeInTheDocument();
    const values = within(locked).getAllByTestId("easy-setup-blurred-value");
    expect(values.length).toBeGreaterThan(1);
    for (const value of values) expect(value.textContent).not.toMatch(/[1-9]/);
    // O FPS e os gráficos são grátis: não ficam na lista do PRO.
    expect(within(locked).queryByText("Frame rate cap")).toBeNull();
    expect(within(locked).getAllByTestId("pro-badge").length).toBeGreaterThan(0);
    await userEvent.click(within(locked).getByRole("button", { name: /Apply optimizations/ }));
    expect(openUpgradeDialog).toHaveBeenCalledWith("easy_setup");
    expect(updateSetting).not.toHaveBeenCalled();
    expect(store.updateAccount).not.toHaveBeenCalled();
  });

  it("applies nothing by itself: the free settings come as text, with where to change each one", async () => {
    const { updateSetting, store } = renderFree();
    const result = await analyze();
    expect(within(result).queryByTestId("easy-setup-free-apply")).toBeNull();
    expect(within(result).queryByRole("button", { name: "Apply these settings" })).toBeNull();
    expect(within(result).queryByRole("button", { name: "Undo" })).toBeNull();
    const manual = within(result).getByTestId("easy-setup-free-manual");
    expect(within(manual).getByText("Window size")).toBeInTheDocument();
    expect(within(manual).getByText("Window management › Window size")).toBeInTheDocument();
    expect(within(manual).getByText("Frame rate cap")).toBeInTheDocument();
    expect(within(manual).getByText("30 FPS")).toBeInTheDocument();
    expect(within(manual).getByText("Settings › Optimization › Unlock FPS and Max FPS")).toBeInTheDocument();
    expect(within(manual).getByText("Graphics quality")).toBeInTheDocument();
    expect(updateSetting).not.toHaveBeenCalled();
    expect(store.updateAccount).not.toHaveBeenCalled();
  });

  it("keeps what an older free version applied stored, without an Undo here", async () => {
    const saved = JSON.stringify({
      appliedAt: Date.now(),
      settings: [{ section: "General", key: "ClientWindowWidth", previous: "1280", applied: "800" }],
      fields: [],
    });
    localStorage.setItem(EASY_SETUP_UNDO_KEY, saved);
    renderFree();
    await analyze();
    expect(screen.queryByTestId("easy-setup-undo-top")).toBeNull();
    expect(screen.queryByTestId("easy-setup-undo-inline")).toBeNull();
    expect(localStorage.getItem(EASY_SETUP_UNDO_KEY)).toBe(saved);
  });

  it("the Session page header links to Easy setup", async () => {
    const { store } = renderWithStore(<SessionPage active onLeave={vi.fn()} />, {
      accounts: [],
      launchQueue: null,
      launchedByProgram: new Set(),
    });
    await userEvent.click(screen.getByTestId("session-easy-setup-link"));
    expect(store.setActivePage).toHaveBeenCalledWith("easySetup");
  });
});

describe("Easy setup in the free build: Find my maximum and Extreme efficiency are PRO", () => {
  it("Find my maximum is shown with the PRO badge and opens the upgrade, the number stays", async () => {
    renderFree();
    await screen.findByText("Intel Core i7-7700");
    const findMax = screen.getByTestId("easy-setup-find-max");
    expect(within(findMax).getByTestId("pro-badge")).toBeInTheDocument();
    await userEvent.click(findMax);
    expect(openUpgradeDialog).toHaveBeenCalledWith("easy_setup_max");
    expect(findMax).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByLabelText("How many accounts at the same time?")).toHaveValue("13");
  });

  it("Extreme efficiency is shown with the PRO badge, opens the upgrade and is never picked", async () => {
    renderFree();
    await screen.findByText("Intel Core i7-7700");
    const extreme = screen.getByRole("radio", { name: /Extreme efficiency/ });
    expect(within(extreme).getByTestId("pro-badge")).toBeInTheDocument();
    await userEvent.click(extreme);
    expect(openUpgradeDialog).toHaveBeenCalledWith("easy_setup_max");
    expect(extreme).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("radio", { name: /Balanced/ })).toHaveAttribute("aria-checked", "true");
    // As setas pulam a opção travada.
    screen.getByRole("radio", { name: /Balanced/ }).focus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(screen.getByRole("radio", { name: /Most accounts/ })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByText("Main account (optional)")).toBeNull();
  });

  it("the performance FastFlags option is locked too", async () => {
    renderFree();
    await screen.findByText("Intel Core i7-7700");
    expect(screen.queryByRole("checkbox", { name: /Also apply performance FastFlags/ })).toBeNull();
    const locked = screen.getByTestId("easy-setup-fastflags-locked");
    expect(within(locked).getByTestId("pro-badge")).toBeInTheDocument();
    await userEvent.click(locked);
    expect(openUpgradeDialog).toHaveBeenCalledWith("easy_setup_max");
  });

  it("the analysis checklist is shorter, and the result has no PRO-only parts", async () => {
    const list: Account[] = Array.from({ length: 13 }, (_, i) => makeAccount({ UserID: 100 + i, Username: `alt${i + 1}` }));
    renderWithStore(<EasySetupPage active onLeave={vi.fn()} analyzeMs={300} />, { accounts: list, settings: { General: {}, Optimization: {} } });
    await screen.findByText("Intel Core i7-7700");
    await userEvent.click(screen.getByTestId("easy-setup-analyze"));
    const items = within(screen.getByTestId("easy-setup-thinking"))
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(items).toEqual([
      "Checking free memory",
      "Checking video memory",
      "Checking the processor",
      "Reading the page file",
      "Picking window size and frame rate",
      "Building your plan",
    ]);
    const result = await screen.findByTestId("easy-setup-result");
    expect(within(result).queryByTestId("easy-setup-max-verdict")).toBeNull();
    expect(within(result).queryByTestId("easy-setup-extreme-warning")).toBeNull();
  });

  it("Most accounts at a high count warns about the low frame rate here too", async () => {
    // 5 FPS só quando abre mais contas: a CPU é o limite (16/11/2026).
    setInvokeMap({ get_pc_specs: { ...SAMPLE_PC, logicalThreads: 4, ramTotalMb: 65536, ramFreeMb: 60000, commitLimitMb: 131072, vramMb: 12288 }, get_nexus_accounts: [] });
    renderFree();
    await screen.findByText("Intel Core i7-7700");
    await userEvent.click(screen.getByRole("radio", { name: /Most accounts/ }));
    const input = screen.getByLabelText("How many accounts at the same time?");
    await userEvent.clear(input);
    await userEvent.type(input, "25");
    await userEvent.click(screen.getByTestId("easy-setup-analyze"));
    const result = await screen.findByTestId("easy-setup-result");
    expect(within(result).getByTestId("easy-setup-low-fps")).toHaveTextContent("At 5 FPS");
  });
});

describe("Easy setup page (free) — ignoring the reserve limit", () => {
  it("is shown locked with the PRO badge and opens the upgrade", async () => {
    renderFree();
    await screen.findByText("Intel Core i7-7700");
    const locked = screen.getByTestId("easy-setup-ignore-reserve-locked");
    expect(locked).toHaveTextContent("Ignore the reserve limit");
    expect(within(locked).getByText("PRO")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /Ignore the reserve limit/ })).toBeNull();
    await userEvent.click(locked);
    expect(openUpgradeDialog).toHaveBeenCalledWith("easy_setup_max");
  });
});
