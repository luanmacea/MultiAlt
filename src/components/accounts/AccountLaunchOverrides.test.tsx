import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { AccountLaunchOverrides } from "./AccountLaunchOverrides";
import { makeAccount, setStore } from "../../test-utils/renderWithStore";
import type { Account } from "../../types";
import { resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

/** Monitor principal 1920×1080 (área de trabalho 1920×1040) e um maior ao lado. */
const MONITORS = [
  { index: 1, display: 1, width: 1920, height: 1040, primary: true },
  { index: 2, display: 2, width: 2560, height: 1392, primary: false },
];

function lastSaved(store: ReturnType<typeof setStore>): Account {
  const calls = (store.updateAccount as unknown as { mock: { calls: [Account][] } }).mock.calls;
  return calls[calls.length - 1][0];
}

async function pick(control: string, option: string | RegExp) {
  await userEvent.click(screen.getByRole("button", { name: control }));
  await userEvent.click(screen.getByRole("button", { name: option }));
}

function renderSection(account: Account) {
  const store = setStore({ accounts: [account], selectedAccounts: [account] });
  render(<AccountLaunchOverrides account={account} />);
  return store;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetTauriMocks();
  setInvokeHandler((cmd) => (cmd === "list_display_monitors" ? MONITORS : null));
});

afterEach(cleanup);

