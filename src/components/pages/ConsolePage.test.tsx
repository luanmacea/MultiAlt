import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { ConsolePage } from "./ConsolePage";
import { makeAccount, renderWithStore, setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks } from "../../test-utils/tauriMocks";
import { walkTour } from "../../test-utils/tourHelpers";
import type { LaunchLogEntry } from "../../store";

const ACCOUNT = makeAccount({ UserID: 1001, Username: "alpha" });

const LOGS: LaunchLogEntry[] = [
  { id: 1, userId: 1001, level: "success", step: "rejoin", message: "Joined the game through the Auto Rejoin cycle", key: "Joined the game through the Auto Rejoin cycle", params: {}, ts: Date.now() },
  { id: 2, userId: 1001, level: "warn", step: "watcher", message: "Client closed by the Watcher: no connection for 30s", key: "Client closed by the Watcher: no connection for {{seconds}}s", params: { seconds: 30 }, ts: Date.now() },
  { id: 3, userId: null, level: "info", step: "rejoin", message: "Auto Rejoin is now off", key: "Auto Rejoin is now off", params: {}, ts: Date.now() },
];

beforeEach(() => {
  resetTauriMocks();
});

afterEach(cleanup);

/**
 * O Console virou página da barra lateral (pedido do dono, 11/10/2026): o que
 * o app fez — launch, Auto Rejoin, Watcher, erros —, sem as listas da sessão,
 * que moram só na página Session.
 */
describe("ConsolePage", () => {
  it("renders nothing while another page is open", () => {
    setStore({});
    const { container } = render(<ConsolePage active={false} onLeave={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows every log line with where it came from", () => {
    renderWithStore(<ConsolePage active onLeave={vi.fn()} />, { accounts: [ACCOUNT], launchLogs: LOGS });

    expect(screen.getByRole("heading", { level: 1, name: "Console" })).toBeInTheDocument();
    expect(screen.getByText("Joined the game through the Auto Rejoin cycle")).toBeInTheDocument();
    expect(screen.getByText(/no connection for 30s/)).toBeInTheDocument();
    const origins = screen.getAllByTestId("log-step").map((el) => el.textContent);
    expect(origins).toEqual(["[rejoin]", "[watcher]", "[rejoin]"]);
    expect(screen.getByText("3 log lines")).toBeInTheDocument();
  });

  it("does not carry the Arrange in grid button (it lives on the Windows page)", () => {
    renderWithStore(<ConsolePage active onLeave={vi.fn()} />, { accounts: [ACCOUNT], launchLogs: LOGS, platformCapabilities: { os: "windows" } as never });
    expect(screen.queryByRole("button", { name: /Arrange in grid/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Arrange in grid/)).not.toBeInTheDocument();
  });

  it("a session line does not pretend to belong to an account", () => {
    renderWithStore(<ConsolePage active onLeave={vi.fn()} />, { accounts: [ACCOUNT], launchLogs: LOGS });
    // `userId: null` desenha "—": passar 0 imprimiria "0" no lugar do nome.
    const line = screen.getByText("Auto Rejoin is now off").closest("div") as HTMLElement;
    expect(line.textContent).toContain("—");
  });

  it("does not repeat the session lists (they live on the Session page)", () => {
    renderWithStore(<ConsolePage active onLeave={vi.fn()} />, {
      accounts: [ACCOUNT],
      launchLogs: LOGS,
      launchedByProgram: new Set([1001]),
    });
    expect(screen.queryByTestId("session-panel")).not.toBeInTheDocument();
    expect(screen.queryByText("In game")).not.toBeInTheDocument();
    expect(screen.queryByText("Joining")).not.toBeInTheDocument();
  });

  it("clears the log", async () => {
    const { store } = renderWithStore(<ConsolePage active onLeave={vi.fn()} />, { accounts: [ACCOUNT], launchLogs: LOGS });
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(store.clearLaunchLogs).toHaveBeenCalled();
  });

  it("explains the empty log", () => {
    renderWithStore(<ConsolePage active onLeave={vi.fn()} />, { accounts: [ACCOUNT], launchLogs: [] });
    expect(screen.getByText("No activity yet")).toBeInTheDocument();
    expect(screen.getByText("Launch a game or start Auto Rejoin to see the activity here")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear" })).toBeDisabled();
  });

  it("leaves the page on Escape", async () => {
    const onLeave = vi.fn();
    renderWithStore(<ConsolePage active onLeave={onLeave} />, { accounts: [ACCOUNT], launchLogs: [] });
    await userEvent.keyboard("{Escape}");
    expect(onLeave).toHaveBeenCalled();
  });
});

/** Tutorial da página: a grade de janelas e o log, sem mexer em nada. */
describe("ConsolePage — tutorial", () => {
  it("walks every step of the Console tutorial with its part on screen", async () => {
    renderWithStore(<ConsolePage active onLeave={vi.fn()} />, { accounts: [ACCOUNT], launchLogs: LOGS });
    await walkTour("console", { invoke: invokeMock });
  });
});

/** A página Console mostra as linhas em inglês, em qualquer idioma do app. */
describe("ConsolePage — English lines", () => {
  afterEach(async () => {
    const i18n = (await import("../../i18n")).default;
    await i18n.changeLanguage("en");
  });

  it("keeps the log lines in English with the app in Portuguese", async () => {
    const i18n = (await import("../../i18n")).default;
    await i18n.changeLanguage("pt");
    renderWithStore(<ConsolePage active onLeave={vi.fn()} />, { accounts: [ACCOUNT], launchLogs: LOGS });
    expect(screen.getByText("Client closed by the Watcher: no connection for 30s")).toBeInTheDocument();
  });
});
