import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { WEBSERVER_SETUP_KEYS, WebServerPage, exampleRequest, generatePassword } from "./WebServerPage";
import { setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

let stored: Record<string, Record<string, string>> = {};
let running = false;
let clipboard: string[] = [];

function renderPage(settings: Record<string, Record<string, string>> = {}) {
  stored = settings;
  setStore({});
  render(<WebServerPage active onLeave={vi.fn()} />);
}

async function expectSaved(section: string, key: string, value: string) {
  await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("update_setting", { section, key, value }));
}

async function openStep(title: string) {
  const toggle = await screen.findByRole("button", { name: new RegExp(title) });
  if (toggle.getAttribute("aria-expanded") !== "true") await userEvent.click(toggle);
}

beforeEach(() => {
  resetTauriMocks();
  localStorage.clear();
  running = false;
  clipboard = [];
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn(async (text: string) => void clipboard.push(text)) },
    configurable: true,
  });
  setInvokeHandler((cmd) => {
    switch (cmd) {
      case "get_all_settings":
        return stored;
      case "get_web_server_status":
        return { running, port: running ? 7963 : 0 };
      case "start_web_server":
        running = true;
        return 7963;
      case "stop_web_server":
        running = false;
        return null;
      default:
        return undefined;
    }
  });
});

afterEach(cleanup);

