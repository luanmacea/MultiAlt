/**
 * B08 contract: Settings › Web Server and Settings › Developer as the user and
 * the backend see them (docs/gpl-rewrite/specs/B08-nexus-webapi.md, "Abas de
 * Settings"). The tabs get the real `useSettings()` object, so every save goes
 * through the same `update_setting` path the app uses. Must keep passing after
 * the rewrite.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ReactNode } from "react";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());

import { WebServerTab } from "../WebServerTab";
import { DeveloperTab } from "../DeveloperTab";
import { useSettings, type UseSettingsReturn } from "../../../hooks/useSettings";
import { setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler, type InvokeArgs } from "../../../test-utils/tauriMocks";
import { ENABLE_WEBSERVER } from "../../../featureFlags";
import i18n from "../../../i18n";

function Harness({ children }: { children: (s: UseSettingsReturn) => ReactNode }) {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return <>{children(s)}</>;
}

let stored: Record<string, Record<string, string>> = {};
let server = { running: false, port: 0 };
let overrides: Record<string, (args: InvokeArgs) => unknown> = {};

function calls(cmd: string): InvokeArgs[] {
  return invokeMock.mock.calls.filter((c) => c[0] === cmd).map((c) => c[1] as InvokeArgs);
}

async function expectSaved(section: string, key: string, value: string) {
  await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("update_setting", { section, key, value }));
}

beforeEach(async () => {
  resetTauriMocks();
  await i18n.changeLanguage("en");
  stored = {};
  server = { running: false, port: 0 };
  overrides = {};
  setStore({});
  setInvokeHandler((cmd, args) => {
    if (overrides[cmd]) return overrides[cmd](args);
    switch (cmd) {
      case "get_all_settings":
        return stored;
      case "get_web_server_status":
        return server;
      default:
        return undefined;
    }
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Settings › Web Server", () => {
  function renderWebServer(initial: Record<string, Record<string, string>>) {
    stored = initial;
    render(<Harness>{(s) => <WebServerTab s={s} />}</Harness>);
  }

  it("explains itself and stays locked until Developer Mode or Enable Web Server is on", async () => {
    renderWebServer({ Developer: { DevMode: "false", EnableWebServer: "false" } });
    expect(await screen.findByText("Web Server is off")).toBeInTheDocument();
    expect(
      screen.getByText(
        "It serves a local HTTP API so external tools and scripts can list your accounts, read their cookies and launch them."
      )
    ).toBeInTheDocument();
    expect(screen.getByText("These settings unlock once the Web Server is turned on in the Developer tab.")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start" })).not.toBeInTheDocument();
  });

  it.each([
    [{ Developer: { DevMode: "true" } }],
    [{ Developer: { EnableWebServer: "true" } }],
  ])("unlocks with %j", async (initial) => {
    renderWebServer(initial);
    expect(await screen.findByRole("switch", { name: "Allow GetCookie" })).toBeInTheDocument();
    expect(screen.queryByText("Web Server is off")).not.toBeInTheDocument();
  });

  it("shows whether the server runs and starts or stops it", async () => {
    overrides.start_web_server = () => {
      server = { running: true, port: 7963 };
      return 7963;
    };
    overrides.stop_web_server = () => {
      server = { running: false, port: 0 };
      return undefined;
    };
    renderWebServer({ Developer: { DevMode: "true" } });
    expect(await screen.findByText("Not running")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByText("Listening on port 7963")).toBeInTheDocument();
    expect(calls("start_web_server")).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(await screen.findByText("Not running")).toBeInTheDocument();
    expect(calls("stop_web_server")).toHaveLength(1);
  });

  it("keeps the screen usable when starting fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    overrides.start_web_server = () => {
      throw "Failed to bind to 127.0.0.1:7963";
    };
    renderWebServer({ Developer: { DevMode: "true" } });
    await userEvent.click(await screen.findByRole("button", { name: "Start" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start" })).toBeEnabled());
    expect(screen.getByText("Not running")).toBeInTheDocument();
    error.mockRestore();
  });

  // Decision D9 (15/11/2026): a failed start used to go only to the console.
  it("tells the user why the server did not start", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = setStore({});
    overrides.start_web_server = () => {
      throw "Failed to bind to 127.0.0.1:7963: in use";
    };
    renderWebServer({ Developer: { DevMode: "true" } });
    await userEvent.click(await screen.findByRole("button", { name: "Start" }));
    await waitFor(() =>
      expect(store.addToast).toHaveBeenCalledWith(
        expect.stringContaining("Failed to bind to 127.0.0.1:7963: in use"),
        "error"
      )
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to bind to 127.0.0.1:7963: in use");

    overrides.start_web_server = () => {
      server = { running: true, port: 7963 };
      return 7963;
    };
    await waitFor(() => expect(screen.getByRole("button", { name: "Start" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByText("Listening on port 7963")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    error.mockRestore();
  });

  // Decision D10 (15/11/2026): the same switch also opens SetAvatar and the
  // block routes, which change the account on Roblox itself.
  it("says Account Editing also changes the avatar and the block list on Roblox", async () => {
    renderWebServer({ Developer: { DevMode: "true" } });
    expect(
      await screen.findByText("It also changes the account on Roblox: its avatar, and who it blocks or unblocks.")
    ).toBeInTheDocument();
  });

  it("polls the server status every 3 seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderWebServer({ Developer: { DevMode: "true" } });
    await screen.findByText("Not running");
    const before = calls("get_web_server_status").length;
    server = { running: true, port: 8100 };
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(calls("get_web_server_status").length).toBeGreaterThan(before);
    expect(await screen.findByText("Listening on port 8100")).toBeInTheDocument();
  });

  it.each([
    ["Ask for the password on every request", "EveryRequestRequiresPassword"],
    ["Allow GetCookie", "AllowGetCookie"],
    ["Allow GetAccounts", "AllowGetAccounts"],
    ["Allow LaunchAccount", "AllowLaunchAccount"],
    ["Let it edit accounts", "AllowAccountEditing"],
    ["Let other devices connect", "AllowExternalConnections"],
  ])("the %s switch saves WebServer.%s", async (label, key) => {
    renderWebServer({ Developer: { DevMode: "true" } });
    const toggle = await screen.findByRole("switch", { name: new RegExp(`^${label}`) });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    await userEvent.click(toggle);
    await expectSaved("WebServer", key, "true");
  });

  it("reads the switches from [WebServer]", async () => {
    renderWebServer({ Developer: { DevMode: "true" }, WebServer: { AllowGetAccounts: "true", AllowGetCookie: "false" } });
    expect(await screen.findByRole("switch", { name: "Allow GetAccounts" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("switch", { name: "Allow GetCookie" })).toHaveAttribute("aria-checked", "false");
  });

  it("warns that GetCookie hands out the whole account", async () => {
    renderWebServer({ Developer: { DevMode: "true" } });
    expect(
      await screen.findByText(
        "Hands out the .ROBLOSECURITY cookie of any account: whoever reads it is logged into that Roblox account, with no password and no 2FA."
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Covers /GetCookie and GetAccountsJson with IncludeCookies=true; both always demand the web server password."
      )
    ).toBeInTheDocument();
  });

  it("keeps the password alphanumeric and warns while it is shorter than 6", async () => {
    renderWebServer({ Developer: { DevMode: "true" } });
    const warning = "Too short: the server answers 401 to everything until it has 6 characters.";
    expect(await screen.findByText(warning)).toBeInTheDocument();
    // Mascarado desde 02/12/2026 (teste no exe): bolinhas, com o olho para mostrar.
    const field = screen.getByLabelText("Password");
    expect(field).toHaveAttribute("type", "password");
    expect(field).toHaveAttribute("placeholder", "alphanumeric only");
    await userEvent.type(field, "ab-c!1 2&x");
    expect(field).toHaveValue("abc1 2x");
    await expectSaved("WebServer", "Password", "abc1 2x");
    expect(screen.queryByText(warning)).not.toBeInTheDocument();
  });

  it("saves the port, 7963 by default", async () => {
    renderWebServer({ Developer: { DevMode: "true" } });
    const port = await screen.findByRole("textbox", { name: "Port" });
    expect(port).toHaveValue("7963");
    await userEvent.clear(port);
    await userEvent.type(port, "8080");
    await expectSaved("WebServer", "WebServerPort", "8080");
  });
});

describe("Settings › Developer", () => {
  function renderDeveloper(initial: Record<string, Record<string, string>> = {}) {
    stored = initial;
    render(<Harness>{(s) => <DeveloperTab s={s} />}</Harness>);
  }

  it("saves Developer Mode", async () => {
    renderDeveloper();
    await userEvent.click(await screen.findByRole("switch", { name: "Turn on developer mode" }));
    await expectSaved("Developer", "DevMode", "true");
  });

  it.runIf(ENABLE_WEBSERVER)("saves Enable Web Server", async () => {
    renderDeveloper({ Developer: { EnableWebServer: "true" } });
    const toggle = await screen.findByRole("switch", { name: /^Turn on the Web Server/ });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await userEvent.click(toggle);
    await expectSaved("Developer", "EnableWebServer", "false");
  });

  it("opens the update dialog preview", async () => {
    const store = setStore({});
    renderDeveloper();
    await userEvent.click(await screen.findByRole("button", { name: "Open Preview" }));
    expect(store.openUpdatePreviewDialog).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ holder: "free", robloxPids: [], legacyRamPids: [] }, "Free (no process holds the mutex)"],
    [{ holder: "thisProcess", robloxPids: [], legacyRamPids: [] }, "This Account Manager (Multi-Roblox active)"],
    [{ holder: "roblox", robloxPids: [11, 22], legacyRamPids: [] }, "Running Roblox client(s): 11, 22"],
    [{ holder: "legacyRam", robloxPids: [], legacyRamPids: [7, 8] }, "Legacy Roblox Account Manager: PID 7, 8"],
  ])("explains who holds the Roblox mutex (%#)", async (diagnosis, expected) => {
    overrides.diagnose_mutex_holder = () => ({ ...diagnosis, thisProcessHolds: false });
    renderDeveloper();
    await userEvent.click(await screen.findByRole("button", { name: "Diagnose mutex holder" }));
    expect(await screen.findByText(expected)).toBeInTheDocument();
    const legacy = screen.queryByRole("button", { name: "Close legacy Account Manager" });
    if (diagnosis.legacyRamPids.length > 0) expect(legacy).toBeInTheDocument();
    else expect(legacy).not.toBeInTheDocument();
  });

  it("shows nothing when the diagnosis fails", async () => {
    overrides.diagnose_mutex_holder = () => {
      throw "boom";
    };
    renderDeveloper();
    await userEvent.click(await screen.findByRole("button", { name: "Diagnose mutex holder" }));
    await waitFor(() => expect(calls("diagnose_mutex_holder")).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Diagnose mutex holder" })).toBeEnabled());
    expect(screen.queryByText(/mutex\)|Account Manager:/)).not.toBeInTheDocument();
  });

  it("closes a legacy Account Manager and diagnoses again only when something was closed", async () => {
    let killed = 0;
    overrides.diagnose_mutex_holder = () =>
      killed > 0
        ? { holder: "free", robloxPids: [], legacyRamPids: [], thisProcessHolds: false }
        : { holder: "legacyRam", robloxPids: [], legacyRamPids: [42], thisProcessHolds: false };
    overrides.kill_legacy_ram_processes = () => 0;
    renderDeveloper();
    await userEvent.click(await screen.findByRole("button", { name: "Diagnose mutex holder" }));
    await userEvent.click(await screen.findByRole("button", { name: "Close legacy Account Manager" }));
    await waitFor(() => expect(calls("kill_legacy_ram_processes")).toHaveLength(1));
    expect(calls("diagnose_mutex_holder")).toHaveLength(1);

    overrides.kill_legacy_ram_processes = () => {
      killed = 1;
      return 1;
    };
    await userEvent.click(screen.getByRole("button", { name: "Close legacy Account Manager" }));
    expect(await screen.findByText("Free (no process holds the mutex)")).toBeInTheDocument();
    expect(calls("diagnose_mutex_holder")).toHaveLength(2);
  });
});
