import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { ChecksTab } from "./ChecksTab";
import { invokeMock, setInvokeMap } from "../../test-utils/tauriMocks";
import type { UseSettingsReturn } from "../../hooks/useSettings";

/** Um `useSettings` em memória (só o que a seção usa). */
function fakeSettings(initial: Record<string, string> = {}): UseSettingsReturn & { values: Record<string, string> } {
  const values: Record<string, string> = { ...initial };
  const key = (section: string, name: string) => `${section}.${name}`;
  return {
    values,
    get: (section: string, name: string, fallback = "") => values[key(section, name)] ?? fallback,
    getBool: (section: string, name: string) => values[key(section, name)] === "true",
    getNumber: (section: string, name: string, fallback = 0) => {
      const raw = values[key(section, name)];
      return raw === undefined ? fallback : Number(raw);
    },
    set: (section: string, name: string, value: string) => {
      values[key(section, name)] = value;
    },
    setBool: (section: string, name: string, value: boolean) => {
      values[key(section, name)] = String(value);
    },
    setNumber: (section: string, name: string, value: number) => {
      values[key(section, name)] = String(value);
    },
  } as unknown as UseSettingsReturn & { values: Record<string, string> };
}

const HEALTHY = {
  get_cleanup_gate: { open: true, reason: null },
  find_stuck_processes: [],
  measure_cleanup: [
    { category: "logs", bytes: 2048, items: 3 },
    { category: "dumps", bytes: 0, items: 0 },
    { category: "cache", bytes: 1048576, items: 10 },
    { category: "avatarImages", bytes: 0, items: 12 },
  ],
  get_roblox_status: { operational: true, overall: "Operational", updated: null, problems: [] },
  get_roblox_client_card: { current: "version-new", installed: "version-new", state: "upToDate" },
};

beforeEach(() => {
  invokeMock.mockClear();
  setInvokeMap(HEALTHY);
});
afterEach(cleanup);

