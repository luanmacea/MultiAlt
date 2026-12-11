import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// A build grátis (13/11/2026): configurar presets é grátis; rodar (Launch,
// Close them, horário de abrir/fechar) é PRO (`launch_presets`).
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { PresetsDialog } from "./PresetsDialog";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { makeAccount, renderWithStore } from "../../test-utils/renderWithStore";
import { resetPromptMocks } from "../../test-utils/promptMocks";
import { invokeMock, resetTauriMocks, setInvokeMap } from "../../test-utils/tauriMocks";
import type { LaunchPreset, LaunchPresetView, PresetSchedule } from "../../types";

const ACCOUNTS = [
  makeAccount({ UserID: 1, Username: "alpha_main" }),
  makeAccount({ UserID: 2, Username: "bravo_alt" }),
];

// Quem agendou numa build PRO e abriu a grátis: o horário fica no arquivo.
const SAVED_SCHEDULE: PresetSchedule = {
  openEnabled: true,
  openAt: "08:00",
  days: [0, 1, 2, 3, 4],
  closeEnabled: true,
  closeAt: "18:00",
};

function view(overrides: Partial<LaunchPresetView> = {}): LaunchPresetView {
  return {
    id: "preset-1",
    name: "Morning farm",
    userIds: [1, 2],
    placeId: 920587237,
    jobId: "",
    gameName: "Adopt Me!",
    vipName: null,
    arrangeGrid: false,
    schedule: SAVED_SCHEDULE,
    // O backend da grátis não manda próxima abertura nem janela aberta.
    nextOpenAt: null,
    nextCloseAt: null,
    openClients: 0,
    openUserIds: [],
    ...overrides,
  };
}

function savedPreset(): LaunchPreset {
  return invokeMock.mock.calls.find((c) => c[0] === "save_launch_preset")?.[1]?.preset as LaunchPreset;
}

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  window.localStorage.clear();
  vi.mocked(openUpgradeDialog).mockClear();
});
afterEach(cleanup);

describe("Launch presets in the free build", () => {
  it("lists the presets; Launch carries the PRO badge and opens the upgrade instead of launching", async () => {
    setInvokeMap({ get_launch_presets: [view()] });
    const { store } = renderWithStore(<PresetsDialog />, { accounts: ACCOUNTS, presetsDialog: { draft: null } });

    const row = await screen.findByTestId("preset-row");
    expect(within(row).getByText("Morning farm")).toBeInTheDocument();
    const launch = within(row).getByTestId("preset-launch-locked");
    expect(within(launch).getByTestId("pro-badge")).toBeInTheDocument();
    expect(within(row).queryByTestId("preset-launch-button")).toBeNull();

    await userEvent.click(launch);
    expect(openUpgradeDialog).toHaveBeenCalledWith("launch_presets");
    expect(store.launchPreset).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalledWith("close_preset_clients", expect.anything());
    // Nada de "Opens …" nem do aviso de horário que só a PRO cumpre.
    expect(within(row).queryByText(/Opens|Closes/)).toBeNull();
    expect(screen.queryByText("Schedules run only while MultiAlt is open.")).toBeNull();
  });

  it("never offers Close them, even if a row said windows were open", async () => {
    setInvokeMap({ get_launch_presets: [view({ openClients: 2, openUserIds: [1, 2] })] });
    renderWithStore(<PresetsDialog />, { accounts: ACCOUNTS, presetsDialog: { draft: null } });
    await screen.findByTestId("preset-row");
    expect(screen.queryByRole("button", { name: /Close them/ })).toBeNull();
  });

  it("creates, edits and deletes presets as before", async () => {
    setInvokeMap({ get_launch_presets: [view()], save_launch_preset: view(), delete_launch_preset: true });
    const { store } = renderWithStore(<PresetsDialog />, { accounts: ACCOUNTS, presetsDialog: { draft: null } });
    const row = await screen.findByTestId("preset-row");
    await userEvent.click(within(row).getByRole("button", { name: "Edit Morning farm" }));
    const name = screen.getByLabelText("Name");
    await userEvent.clear(name);
    await userEvent.type(name, "Evening farm");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(savedPreset()).toBeTruthy());
    expect(savedPreset().name).toBe("Evening farm");
    expect(store.addToast).toHaveBeenCalledWith("Preset saved", "success");
  });

  it("shows the schedule locked and keeps the saved schedule when saving", async () => {
    setInvokeMap({ get_launch_presets: [view()], save_launch_preset: view() });
    renderWithStore(<PresetsDialog />, { accounts: ACCOUNTS, presetsDialog: { draft: null } });
    const row = await screen.findByTestId("preset-row");
    await userEvent.click(within(row).getByRole("button", { name: "Edit Morning farm" }));

    const locked = screen.getByTestId("preset-schedule-locked");
    expect(within(locked).getByTestId("pro-badge")).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: /Open at a set time/ })).toBeNull();
    expect(screen.queryByRole("switch", { name: /Close at a set time/ })).toBeNull();
    // O preset ao ligar o Windows também aparece travado (nunca escondido).
    expect(within(locked).getByText(/when Windows starts/)).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: /Open when Windows starts/ })).toBeNull();
    await userEvent.click(within(locked).getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenCalledWith("launch_presets");

    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(savedPreset()).toBeTruthy());
    // O horário salvo pela PRO volta igual: a grátis nunca o apaga.
    expect(savedPreset().schedule).toEqual(SAVED_SCHEDULE);
  });

  it("a new preset from the free build is saved without a schedule", async () => {
    setInvokeMap({ get_launch_presets: [], save_launch_preset: view() });
    renderWithStore(<PresetsDialog />, {
      accounts: ACCOUNTS,
      selectedIds: new Set([1]),
      presetsDialog: { draft: null },
    });
    await userEvent.click(await screen.findByRole("button", { name: "New preset" }));
    await userEvent.type(screen.getByLabelText("Name"), "Night");
    await userEvent.type(screen.getByLabelText("Place ID"), "920587237");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(savedPreset()).toBeTruthy());
    expect(savedPreset().schedule).toBeNull();
  });
});
