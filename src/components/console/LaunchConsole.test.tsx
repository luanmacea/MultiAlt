import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { LaunchConsole } from "./LaunchConsole";
import { launchLogText } from "../../utils/launchLog";
import { makeAccount, renderWithStore, setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler, setInvokeMap } from "../../test-utils/tauriMocks";
import { resetCleared, type RingLine } from "./logView";
import { resetChosenBuckets } from "./levelFilter";
import i18n from "../../i18n";
import { tr } from "../../i18n/text";
import type { LaunchLogEntry } from "../../store";

const ACCOUNT = makeAccount({ UserID: 1001, Username: "alpha" });

/** Uma linha como o backend a manda: `message` em inglês + `key`/`params`. */
function line(id: number, key: string, params: Record<string, unknown>, message: string): LaunchLogEntry {
  return { id, userId: 1001, level: "info", step: "pid", message, key, params, ts: 1_700_000_000_000 };
}

const STARTED = line(1, "Client started (PID {{pid}})", { pid: 4242 }, "Client started (PID 4242)");
const WATCHER = line(
  2,
  "Client closed by the Watcher: no connection for {{seconds}}s",
  { seconds: 30 },
  "Client closed by the Watcher: no connection for 30s",
);

beforeEach(() => {
  resetTauriMocks();
  resetCleared();
  resetChosenBuckets();
});

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});

/**
 * O Console traduz na hora de desenhar, a partir de `key` + `params`: era
 * `log.message` cru, e o backend mandava português a quem usa o app em inglês
 * (pedido do dono, 31/10/2026).
 */
