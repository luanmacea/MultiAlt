import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { DiscordPresenceSettings } from "./DiscordPresenceSettings";
import { SettingsPane } from "./settingsLayout";
import { useSettings } from "../../hooks/useSettings";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

let stored: Record<string, Record<string, string>> = {};
let status = { available: true, connected: false };

function Harness() {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return (
    <SettingsPane>
      <DiscordPresenceSettings s={s} />
    </SettingsPane>
  );
}

beforeEach(() => {
  resetTauriMocks();
  stored = {};
  status = { available: true, connected: false };
  setInvokeHandler((cmd) => {
    if (cmd === "get_all_settings") return stored;
    if (cmd === "get_discord_presence_status") return status;
    return undefined;
  });
});
afterEach(cleanup);

describe("Settings > App > Discord Rich Presence", () => {
  it("is off with an empty ID by default", async () => {
    render(<Harness />);
    const toggle = await screen.findByRole("switch", { name: /Show MultiAlt on my Discord profile/ });
    expect(toggle).not.toBeChecked();
    expect(screen.getByRole("textbox", { name: /Discord application ID/ })).toHaveValue("");
  });

  it("writes the switch to General.DiscordPresence", async () => {
    render(<Harness />);
    await userEvent.click(await screen.findByRole("switch", { name: /Show MultiAlt on my Discord profile/ }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", { section: "General", key: "DiscordPresence", value: "true" }),
    );
  });

  it("keeps only digits in the application ID", async () => {
    render(<Harness />);
    await userEvent.type(await screen.findByRole("textbox", { name: /Discord application ID/ }), "12ab34");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", { section: "General", key: "DiscordPresenceAppId", value: "1234" }),
    );
  });

  it("explains a short ID", async () => {
    stored = { General: { DiscordPresenceAppId: "1234" } };
    render(<Harness />);
    expect(await screen.findByText("An application ID has 17 to 20 digits.")).toBeInTheDocument();
  });

  it("locks the controls when the edition has no Rich Presence", async () => {
    status = { available: false, connected: false };
    render(<Harness />);
    expect(await screen.findByText(/does not include Rich Presence/)).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /Show MultiAlt on my Discord profile/ })).toHaveAttribute("aria-disabled", "true");
  });
});
