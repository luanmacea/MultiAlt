/**
 * Auditoria A-02 (19/11/2026): senha do Nexus. A aba Settings da página Nexus
 * grava `AccountControl.NexusPassword` e, com "Let other devices connect"
 * ligado e a senha vazia, avisa que qualquer aparelho da rede pode se conectar.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { NexusPage } from "./NexusPage";
import { setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler, type InvokeArgs } from "../../test-utils/tauriMocks";

const OPEN_WARNING = /Any device on your network can connect to Nexus and control your accounts/;

function updates(): InvokeArgs[] {
  return invokeMock.mock.calls.filter((c) => c[0] === "update_setting").map((c) => c[1] as InvokeArgs);
}

async function openSettings(accountControl: Record<string, string>) {
  setStore({ settings: { AccountControl: accountControl } });
  render(<NexusPage active onLeave={vi.fn()} />);
  await userEvent.click(screen.getByRole("button", { name: "Settings" }));
}

beforeEach(() => {
  resetTauriMocks();
  setInvokeHandler((cmd) => {
    switch (cmd) {
      case "get_nexus_status":
        return { running: false, port: null, connected_count: 0 };
      case "get_nexus_accounts":
      case "get_nexus_elements":
      case "get_nexus_log":
        return [];
      default:
        return undefined;
    }
  });
});

afterEach(() => cleanup());

describe("Nexus page: connection password", () => {
  it("shows the saved password and saves a new one in [AccountControl] NexusPassword", async () => {
    await openSettings({ NexusPassword: "old-pass" });
    const field = screen.getByLabelText("Connection password");
    expect(field).toHaveValue("old-pass");
    // Portão de 35712ce1: a senha não aparece na tela (modo transmitir/gravar).
    expect(field).toHaveAttribute("type", "password");
    fireEvent.change(field, { target: { value: "n3w pass" } });
    await waitFor(() =>
      expect(updates()).toContainEqual({ section: "AccountControl", key: "NexusPassword", value: "n3w pass" }),
    );
  });

  it("warns when other devices may connect and there is no password", async () => {
    await openSettings({ AllowExternalConnections: "true" });
    expect(screen.getByText(OPEN_WARNING)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Connection password"), { target: { value: "s3cret" } });
    await waitFor(() => expect(screen.queryByText(OPEN_WARNING)).toBeNull());
  });

  it("does not warn when only this PC can connect", async () => {
    await openSettings({ AllowExternalConnections: "false" });
    expect(screen.queryByText(OPEN_WARNING)).toBeNull();
  });

  it("does not warn with a password set", async () => {
    await openSettings({ AllowExternalConnections: "true", NexusPassword: "s3cret" });
    expect(screen.queryByText(OPEN_WARNING)).toBeNull();
  });
});

/** Teste no exe (02/12/2026): as senhas de Settings apareciam em texto claro; agora bolinhas, com o olho para mostrar. */
describe("Nexus page: the connection password is masked with a show button", () => {
  it("shows dots until the eye is pressed", async () => {
    await openSettings({ NexusPassword: "old-pass" });
    const field = screen.getByLabelText("Connection password");
    expect(field).toHaveAttribute("type", "password");
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(field).toHaveAttribute("type", "text");
    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(field).toHaveAttribute("type", "password");
  });
});
