import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());

const edition = vi.hoisted(() => ({ pro: false }));
vi.mock("../../../pro/edition", () => ({
  get IS_PRO_BUILD() {
    return edition.pro;
  },
}));
const helpFlag = vi.hoisted(() => ({ on: false }));
vi.mock("../../../featureFlags", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../featureFlags")>()),
  get ENABLE_HELP_BUTTON() {
    return helpFlag.on;
  },
}));

import { AppLinks } from "./AppLinks";
import { setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks } from "../../../test-utils/tauriMocks";
import { publishLicenseStatus } from "../../../pro/licenseWatch";
import type { LicenseStatus } from "../../../pro/license";
import { WHATS_NEW_SEEN_KEY, hasUnreadWhatsNew } from "../../../utils/whatsNewSeen";
import type { StoreValue } from "../../../store";

const LICENSE: LicenseStatus = {
  proBuild: true,
  state: "active",
  reason: null,
  plan: "month",
  licenseExpiresAt: null,
  passExpiresAt: null,
  checkedAt: null,
  refreshDue: false,
};

function renderLinks(overrides: Partial<StoreValue> = {}, version: string | null = "3.2.0") {
  const store = setStore(overrides);
  const view = render(<AppLinks version={version} />);
  return { store, view };
}

beforeEach(() => {
  resetTauriMocks();
  localStorage.clear();
  edition.pro = false;
  helpFlag.on = false;
  publishLicenseStatus(null);
});
afterEach(cleanup);

/**
 * Dono, 07/12/2026: o rodapé da barra lateral estava cheio. "Star on GitHub", "Discord", "Help", "Upgrade to PRO" e
 * "What's new" viraram ícones na barra de título, cada um com tooltip e o mesmo destino de antes.
 */
describe("AppLinks (title bar shortcuts)", () => {
  it("opens the same places the sidebar buttons opened", async () => {
    const { store } = renderLinks();
    await userEvent.click(screen.getByTestId("titlebar-upgrade-pro"));
    expect(store.setActivePage).toHaveBeenCalledWith("plans");
    await userEvent.click(screen.getByTestId("titlebar-whats-new"));
    expect(store.setActivePage).toHaveBeenCalledWith("changelog");
    await userEvent.click(screen.getByRole("button", { name: "Discord" }));
    expect(invokeMock).toHaveBeenCalledWith("open_discord_invite");
    await userEvent.click(screen.getByTestId("titlebar-github"));
    expect(invokeMock).toHaveBeenCalledWith("open_repo_url");
  });

  it("in the free build the star joins the GitHub icon: one button, named Star on GitHub", () => {
    renderLinks();
    expect(screen.getAllByRole("button", { name: /GitHub/ })).toHaveLength(1);
    expect(screen.getByTestId("titlebar-github")).toHaveAccessibleName("Star on GitHub");
  });

  it("in the PRO build the GitHub icon only opens the repository", () => {
    edition.pro = true;
    renderLinks();
    expect(screen.getByTestId("titlebar-github")).toHaveAccessibleName(/docs/);
    expect(screen.queryByRole("button", { name: "Star on GitHub" })).toBeNull();
  });

  it("names every icon for screen readers", () => {
    renderLinks();
    for (const name of [/^Upgrade to PRO$/, /^What's new/, /^Discord$/, /^Star on GitHub$/]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
  });

  // O grátis mostra o PRO, nunca esconde: a coroa está sempre lá, com o destaque da marca sem o PRO ativo.
  it("keeps the crown visible without PRO active, highlighted as the invitation", () => {
    renderLinks();
    expect(screen.getByTestId("titlebar-upgrade-pro")).toHaveClass("titlebar-link-brand");
  });

  it("with PRO active the crown turns into the licence state, quiet, still opening Plans", async () => {
    edition.pro = true;
    const { store } = renderLinks();
    act(() => publishLicenseStatus(LICENSE));
    expect(screen.queryByTestId("titlebar-upgrade-pro")).toBeNull();
    const plans = screen.getByTestId("titlebar-plans");
    expect(plans).toHaveAccessibleName("PRO active · Plans");
    expect(plans).not.toHaveClass("titlebar-link-brand");
    await userEvent.click(plans);
    expect(store.setActivePage).toHaveBeenCalledWith("plans");
  });

  it("marks the open page", () => {
    renderLinks({ activePage: "plans" });
    expect(screen.getByTestId("titlebar-upgrade-pro")).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("titlebar-whats-new")).not.toHaveAttribute("aria-current");
  });

  /** O Help voltou para o rodapé da barra lateral (dono, 07/12/2026): não fica duplicado aqui. */
  it("leaves Help to the sidebar footer", () => {
    helpFlag.on = true;
    renderLinks();
    expect(screen.queryByTestId("titlebar-help")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Help/ })).toBeNull();
  });

  it("can drop out of the Tab order while a modal hides the controls", () => {
    setStore();
    render(<AppLinks version="3.2.0" unreachable />);
    for (const button of screen.getAllByRole("button")) expect(button).toHaveAttribute("tabindex", "-1");
  });
});

describe("What's new unread dot", () => {
  it("is unread when the running version was never seen there", () => {
    expect(hasUnreadWhatsNew("3.2.0", null)).toBe(true);
    expect(hasUnreadWhatsNew("3.2.0", "3.1.0")).toBe(true);
    expect(hasUnreadWhatsNew("3.2.0", "3.2.0")).toBe(false);
    expect(hasUnreadWhatsNew(null, null)).toBe(false);
  });

  it("shows the dot after an update and names it for screen readers", () => {
    localStorage.setItem(WHATS_NEW_SEEN_KEY, "3.1.0");
    renderLinks();
    expect(screen.getByTestId("titlebar-whats-new-dot")).toBeInTheDocument();
    expect(screen.getByTestId("titlebar-whats-new")).toHaveAccessibleName(/new version notes/);
  });

  it("opening What's new marks the version as seen, and the dot stays gone", () => {
    localStorage.setItem(WHATS_NEW_SEEN_KEY, "3.1.0");
    renderLinks({ activePage: "changelog" });
    expect(screen.queryByTestId("titlebar-whats-new-dot")).toBeNull();
    expect(localStorage.getItem(WHATS_NEW_SEEN_KEY)).toBe("3.2.0");
    cleanup();
    renderLinks({ activePage: "accounts" });
    expect(screen.queryByTestId("titlebar-whats-new-dot")).toBeNull();
  });

  it("shows no dot while the version is still unknown", () => {
    renderLinks({}, null);
    expect(screen.queryByTestId("titlebar-whats-new-dot")).toBeNull();
  });
});
