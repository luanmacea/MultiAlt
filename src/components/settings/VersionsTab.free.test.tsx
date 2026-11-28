import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
// A build grátis: o "Check for updates" voltou a ser grátis (12/11/2026) e
// funciona igual à PRO, sem linha travada.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));

import { VersionsTab } from "./VersionsTab";
import { useSettings } from "../../hooks/useSettings";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

const installed = [
  { channel: "LIVE", versionHash: "version-oldoldoldold0001", installPath: "C:\v1", displayVersion: "0.711.0", userLabel: null },
];

function Harness() {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return <VersionsTab s={s} />;
}

beforeEach(() => {
  resetTauriMocks();
  setInvokeHandler((cmd) => {
    if (cmd === "get_all_settings") return {};
    if (cmd === "versions_list_installed") return installed;
    if (cmd === "versions_check_outdated") {
      return [{ versionId: "LIVE:version-oldoldoldold0001", current: "version-newnewnewnew0002", outdated: true }];
    }
    return undefined;
  });
});
afterEach(cleanup);

describe("Settings › Versions in the free build", () => {
  it("checks the installed versions for updates, with no lock", async () => {
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    expect(invokeMock.mock.calls.map((c) => c[0])).toContain("versions_check_outdated");
    expect(await screen.findByText(/Outdated\. The current build is/)).toBeInTheDocument();
    expect(screen.queryByTestId("pro-locked-row-version_update_check")).toBeNull();
    expect(screen.getByRole("button", { name: /Manage installed versions/ })).toBeInTheDocument();
  });
});