describe("LaunchConsole — idioma das linhas", () => {
  it.each([
    ["en", "Client started (PID 4242)"],
    ["pt", "Cliente iniciado (PID 4242)"],
    ["es", "Cliente iniciado (PID 4242)"],
    ["de", "Client gestartet (PID 4242)"],
  ])("desenha a frase com os valores em %s", async (language, expected) => {
    await i18n.changeLanguage(language);
    renderWithStore(<LaunchConsole />, { accounts: [ACCOUNT], launchLogs: [STARTED] });
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it("trocar o idioma traduz as linhas que já estão na tela", async () => {
    const { rerender } = renderWithStore(<LaunchConsole />, { accounts: [ACCOUNT], launchLogs: [STARTED, WATCHER] });
    expect(screen.getByText("Client closed by the Watcher: no connection for 30s")).toBeInTheDocument();
    await i18n.changeLanguage("pt");
    rerender(<LaunchConsole />);
    expect(screen.getByText("Cliente fechado pelo Watcher: sem conexão há 30s")).toBeInTheDocument();
  });

  it("linha sem key (texto de fora) mostra a mensagem como veio, em qualquer idioma", async () => {
    await i18n.changeLanguage("pt");
    const raw: LaunchLogEntry = { id: 9, userId: 1001, level: "warn", step: "version", message: "Roblox said: HTTP 429", ts: 1 };
    renderWithStore(<LaunchConsole />, { accounts: [ACCOUNT], launchLogs: [raw] });
    expect(screen.getByText("Roblox said: HTTP 429")).toBeInTheDocument();
  });
});

describe("launchLogText", () => {
  const t = tr;

  it("o texto de fora entra como parâmetro e não é traduzido", async () => {
    await i18n.changeLanguage("pt");
    const entry = line(
      3,
      "Authentication ticket failed: {{error}}",
      { error: "HTTP 401 Unauthorized" },
      "Authentication ticket failed: HTTP 401 Unauthorized",
    );
    expect(launchLogText(entry, t)).toBe("Falha ao obter o ticket de autenticação: HTTP 401 Unauthorized");
  });

  it("uma frase dentro de outra é traduzida antes de entrar", async () => {
    await i18n.changeLanguage("es");
    const entry = line(
      4,
      "Starting launch — place {{placeId}} ({{target}})",
      { placeId: 606849621, target: { key: "public server", params: {} } },
      "Starting launch — place 606849621 (public server)",
    );
    expect(launchLogText(entry, t)).toBe("Iniciando el lanzamiento — place 606849621 (servidor público)");
  });

  it("uma lista de frases vira 'a, b' no idioma de agora", async () => {
    await i18n.changeLanguage("pt");
    const entry = line(
      5,
      "PC kept awake while it runs: {{reasons}} (the screen may turn off)",
      { reasons: [{ key: "AFK mode", params: {} }, { key: "Auto Rejoin", params: {} }] },
      "PC kept awake while it runs: AFK mode, Auto Rejoin (the screen may turn off)",
    );
    expect(launchLogText(entry, t)).toBe("PC mantido acordado enquanto roda: Modo AFK, Auto Rejoin (a tela pode apagar)");
  });

  it("uma frase que ainda não tem tradução cai no inglês, nunca em branco", async () => {
    await i18n.changeLanguage("de");
    const entry = line(6, "A brand new sentence for {{name}}", { name: "alpha" }, "A brand new sentence for alpha");
    expect(launchLogText(entry, t)).toBe("A brand new sentence for alpha");
  });

  it("sem key devolve o message", () => {
    expect(launchLogText({ message: "plain" }, t)).toBe("plain");
  });
});

/**
 * Visor do log (lote RAM+, onda 6): as linhas vêm do anel do backend
 * (`get_launch_log`, 2000 linhas; a tela guarda 500), com busca e cópia
 * anonimizada. Sem o backend (teste antigo, harness), as linhas do store.
 */
describe("LaunchConsole — log viewer", () => {
  function ringLine(seq: number, message: string, userId: number | null = 1001): RingLine {
    return { seq, tsMs: 1_700_000_000_000 + seq, userId, level: "info", step: "launch", message, key: null, params: null };
  }

  it("shows the lines kept in the backend, beyond what the screen kept", async () => {
    setInvokeMap({ get_launch_log: [ringLine(1, "Old line from the backend"), ringLine(2, "Newer line")] });
    renderWithStore(<LaunchConsole />, { accounts: [ACCOUNT], launchLogs: [] });
    expect(await screen.findByText("Old line from the backend")).toBeInTheDocument();
    expect(screen.getByText("Newer line")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("get_launch_log", { since: null });
  });

  it("filters by the search box (step, account name or text)", async () => {
    setInvokeMap({ get_launch_log: [ringLine(1, "Client started (PID 4242)"), ringLine(2, "Joined the game", null)] });
    renderWithStore(<LaunchConsole />, { accounts: [ACCOUNT], launchLogs: [] });
    await screen.findByText("Joined the game");
    await userEvent.type(screen.getByRole("searchbox", { name: "Search the log" }), "pid 4242");
    expect(screen.getByText("Client started (PID 4242)")).toBeInTheDocument();
    expect(screen.queryByText("Joined the game")).toBeNull();
    expect(screen.getByText("1 of 2 lines")).toBeInTheDocument();
  });

  it("copies the visible lines without the account name or user ID", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    setInvokeMap({ get_launch_log: [ringLine(1, "alpha joined; user 1001 is alpha")] });
    renderWithStore(<LaunchConsole />, { accounts: [ACCOUNT], launchLogs: [] });
    await screen.findByText("alpha joined; user 1001 is alpha");
    await userEvent.click(screen.getByRole("button", { name: "Copy without names" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = String((writeText.mock.calls[0] as unknown[])[0]);
    expect(copied).toContain("[launch] Account 1: Account 1 joined; user Account 1 is Account 1");
    expect(copied).not.toMatch(/alpha|1001/);
  });

  it("Clear hides the backend lines too, and they stay hidden after the page comes back", async () => {
    setInvokeMap({ get_launch_log: [ringLine(1, "Line before clear")] });
    const first = renderWithStore(<LaunchConsole />, { accounts: [ACCOUNT], launchLogs: [] });
    await screen.findByText("Line before clear");
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByText("Line before clear")).toBeNull();
    first.unmount();
    renderWithStore(<LaunchConsole />, { accounts: [ACCOUNT], launchLogs: [] });
    await waitFor(() => expect(invokeMock.mock.calls.filter((c) => c[0] === "get_launch_log")).toHaveLength(2));
    expect(screen.queryByText("Line before clear")).toBeNull();
  });

  // Pedido do dono (08/12/2026): o Console fica guardado 24 h; o Clear apaga o guardado também.
  it("Clear also empties the saved Console on the PC", async () => {
    setInvokeMap({ get_launch_log: [ringLine(1, "Saved line")] });
    renderWithStore(<LaunchConsole />, { accounts: [ACCOUNT], launchLogs: [] });
    await screen.findByText("Saved line");
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(invokeMock.mock.calls.some((c) => c[0] === "clear_launch_log")).toBe(true));
  });

  // Auditoria 08/12/2026 (V3): o Clear que não apaga o guardado no PC avisa.
  it("warns when the saved Console could not be cleared", async () => {
    setInvokeHandler((cmd) => {
      if (cmd === "get_launch_log") return [ringLine(1, "Saved line")];
      if (cmd === "clear_launch_log") throw new Error("console_file_locked");
      return undefined;
    });
    const { store } = renderWithStore(<LaunchConsole />, { accounts: [ACCOUNT], launchLogs: [] });
    await screen.findByText("Saved line");
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith(expect.stringMatching(/could not be deleted/i), "error"));
  });

  // O store para em 500 linhas: cheio, o tamanho não muda mais e o visor parava de pedir as novas.
  it("keeps asking for new lines when the screen's 500-line buffer is full", async () => {
    const storeLine = (id: number): LaunchLogEntry => ({ id, userId: null, level: "info", step: "x", message: `s${id}`, ts: id });
    const full = Array.from({ length: 500 }, (_, i) => storeLine(i));
    setInvokeMap({ get_launch_log: [] });
    const { rerender } = renderWithStore(<LaunchConsole />, { accounts: [ACCOUNT], launchLogs: full });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
    setStore({ accounts: [ACCOUNT], launchLogs: [...full.slice(1), storeLine(500)] });
    rerender(<LaunchConsole />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(2));
  });
});

describe("LaunchConsole — level filters", () => {
  function ringLine(seq: number, level: string, message: string): RingLine {
    return { seq, tsMs: 1_700_000_000_000 + seq, userId: null, level, step: "memory", message, key: null, params: null };
  }

  it("hides debug lines until the Debug filter is on", async () => {
    setInvokeMap({ get_launch_log: [ringLine(1, "debug", "Memory trim scheduled"), ringLine(2, "error", "Something failed")] });
    renderWithStore(<LaunchConsole />, { accounts: [ACCOUNT], launchLogs: [] });
    expect(await screen.findByText("Something failed")).toBeInTheDocument();
    expect(screen.queryByText("Memory trim scheduled")).toBeNull();
    const debugChip = screen.getByRole("button", { name: /Debug/ });
    expect(debugChip).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(debugChip);
    expect(debugChip).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Memory trim scheduled")).toBeInTheDocument();
    expect(screen.getByText("Something failed")).toBeInTheDocument();
  });

  it("turning a level off hides it and the copy follows what is visible", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    setInvokeMap({ get_launch_log: [ringLine(1, "info", "Info line"), ringLine(2, "error", "Error line")] });
    renderWithStore(<LaunchConsole />, { accounts: [ACCOUNT], launchLogs: [] });
    await screen.findByText("Info line");
    await userEvent.click(screen.getByRole("button", { name: /^Info/ }));
    expect(screen.queryByText("Info line")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Copy without names" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = String((writeText.mock.calls[0] as unknown[])[0]);
    expect(copied).toContain("Error line");
    expect(copied).not.toContain("Info line");
  });
});

/**
 * Página Debug (lote de referência, item 11): as linhas ficam em
 * inglês, em qualquer idioma do app (o resto da tela segue o idioma). Os
 * outros lugares que mostram as linhas (banner, Session) continuam traduzidos.
 */
describe("LaunchConsole — englishOnly", () => {
  it("shows the English line even with the app in Portuguese", async () => {
    await i18n.changeLanguage("pt");
    renderWithStore(<LaunchConsole englishOnly />, { accounts: [ACCOUNT], launchLogs: [STARTED] });
    expect(screen.getByText("Client started (PID 4242)")).toBeInTheDocument();
    expect(screen.queryByText("Cliente iniciado (PID 4242)")).toBeNull();
  });

  it("without englishOnly the line is still translated", async () => {
    await i18n.changeLanguage("pt");
    renderWithStore(<LaunchConsole />, { accounts: [ACCOUNT], launchLogs: [STARTED] });
    expect(screen.getByText("Cliente iniciado (PID 4242)")).toBeInTheDocument();
  });

  it("an error line gets the plain explanation and what to do, also in the copy", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const failed: LaunchLogEntry = {
      id: 5,
      userId: 1001,
      level: "error",
      step: "auth",
      key: "Authentication ticket failed: {{error}}",
      params: { error: "HTTP 401 Unauthorized" },
      message: "Authentication ticket failed: HTTP 401 Unauthorized",
      ts: 1,
    };
    renderWithStore(<LaunchConsole englishOnly />, { accounts: [ACCOUNT], launchLogs: [failed] });
    expect(screen.getByText("The saved sign-in for this account has expired.")).toBeInTheDocument();
    expect(screen.getByText(/What to do: Sign in to the account again/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Copy without names" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = String((writeText.mock.calls[0] as unknown[])[0]);
    expect(copied).toContain("Authentication ticket failed: HTTP 401 Unauthorized");
    expect(copied).toContain("The saved sign-in for this account has expired.");
    expect(copied).toContain("What to do: Sign in to the account again");
  });
});
