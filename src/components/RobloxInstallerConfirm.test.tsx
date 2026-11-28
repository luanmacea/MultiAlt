import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../test-utils/tauriMocks")).tauriEventMock());

import { RobloxInstallerConfirm } from "./RobloxInstallerConfirm";
import { emitTauriEvent, invokeMock, listenMock, resetTauriMocks, setInvokeMap } from "../test-utils/tauriMocks";

const HELD = { pid: 4242, name: "RobloxPlayerInstaller.exe", clients: 3 };

/**
 * Ideia 61, pedido do dono: o instalador do Roblox fecha todas as contas
 * abertas. O app o segura e pergunta antes (commands/installer_guard.rs).
 */
describe("RobloxInstallerConfirm", () => {
  beforeEach(() => resetTauriMocks());
  afterEach(cleanup);

  async function mount() {
    render(<RobloxInstallerConfirm />);
    await waitFor(() => expect(listenMock).toHaveBeenCalledWith("roblox-installer-held", expect.any(Function)));
  }

  it("asks how many accounts would close and sends Install now back", async () => {
    await mount();
    await act(async () => emitTauriEvent("roblox-installer-held", HELD));
    expect(screen.getByText("Roblox wants to install an update")).toBeInTheDocument();
    expect(screen.getByText(/Installing closes 3 open accounts/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Install now" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("answer_roblox_installer", { pid: 4242, install: true })
    );
    await waitFor(() => expect(screen.queryByText("Roblox wants to install an update")).toBeNull());
  });

  it("Not now stops the installer", async () => {
    await mount();
    await act(async () => emitTauriEvent("roblox-installer-held", HELD));
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("answer_roblox_installer", { pid: 4242, install: false })
    );
  });

  it("shows an installer already held when the screen mounts", async () => {
    setInvokeMap({ get_held_roblox_installers: [HELD] });
    await mount();
    expect(await screen.findByText("Roblox wants to install an update")).toBeInTheDocument();
  });

  it("closes when the installer goes away on its own", async () => {
    await mount();
    await act(async () => emitTauriEvent("roblox-installer-held", HELD));
    await act(async () => emitTauriEvent("roblox-installer-released", { pid: 4242 }));
    expect(screen.queryByText("Roblox wants to install an update")).toBeNull();
  });
});
