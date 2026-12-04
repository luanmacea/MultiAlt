import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { useEffect } from "react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
// A build grátis: conferir as sessões sozinho (session_watch) é grátis desde 03/12/2026.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));

import { AccountsTab } from "./AccountsTab";
import { useSettings } from "../../hooks/useSettings";
import { resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

function Harness() {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return <AccountsTab s={s} />;
}

beforeEach(() => {
  resetTauriMocks();
  setInvokeHandler((cmd) => (cmd === "get_all_settings" ? { General: {} } : undefined));
});
afterEach(() => cleanup());

describe("Settings › Accounts in the free build", () => {
  // Dono, 03/12/2026: "pode deixar isso no gratuito tbm".
  it("has the automatic session check working, on by default, with its interval and no PRO lock", async () => {
    render(<Harness />);
    const toggle = await screen.findByRole("switch", { name: "Check sessions on their own" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("textbox", { name: "Session check interval" })).toHaveValue("60");
    expect(screen.queryByTestId("pro-locked-setting-session_watch")).toBeNull();
    expect(document.querySelector('[data-pro-locked="session_watch"]')).toBeNull();
    expect(screen.getByRole("switch", { name: "Show Presence" })).toBeInTheDocument();
  });
});