describe("AccountLaunchOverrides", () => {
  it("keeps the fields hidden until the exception is turned on", () => {
    renderSection(makeAccount({ UserID: 7 }));
    expect(screen.queryByLabelText("FPS")).not.toBeInTheDocument();
  });

  it("turning it on writes the switch into the account fields", async () => {
    const account = makeAccount({ UserID: 7, Fields: { RobloxVersion: "LIVE:abc" } });
    const store = renderSection(account);

    await userEvent.click(screen.getByRole("checkbox"));

    expect(store.updateAccount).toHaveBeenCalledTimes(1);
    const enviada = (store.updateAccount as unknown as { mock: { calls: [Account][] } }).mock
      .calls[0][0];
    expect(enviada.Fields.ClientOverridesEnabled).toBe("true");
    // Um campo que já estava lá não pode ser levado embora pela gravação.
    expect(enviada.Fields.RobloxVersion).toBe("LIVE:abc");
  });

  it("shows the stored exception when the account already has one", () => {
    renderSection(
      makeAccount({
        UserID: 7,
        Fields: {
          ClientOverridesEnabled: "true",
          ClientOverrideMaxFPS: "240",
          ClientOverrideVolume: "0.200",
        },
      })
    );
    expect(screen.getByLabelText("FPS")).toHaveValue("240");
    // O arquivo guarda fração; a tela mostra a escala do jogo.
    expect(screen.getByLabelText("Volume")).toHaveValue("2");
  });

  it("saves the FPS typed into the field", async () => {
    const account = makeAccount({ UserID: 7, Fields: { ClientOverridesEnabled: "true" } });
    const store = renderSection(account);

    await userEvent.type(screen.getByLabelText("FPS"), "240{Enter}");

    const calls = (store.updateAccount as unknown as { mock: { calls: [Account][] } }).mock.calls;
    expect(calls[calls.length - 1][0].Fields.ClientOverrideMaxFPS).toBe("240");
  });

  /**
   * O Volume gravava certo (15 vira 10: o clamp de `writeAccountLaunchOverrides`)
   * mas o campo continuava **mostrando** 15 depois de sair dele, sem aviso do
   * ajuste, até a conta ser reselecionada — validado no harness. O campo tem
   * que mostrar o que foi gravado.
   */
  it("depois de sair do campo, o Volume mostra o valor gravado, não o de fora da faixa", async () => {
    const account = makeAccount({ UserID: 7, Fields: { ClientOverridesEnabled: "true" } });
    const store = renderSection(account);
    const volume = screen.getByLabelText("Volume");

    await userEvent.type(volume, "15");
    await userEvent.tab();

    const calls = (store.updateAccount as unknown as { mock: { calls: [Account][] } }).mock.calls;
    expect(calls[calls.length - 1][0].Fields.ClientOverrideVolume).toBe("1.000");
    expect(volume).toHaveValue("10");
  });

  it("um número malformado aparece como foi entendido, não como foi digitado", async () => {
    // `1.2.3` passa pelo filtro de caracteres e é gravado como 1.2 (0.120).
    const account = makeAccount({ UserID: 7, Fields: { ClientOverridesEnabled: "true" } });
    const store = renderSection(account);
    const volume = screen.getByLabelText("Volume");

    await userEvent.type(volume, "1.2.3{Enter}");

    const calls = (store.updateAccount as unknown as { mock: { calls: [Account][] } }).mock.calls;
    expect(calls[calls.length - 1][0].Fields.ClientOverrideVolume).toBe("0.120");
    expect(volume).toHaveValue("1.2");
  });

  it("only asks for a window size when the account is set to windowed", async () => {
    const account = makeAccount({
      UserID: 7,
      Fields: { ClientOverridesEnabled: "true", ClientOverrideFullscreen: "true" },
    });
    renderSection(account);
    expect(screen.queryByRole("button", { name: "Window size" })).not.toBeInTheDocument();

    cleanup();
    renderSection(
      makeAccount({
        UserID: 7,
        Fields: { ClientOverridesEnabled: "true", ClientOverrideFullscreen: "false" },
      })
    );
    expect(screen.getByRole("button", { name: "Window size" })).toHaveTextContent("Global");
    // Os números soltos só aparecem em "Custom…".
    expect(screen.queryByLabelText("Window width")).not.toBeInTheDocument();
  });

  /** Pedido do dono (14/11/2026): ocupar a tela **com** a moldura da janela. */
  it("Maximized window is a Screen choice and needs no size", async () => {
    const store = renderSection(
      makeAccount({
        UserID: 7,
        Fields: {
          ClientOverridesEnabled: "true",
          ClientOverrideFullscreen: "false",
          ClientOverrideWindowWidth: "1280",
          ClientOverrideWindowHeight: "720",
        },
      })
    );
    await pick("Screen", "Maximized window");
    const fields = lastSaved(store).Fields;
    expect(fields.ClientOverrideFullscreen).toBe("maximized");
    // O tamanho de antes fica guardado para quando voltar a "Windowed".
    expect(fields.ClientOverrideWindowWidth).toBe("1280");
    expect(screen.queryByRole("button", { name: "Window size" })).not.toBeInTheDocument();
    expect(screen.getByText(/keeps the title bar/)).toBeInTheDocument();
  });

  it("picking Half of my screen saves the size computed from the main monitor", async () => {
    const store = renderSection(
      makeAccount({ UserID: 7, Fields: { ClientOverridesEnabled: "true", ClientOverrideFullscreen: "false" } })
    );
    // O tamanho do monitor principal aparece como dica.
    expect(await screen.findByText(/Main screen: 1920×1040/)).toBeInTheDocument();
    await pick("Window size", /Half of my screen/);
    const fields = lastSaved(store).Fields;
    expect(fields.ClientOverrideWindowWidth).toBe("944");
    expect(fields.ClientOverrideWindowHeight).toBe("1001");
    expect(screen.getByRole("button", { name: "Window size" })).toHaveTextContent("Half of my screen");
  });

  it("a fixed preset saves its width and height", async () => {
    const store = renderSection(
      makeAccount({ UserID: 7, Fields: { ClientOverridesEnabled: "true", ClientOverrideFullscreen: "false" } })
    );
    await pick("Window size", "1280 × 720");
    const fields = lastSaved(store).Fields;
    expect(fields.ClientOverrideWindowWidth).toBe("1280");
    expect(fields.ClientOverrideWindowHeight).toBe("720");
  });

  it("a stored size shows as the matching preset, or as Custom with its numbers", () => {
    renderSection(
      makeAccount({
        UserID: 7,
        Fields: {
          ClientOverridesEnabled: "true",
          ClientOverrideFullscreen: "false",
          ClientOverrideWindowWidth: "1280",
          ClientOverrideWindowHeight: "720",
        },
      })
    );
    expect(screen.getByRole("button", { name: "Window size" })).toHaveTextContent("1280 × 720");

    cleanup();
    renderSection(
      makeAccount({
        UserID: 7,
        Fields: {
          ClientOverridesEnabled: "true",
          ClientOverrideFullscreen: "false",
          ClientOverrideWindowWidth: "1000",
          ClientOverrideWindowHeight: "1000",
        },
      })
    );
    expect(screen.getByRole("button", { name: "Window size" })).toHaveTextContent("Custom");
    expect(screen.getByLabelText("Window width")).toHaveValue("1000");
    expect(screen.getByLabelText("Window height")).toHaveValue("1000");
  });

  it("Custom warns about a size out of range and saves it clamped", async () => {
    const store = renderSection(
      makeAccount({ UserID: 7, Fields: { ClientOverridesEnabled: "true", ClientOverrideFullscreen: "false" } })
    );
    await waitFor(() => expect(screen.getByText(/Main screen/)).toBeInTheDocument());
    await pick("Window size", "Custom…");
    const width = screen.getByLabelText("Window width");
    const height = screen.getByLabelText("Window height");
    await userEvent.clear(width);
    await userEvent.type(width, "5000");
    expect(screen.getByText(/Between 320×240 and 2560×1392/)).toBeInTheDocument();
    await userEvent.clear(height);
    await userEvent.type(height, "100");
    await userEvent.tab();
    const fields = lastSaved(store).Fields;
    expect(fields.ClientOverrideWindowWidth).toBe("2560");
    expect(fields.ClientOverrideWindowHeight).toBe("240");
    // Continua em Custom mesmo se o par bater com um preset depois.
    expect(screen.getByRole("button", { name: "Window size" })).toHaveTextContent("Custom");
  });

  it("Global clears the stored size", async () => {
    const store = renderSection(
      makeAccount({
        UserID: 7,
        Fields: {
          ClientOverridesEnabled: "true",
          ClientOverrideFullscreen: "false",
          ClientOverrideWindowWidth: "1000",
          ClientOverrideWindowHeight: "1000",
        },
      })
    );
    await pick("Window size", "Global");
    const fields = lastSaved(store).Fields;
    expect("ClientOverrideWindowWidth" in fields).toBe(false);
    expect("ClientOverrideWindowHeight" in fields).toBe(false);
  });
});
