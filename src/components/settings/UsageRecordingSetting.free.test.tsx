import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// A gravação das medições vale nas duas builds: aqui, a grátis.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { PrivacyTab } from "./PrivacyTab";
import { useSettings } from "../../hooks/useSettings";
import { setStore } from "../../test-utils/renderWithStore";
import { promptAnswers, resetPromptMocks } from "../../test-utils/promptMocks";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

let stored: Record<string, Record<string, string>> = {};
let summary = { enabled: false, samples: 0, windowHours: 0, hours: 0, configs: 0, games: 0, firstAt: null, lastAt: null };

function Harness() {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return <PrivacyTab s={s} />;
}

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  setStore();
  stored = { General: {} };
  summary = { enabled: false, samples: 0, windowHours: 0, hours: 0, configs: 0, games: 0, firstAt: null, lastAt: null };
  setInvokeHandler((cmd) => {
    if (cmd === "get_all_settings") return stored;
    if (cmd === "get_usage_summary") return summary;
    return undefined;
  });
});
afterEach(cleanup);

describe("Record usage of Roblox windows (free build)", () => {
  it("is off by default and the free build can turn it on", async () => {
    render(<Harness />);
    const row = await screen.findByTestId("usage-recording");
    const sw = within(row).getByRole("switch", { name: /Record usage of Roblox windows/ });
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(within(row).queryByTestId("pro-badge")).toBeNull();
    await userEvent.click(sw);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", { section: "General", key: "RecordUsage", value: "true" })
    );
  });

  it("deletes the measurements after asking, and says how much was recorded", async () => {
    summary = { ...summary, enabled: true, samples: 1440, windowHours: 12, hours: 6, configs: 2, games: 1 };
    promptAnswers.confirm = true;
    render(<Harness />);
    const row = await screen.findByTestId("usage-recording");
    expect(await within(row).findByText("12 h of Roblox windows recorded on this PC.")).toBeInTheDocument();
    await userEvent.click(within(row).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("clear_usage_data"));
    expect(await within(row).findByText("Nothing recorded yet.")).toBeInTheDocument();
  });
});