describe("Settings › Checks and cleanup", () => {
  it("keeps the checklists, and Report a problem lives only on the Session page", () => {
    // Pedido do dono (15/11/2026): o relatório de quedas fica só na Session, onde
    // a pessoa vê as quedas e entende o que reportar.
    render(<ChecksTab s={fakeSettings()} active={false} />);
    expect(screen.getByText("Launch does nothing?")).toBeInTheDocument();
    expect(screen.getByText("Login browser does nothing?")).toBeInTheDocument();
    expect(screen.queryByText("Account dropped and did not come back?")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Report a problem" })).not.toBeInTheDocument();
  });

  it("asks the backend for nothing while the section is hidden", () => {
    render(<ChecksTab s={fakeSettings()} active={false} />);
    const asked = invokeMock.mock.calls.map((c) => c[0]);
    expect(asked).not.toContain("get_roblox_status");
    expect(asked).not.toContain("measure_cleanup");
    expect(asked).not.toContain("get_roblox_client_card");
  });

  it("fetches the Roblox status, the sizes and the client card when the section opens", async () => {
    render(<ChecksTab s={fakeSettings()} active />);
    expect(await screen.findByText("All Roblox services are working.")).toBeInTheDocument();
    expect(await screen.findByText(/1\.0 MB/)).toBeInTheDocument();
    expect(await screen.findByText("Up to date")).toBeInTheDocument();
  });

  it("lists a degraded Roblox service", async () => {
    setInvokeMap({
      ...HEALTHY,
      get_roblox_status: {
        operational: false,
        overall: "Partial Service Disruption",
        updated: null,
        problems: [{ group: "Player", name: "Game Joins", status: "Degraded Performance" }],
      },
    });
    render(<ChecksTab s={fakeSettings()} active />);
    expect(await screen.findByText(/Game Joins/)).toBeInTheDocument();
    expect(screen.getByText(/Degraded Performance/)).toBeInTheDocument();
  });

  it("finds stuck processes and closes them only on click", async () => {
    let closed = false;
    setInvokeMap({
      ...HEALTHY,
      find_stuck_processes: () => (closed ? [] : [{ pid: 4242, ageSecs: 600 }]),
      close_stuck_processes: () => {
        closed = true;
        return { closed: 1, skipped: 0, refused: null };
      },
    });
    render(<ChecksTab s={fakeSettings()} active />);
    await userEvent.click(screen.getByRole("button", { name: "Find" }));
    const close = await screen.findByRole("button", { name: "Close 1" });
    expect(invokeMock.mock.calls.map((c) => c[0])).not.toContain("close_stuck_processes");
    await userEvent.click(close);
    expect(await screen.findByText("Closed 1.")).toBeInTheDocument();
  });

  it("says why stuck processes were not closed during a launch", async () => {
    setInvokeMap({
      ...HEALTHY,
      find_stuck_processes: [{ pid: 7, ageSecs: 400 }],
      close_stuck_processes: { closed: 0, skipped: 0, refused: "A launch is in progress. Stuck processes are only closed when no launch is running." },
    });
    render(<ChecksTab s={fakeSettings()} active />);
    await userEvent.click(screen.getByRole("button", { name: "Find" }));
    await userEvent.click(await screen.findByRole("button", { name: "Close 1" }));
    expect(await screen.findByText(/A launch is in progress/)).toBeInTheDocument();
  });

  it("the automatic interval and the auto download start off", () => {
    const s = fakeSettings();
    render(<ChecksTab s={s} active={false} />);
    expect(screen.getByRole("switch", { name: /^Update Roblox automatically/ })).not.toBeChecked();
    expect(s.getNumber("General", "StuckProcessCleanupMinutes", 0)).toBe(0);
  });

  it("cleans only with Roblox closed and shows the reason otherwise", async () => {
    setInvokeMap({ ...HEALTHY, get_cleanup_gate: { open: false, reason: "1 Roblox client is open. Close Roblox before cleaning." } });
    render(<ChecksTab s={fakeSettings()} active />);
    expect(await screen.findByText("1 Roblox client is open. Close Roblox before cleaning.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clean" })).toBeDisabled();
  });

  it("sends the chosen categories and reports what was freed", async () => {
    setInvokeMap({ ...HEALTHY, run_cleanup: { removed: 3, bytesFreed: 2048, skipped: 0, stopped: null } });
    render(<ChecksTab s={fakeSettings()} active />);
    await screen.findByText(/1\.0 MB/);
    await userEvent.click(screen.getByRole("checkbox", { name: /Logs/ }));
    await userEvent.click(screen.getByRole("button", { name: "Clean" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("run_cleanup", { categories: ["logs"] }));
    expect(await screen.findByText(/Freed 2 KB/)).toBeInTheDocument();
  });

  it("offers the Roblox update when a newer build is out", async () => {
    setInvokeMap({
      ...HEALTHY,
      get_roblox_client_card: { current: "version-new", installed: "version-old", state: "updateAvailable" },
      download_roblox_update: true,
    });
    render(<ChecksTab s={fakeSettings()} active />);
    await userEvent.click(await screen.findByRole("button", { name: "Download update" }));
    await waitFor(() => expect(invokeMock.mock.calls.map((c) => c[0])).toContain("download_roblox_update"));
    expect(await screen.findByText("Downloaded. The next launch uses it.")).toBeInTheDocument();
  });
});

/**
 * Item 17 (dono, 06/12): "Update Roblox automatically" (a mesma chave do
 * download em segundo plano) fica desligado; desligado, o app pergunta no
 * clique em Play, salvo "Ask before updating" desligado ou um "No" lembrado.
 */
describe("Settings › Checks › Roblox update question", () => {
  it("ask_toggle_is_on_when_missing", () => {
    render(<ChecksTab s={fakeSettings()} active={false} />);
    const ask = screen.getByRole("switch", { name: /^Ask before updating/ });
    expect(ask).toHaveAttribute("aria-checked", "true");
    expect(ask).not.toHaveAttribute("aria-disabled", "true");
  });

  it("ask_toggle_saves_false_when_turned_off", async () => {
    const s = fakeSettings();
    render(<ChecksTab s={s} active={false} />);
    await userEvent.click(screen.getByRole("switch", { name: /^Ask before updating/ }));
    expect(s.values["General.AskRobloxUpdate"]).toBe("false");
  });

  it("ask_toggle_disabled_while_auto_on", () => {
    render(<ChecksTab s={fakeSettings({ "General.AutoDownloadRobloxUpdates": "true" })} active={false} />);
    expect(screen.getByRole("switch", { name: /^Ask before updating/ })).toHaveAttribute("aria-disabled", "true");
  });

  it("ask_again_clears_keep_installed", async () => {
    const s = fakeSettings({ "General.KeepInstalledRobloxBuild": "true" });
    render(<ChecksTab s={s} active={false} />);
    expect(screen.getByText("MultiAlt keeps your installed Roblox version")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Ask again" }));
    expect(s.values["General.KeepInstalledRobloxBuild"]).toBe("false");
  });

  it("no_keep_line_without_a_remembered_no", () => {
    render(<ChecksTab s={fakeSettings()} active={false} />);
    expect(screen.queryByText("MultiAlt keeps your installed Roblox version")).not.toBeInTheDocument();
  });
});
