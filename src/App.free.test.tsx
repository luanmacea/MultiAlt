import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

vi.mock("./store", async () => (await import("./test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("./test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("./test-utils/tauriMocks")).tauriEventMock());
vi.mock("@tauri-apps/api/window", async () => (await import("./test-utils/tauriMocks")).tauriWindowMock());
vi.mock("@tauri-apps/api/webview", async () => (await import("./test-utils/tauriMocks")).tauriWebviewMock());
vi.mock("@tauri-apps/plugin-autostart", () => ({
  enable: vi.fn(async () => {}),
  disable: vi.fn(async () => {}),
}));
// A build grátis: a página Groups (entrar em grupos com várias contas) é PRO.
vi.mock("./pro/edition", () => ({ IS_PRO_BUILD: false }));
// O exe instalado também é o grátis (o portão, a linha da licença e a edição seguem este).
vi.mock("./pro/compiledEdition", () => ({ PRO_COMPILED: false }));

import App from "./App";
import { makeAccount, setStore } from "./test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "./test-utils/tauriMocks";

const A = makeAccount({ UserID: 1, Username: "ann" });

beforeEach(() => {
  resetTauriMocks();
  localStorage.clear();
  setInvokeHandler((cmd) => {
    switch (cmd) {
      case "get_all_settings":
        return {};
      case "get_setting":
        return "";
      case "versions_list_installed":
        return [];
      default:
        return undefined;
    }
  });
});
afterEach(cleanup);

describe("App in the free build — Groups", () => {
  it("shows the locked page instead of the Groups page and never asks the backend for groups", async () => {
    setStore({ accounts: [A], activePage: "groups" });
    render(<App />);
    expect(await screen.findByTestId("pro-locked-groups")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1, name: "Groups" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Join group/ })).toBeNull();
    const commands = invokeMock.mock.calls.map((call) => call[0]);
    for (const command of ["groups_popular", "groups_search", "get_groups_join_state", "groups_join_batch"]) {
      expect(commands).not.toContain(command);
    }
  });

  // Desde 07/12/2026 (dono) o selo PRO não vai mais ao lado do nome na barra lateral (cortava o nome): ele fica na
  // página, que abre travada. O leitor de tela ainda ouve que é PRO.
  it("keeps Groups in the sidebar, named in full, with PRO only for screen readers", () => {
    setStore({ accounts: [A] });
    render(<App />);
    const item = document.querySelector('[data-nav="groups"]') as HTMLElement;
    expect(item).not.toBeNull();
    expect(within(item).queryByTestId("pro-badge")).toBeNull();
    expect(item).toHaveTextContent(/PRO/);
  });
});

// Grátis desde 03/12/2026 (dono): a página Avatars abre na build grátis, sem trava nem selo.
describe("App in the free build — Avatars", () => {
  it("opens the Avatars page itself, not the locked page", async () => {
    setStore({ accounts: [A], activePage: "avatars" });
    render(<App />);
    const heading = await screen.findByRole("heading", { level: 1, name: "Avatars" });
    expect(screen.queryByTestId("pro-locked-avatars")).toBeNull();
    const header = heading.closest("header") as HTMLElement;
    expect(within(header).queryByTestId("pro-badge")).toBeNull();
    const item = document.querySelector('[data-nav="avatars"]') as HTMLElement;
    expect(within(item).queryByTestId("pro-badge")).toBeNull();
  });
});

describe("App in the free build — PRO key expiry", () => {
  it("never shows the renewal notice or the expiry screen, whatever the stored key says", async () => {
    const now = Math.floor(Date.now() / 1000);
    setInvokeHandler((cmd) => {
      switch (cmd) {
        case "get_all_settings":
          return {};
        case "get_setting":
          return "";
        case "versions_list_installed":
          return [];
        case "license_status":
          // Um passe acabado guardado (o free também ativa keys, para o upgrade).
          return {
            proBuild: false,
            state: "expired",
            reason: null,
            plan: "week",
            licenseExpiresAt: now - 3600,
            passExpiresAt: now + 86_400,
            checkedAt: now - 86_400,
            refreshDue: true,
          };
        default:
          return undefined;
      }
    });
    setStore({ accounts: [A] });
    render(<App />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId("license-expiry-dialog")).toBeNull();
    expect(screen.queryByTestId("license-renewal-notice")).toBeNull();
    const commands = invokeMock.mock.calls.map((call) => call[0]);
    for (const command of ["license_refresh", "license_downgrade_to_free", "license_open_renew_page"]) {
      expect(commands).not.toContain(command);
    }
  });
});

describe("App in the free build — loyalty streak", () => {
  it("shows the loyalty streak banner on the main screen when the saved key ended less than 3 days ago", async () => {
    const now = Math.floor(Date.now() / 1000);
    setInvokeHandler((cmd) => {
      switch (cmd) {
        case "get_all_settings":
          return {};
        case "get_setting":
          return "";
        case "versions_list_installed":
          return [];
        case "license_status":
          return {
            proBuild: false,
            state: "expired",
            reason: null,
            plan: "month",
            licenseExpiresAt: now - 86_400,
            passExpiresAt: now - 86_400,
            checkedAt: now - 2 * 86_400,
            refreshDue: true,
            appUnlocked: true,
          };
        default:
          return undefined;
      }
    });
    setStore({ accounts: [A] });
    render(<App />);
    expect(await screen.findByTestId("loyalty-streak-notice")).toHaveTextContent("to keep your loyalty discount streak.");
    // O app continua à vista: a faixa não tranca nada.
    expect(document.querySelector('[data-nav="accounts"]')).not.toBeNull();
    expect(screen.queryByTestId("license-gate-screen")).toBeNull();
  });
});

describe("App in the free build — batch actions", () => {
  it("never mounts the bulk password/email dialog, but shows the Check accounts results (free since 03/12/2026)", async () => {
    // Mesmo que algo marcasse a troca em massa como aberta, a build grátis não a
    // tem. O resultado do "Check accounts" em lote é grátis e aparece.
    setStore({
      accounts: [A],
      selectedIds: new Set([1]),
      selectedAccounts: [A],
      bulkCredentialsOpen: true,
      accountCheckReport: { results: [{ userId: 1, outcome: "ok" }], at: 1 },
    });
    render(<App />);
    await screen.findByRole("button", { name: /^Actions/ });
    expect(screen.queryByTestId("bulk-credentials-dialog")).toBeNull();
    expect(await screen.findByTestId("account-check-results-dialog")).toBeInTheDocument();
    const commands = invokeMock.mock.calls.map((call) => call[0]);
    for (const command of ["get_follow_user_state", "begin_bulk_credentials"]) {
      expect(commands).not.toContain(command);
    }
  });
});