describe("WebServerPage", () => {
  it("renders nothing while another page is open", () => {
    setStore({});
    const { container } = render(<WebServerPage active={false} onLeave={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("opens on the setup, with Start in the header and in the first step", async () => {
    renderPage();
    expect(await screen.findByTestId("webserver-setup")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Web Server" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Setup" })).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(invokeMock.mock.calls.some((c) => c[0] === "start_web_server")).toBe(true));
    await waitFor(() => expect(screen.getByTestId("setup-step-server")).toHaveAttribute("data-state", "done"));
  });

  // Revisão do dono (07/12/2026): o liga/desliga é o cartão padrão (o do Discord alerts).
  it("turns on from the same on/off card as Discord alerts, not a header button", async () => {
    renderPage();
    const card = await screen.findByTestId("webserver-status");
    expect(card).toHaveClass("afk-bar");
    expect(card).toHaveTextContent("Web Server is off");
    const header = screen.getByRole("heading", { level: 1, name: "Web Server" }).closest("header") as HTMLElement;
    expect(within(header).queryByRole("button", { name: "Start" })).toBeNull();
    await userEvent.click(within(card).getByRole("button", { name: "Turn on the Web Server" }));
    await waitFor(() => expect(invokeMock.mock.calls.some((c) => c[0] === "start_web_server")).toBe(true));
  });

  it("needs no Developer Mode: the options show without the lock", async () => {
    renderPage({ Developer: { DevMode: "false", EnableWebServer: "false" } });
    await userEvent.click(await screen.findByRole("button", { name: "Settings" }));
    // O aviso de trava do WebServerTab (h3); o cartão de liga/desliga (h2) diz o mesmo de propósito.
    expect(screen.queryByText("Web Server is off", { selector: "h3" })).not.toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Read login cookies" })).toBeInTheDocument();
  });

  it("turns on with the app through Developer.EnableWebServer", async () => {
    renderPage();
    await screen.findByTestId("webserver-setup");
    await userEvent.click(screen.getByRole("switch", { name: "Start with the app" }));
    await expectSaved("Developer", "EnableWebServer", "true");
  });

  /** A senha chegava a 6 letras e o passo fechava sob o dedo, levando o campo. */
  it("keeps the password field open while typing past 6 characters, and drops what is not a letter or number", async () => {
    // Servidor ligado: a senha é o passo da vez, aberto sozinho.
    running = true;
    renderPage();
    await waitFor(() => expect(screen.getByTestId("setup-step-password")).toHaveAttribute("data-current", "true"));
    const field = screen.getByLabelText("Password");
    await userEvent.type(field, "ab-c!d e1f2");
    expect(screen.getByLabelText("Password")).toBe(field);
    await expectSaved("WebServer", "Password", "abcd e1f2");
    expect(screen.getByTestId("setup-step-password")).toHaveAttribute("data-state", "done");
    expect(screen.getByRole("button", { name: "Continue" })).toBeInTheDocument();
  });

  it("warns while the password is shorter than 6", async () => {
    renderPage();
    await openStep("Set a password");
    await userEvent.type(screen.getByLabelText("Password"), "abc");
    expect(screen.getByText(/Too short/)).toBeInTheDocument();
  });

  /** Auditoria R2: a tela pode estar numa live; a senha sorteada fica mascarada e sai pelo botão de copiar. */
  it("generates a 16-character password, keeps it masked and copies it", async () => {
    renderPage();
    await openStep("Set a password");
    await userEvent.click(screen.getByRole("button", { name: "Generate" }));
    const field = screen.getByLabelText("Password") as HTMLInputElement;
    expect(field).toHaveAttribute("type", "password");
    expect(field.value).toMatch(/^[A-Za-z0-9]{16}$/);
    expect(generatePassword()).not.toBe(generatePassword());

    await userEvent.click(screen.getByRole("button", { name: "Copy password" }));
    expect(clipboard).toEqual([field.value]);
    await userEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(field).toHaveAttribute("type", "text");
  });

  /**
   * Auditoria R1: o passo diz que os scripts mandam a senha em todo pedido, mas com a opção desligada o servidor
   * deixa ver, abrir e editar contas sem senha (gate.rs, `check_password`).
   */
  it("asks for the password on every request once a password is set, and lets the person turn it off", async () => {
    renderPage();
    await openStep("Set a password");
    await userEvent.type(screen.getByLabelText("Password"), "abc123");
    await expectSaved("WebServer", "EveryRequestRequiresPassword", "true");
    const toggle = screen.getByRole("switch", { name: "Ask for the password on every request" });
    expect(toggle).toHaveAttribute("aria-checked", "true");

    await userEvent.click(toggle);
    await expectSaved("WebServer", "EveryRequestRequiresPassword", "false");
    // Mexer numa senha que já vale não religa o que a pessoa desligou.
    await userEvent.type(screen.getByLabelText("Password"), "d");
    await expectSaved("WebServer", "Password", "abc123d");
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  it("turns it on with a generated password too", async () => {
    renderPage();
    await openStep("Set a password");
    await userEvent.click(screen.getByRole("button", { name: "Generate" }));
    await expectSaved("WebServer", "EveryRequestRequiresPassword", "true");
  });

  it("saves each permission and warns about cookies and editing only once they are on", async () => {
    renderPage();
    await openStep("Choose what your scripts can do");
    expect(screen.queryByText(/\.ROBLOSECURITY/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("switch", { name: "See your accounts" }));
    await expectSaved("WebServer", "AllowGetAccounts", "true");
    await userEvent.click(screen.getByRole("switch", { name: "Launch accounts" }));
    await expectSaved("WebServer", "AllowLaunchAccount", "true");
    await userEvent.click(screen.getByRole("switch", { name: "Read login cookies" }));
    await expectSaved("WebServer", "AllowGetCookie", "true");
    expect(screen.getByText(/\.ROBLOSECURITY/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("switch", { name: "Edit accounts" }));
    await expectSaved("WebServer", "AllowAccountEditing", "true");
    expect(screen.getByText(/its avatar, and who it blocks/)).toBeInTheDocument();
  });

  it("copies the address and an example that never carries the real password", async () => {
    renderPage({ WebServer: { Password: "secret123", AllowGetAccounts: "true" } });
    await openStep("Connect your script");
    expect(screen.getByText("http://localhost:7963/v2/")).toBeInTheDocument();
    const example = screen.getByTestId("webserver-example");
    expect(example).toHaveTextContent("http://localhost:7963/v2/GetAccounts");
    expect(example).toHaveTextContent("YOUR_PASSWORD");
    expect(example).not.toHaveTextContent("secret123");

    await userEvent.click(screen.getByRole("button", { name: "Copy the address" }));
    expect(clipboard).toEqual(["http://localhost:7963/v2/"]);
    expect(localStorage.getItem(WEBSERVER_SETUP_KEYS.addressCopied)).toBe("1");

    await userEvent.click(screen.getByRole("button", { name: "Python" }));
    expect(screen.getByTestId("webserver-example")).toHaveTextContent("requests.get(");
  });

  /** Auditoria B1: o botão Documentation levava a docs/, que não vai para o repositório aberto (404). */
  it("lists every route on the page itself and links to no documentation", async () => {
    renderPage();
    await openStep("Connect your script");
    expect(screen.queryByRole("button", { name: "Documentation" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByText("All routes"));
    expect(screen.getByText("GET LaunchAccount?Account=&PlaceId=&JobId=&FollowUser=&JoinVIP=")).toBeInTheDocument();
    expect(screen.getByText("GET GetCookie?Account=")).toBeInTheDocument();
    expect(screen.getByText("POST UnblockEveryone?Account=")).toBeInTheDocument();
  });

  it("opens on Settings once everything is set up", async () => {
    localStorage.setItem(WEBSERVER_SETUP_KEYS.addressCopied, "1");
    renderPage({ WebServer: { Password: "abcdef", AllowLaunchAccount: "true" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Settings" })).toHaveAttribute("aria-pressed", "true"));
  });
});

describe("exampleRequest", () => {
  it("sends the password in the X-MultiAlt-Password header in every language", () => {
    for (const language of ["lua", "python", "curl"] as const) {
      expect(exampleRequest(language, "http://localhost:1/v2/Running")).toContain("X-MultiAlt-Password");
    }
  });
});
