import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../store", async () => (await import("../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../test-utils/tauriMocks")).tauriEventMock());

import { RobloxUpdateConfirm } from "./RobloxUpdateConfirm";
import { emitTauriEvent, invokeMock, listenMock, resetTauriMocks } from "../test-utils/tauriMocks";
import { makeAccount, setStore } from "../test-utils/renderWithStore";

/**
 * Item 17 (dono, 06/12): "atualizar o Roblox?" no clique em Play, e o aviso de
 * versão que pode não ser mais aceita. As respostas voltam para o launch que
 * espera (commands/launch_shared.rs). Esc, fundo ou fechar = No, sem "não
 * perguntar de novo".
 */
describe("RobloxUpdateConfirm", () => {
  beforeEach(() => {
    resetTauriMocks();
    setStore({ accounts: [makeAccount({ UserID: 42, Username: "PlayerOne", Alias: "" })] });
  });
  afterEach(cleanup);

  async function mount() {
    render(<RobloxUpdateConfirm />);
    await waitFor(() => expect(listenMock).toHaveBeenCalledTimes(2));
  }

  async function askUpdate() {
    await act(async () =>
      emitTauriEvent("roblox-update-confirm", { current: "version-new", installed: "version-old", clientsOpen: false })
    );
  }

  async function askUnsupported(certain: boolean) {
    await act(async () =>
      emitTauriEvent("roblox-build-unsupported", {
        userId: 42,
        version: "version-old",
        current: "version-new",
        certain,
        clientsOpen: true,
      })
    );
  }

  it("yes_sends_yes_and_dont_ask", async () => {
    await mount();
    await askUpdate();
    expect(await screen.findByText("A new Roblox version is out. Update now?")).toBeInTheDocument();
    expect(screen.getByText("No opens the Roblox version you already have, without updating.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "Don't ask again" }));
    await userEvent.click(screen.getByRole("button", { name: "Yes" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("answer_roblox_update_confirm", { yes: true, dontAsk: true })
    );
  });

  it("no_sends_no_and_keeps_dont_ask", async () => {
    await mount();
    await askUpdate();
    await userEvent.click(await screen.findByRole("checkbox", { name: "Don't ask again" }));
    await userEvent.click(screen.getByRole("button", { name: "No" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("answer_roblox_update_confirm", { yes: false, dontAsk: true })
    );
  });

  it("escape_sends_no_without_dont_ask", async () => {
    await mount();
    await askUpdate();
    await userEvent.click(await screen.findByRole("checkbox", { name: "Don't ask again" }));
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("answer_roblox_update_confirm", { yes: false, dontAsk: false })
    );
  });

  it("unsupported_dialog_shows_certain_and_uncertain_wording", async () => {
    await mount();
    await askUnsupported(true);
    expect(await screen.findByText("This Roblox version is no longer supported. Update?")).toBeInTheDocument();
    expect(screen.getByText("PlayerOne")).toBeInTheDocument();
    expect(screen.getByText("Updating never closes your open accounts.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Yes" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("answer_roblox_build_unsupported", { yes: true }));
    await askUnsupported(false);
    expect(await screen.findByText("This Roblox version may no longer be supported. Update?")).toBeInTheDocument();
  });

  it("unsupported_escape_sends_no", async () => {
    await mount();
    await askUnsupported(true);
    await screen.findByText("This Roblox version is no longer supported. Update?");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("answer_roblox_build_unsupported", { yes: false }));
  });
});
