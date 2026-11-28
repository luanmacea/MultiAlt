import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// A build grátis: a aba Recordings vira um painel travado.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { AfkModeView } from "./AfkModeView";
import { parseAfkMode } from "./clicks/useClicksController";
import { defaultSettings, makeAccount, setStore, storeRef } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";

beforeEach(() => {
  resetTauriMocks();
  vi.mocked(openUpgradeDialog).mockClear();
  setInvokeHandler((cmd) => (cmd === "get_all_settings" ? {} : undefined));
  const settings = defaultSettings();
  // Um modo "recording" guardado pela build PRO não pode derrubar a grátis.
  settings.Afk = { ...(settings.Afk ?? {}), Mode: "recording" };
  setStore({ accounts: [makeAccount({ UserID: 1, Username: "ann" })], settings, afkKeys: ["Space"] });
});

afterEach(cleanup);

describe("AFK Mode in the free build", () => {
  it("locks the Recordings tab and never asks the backend for recordings", async () => {
    render(<AfkModeView variant="page" />);
    const tab = screen.getByRole("tab", { name: /Recordings/ });
    expect(within(tab).getByTestId("pro-badge")).toBeInTheDocument();
    await userEvent.click(tab);
    expect(screen.getByTestId("pro-locked-recordings")).toBeInTheDocument();
    expect(screen.queryByText(/TinyTask/i)).toBeNull();
    const asked = invokeMock.mock.calls.map((c) => c[0]);
    expect(asked).not.toContain("get_recordings");
    expect(asked).not.toContain("get_recording_playback");
  });

  // Regra do dono: o grátis nunca esconde opção PRO; ela aparece travada, com o selo.
  it("shows Play the recording locked with the PRO badge, and picking it opens the plans", async () => {
    render(<AfkModeView variant="page" />);
    expect(screen.getByRole("tab", { name: /AFK clicks/ })).toBeInTheDocument();
    // Direção B: as três opções à vista num grupo de rádio (antes, uma lista).
    const group = screen.getByRole("radiogroup", { name: "What to send" });
    expect(within(group).getByRole("radio", { name: /Key press/ })).toHaveAttribute("aria-checked", "true");

    const option = within(group).getByRole("radio", { name: /Play the recording/ });
    const badge = within(option).getByTestId("pro-badge");
    expect(badge).toHaveAttribute("data-pro-feature", "recordings");
    await userEvent.click(option);

    expect(openUpgradeDialog).toHaveBeenCalledWith("recordings");
    expect(within(group).getByRole("radio", { name: /Key press/ })).toHaveAttribute("aria-checked", "true");
    expect(option).toHaveAttribute("aria-checked", "false");
    expect(storeRef.current.updateSetting).not.toHaveBeenCalledWith("Afk", "Mode", "recording");
  });

  it("reads a stored recording mode as a key press", () => {
    expect(parseAfkMode("recording")).toBe("key");
    expect(parseAfkMode("click")).toBe("click");
  });
});
