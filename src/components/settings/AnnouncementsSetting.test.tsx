import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/plugin-autostart", () => ({ enable: vi.fn(), disable: vi.fn() }));

import { AppTab } from "./AppTab";
import { collectSettingsEntries, searchSettings } from "./settingsSearch";
import { onAnnouncementsSetting } from "../../announcements";
import { useSettings } from "../../hooks/useSettings";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

let stored: Record<string, Record<string, string>> = {};

function Harness() {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return (
    <div data-settings-pane="app">
      <AppTab s={s} />
    </div>
  );
}

beforeEach(() => {
  resetTauriMocks();
  stored = {};
  setInvokeHandler((cmd) => (cmd === "get_all_settings" ? stored : undefined));
});
afterEach(cleanup);

describe("Settings › App › Show announcements", () => {
  it("is on by default and says what it is and that off stops the check", async () => {
    render(<Harness />);
    const toggle = await screen.findByRole("switch", { name: /Show announcements/ });
    expect(toggle).toBeChecked();
    expect(screen.getByText(/the app stops checking for them/)).toBeInTheDocument();
  });

  it("turning it off writes General.ShowAnnouncements=false and tells the banner", async () => {
    const heard: boolean[] = [];
    const off = onAnnouncementsSetting((on) => heard.push(on));
    render(<Harness />);
    await userEvent.click(await screen.findByRole("switch", { name: /Show announcements/ }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", {
        section: "General",
        key: "ShowAnnouncements",
        value: "false",
      }),
    );
    expect(heard).toEqual([false]);
    off();
  });

  it("an INI with false shows it off", async () => {
    stored = { General: { ShowAnnouncements: "false" } };
    render(<Harness />);
    expect(await screen.findByRole("switch", { name: /Show announcements/ })).not.toBeChecked();
  });

  it("the settings search finds it", async () => {
    render(<Harness />);
    await screen.findByRole("switch", { name: /Show announcements/ });
    const entries = collectSettingsEntries(document.body, (tab) => tab);
    for (const query of ["announcements", "giveaways", "banner"]) {
      expect(searchSettings(entries, query).map((r) => r.entry.label)).toContain("Show announcements");
    }
  });
});
