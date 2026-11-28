import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// A build grátis: suporte não é PRO, o botão aparece e funciona igual.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { SessionPage } from "../pages/SessionPage";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { makeAccount, makePlatformCapabilities, renderWithStore } from "../../test-utils/renderWithStore";
import { resetPromptMocks } from "../../test-utils/promptMocks";
import { invokeMock, resetTauriMocks, setInvokeMap } from "../../test-utils/tauriMocks";
import { reportProblemFixture } from "../../utils/reportProblem.fixture";

const ACCOUNTS = [makeAccount({ UserID: 10, Username: "alpha" }), makeAccount({ UserID: 20, Username: "bravo" })];
const SAVED = "C:/Users/someone/AppData/Local/Roblox Account Manager/logs/multialt-report-2026-11-15_14-05-07.txt";

let writeText: ReturnType<typeof vi.fn>;

function renderFree() {
  return renderWithStore(<SessionPage active onLeave={vi.fn()} />, {
    accounts: ACCOUNTS,
    launchQueue: null,
    launchedByProgram: new Set<number>(),
    platformCapabilities: makePlatformCapabilities(),
  });
}

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  vi.mocked(openUpgradeDialog).mockClear();
  writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  setInvokeMap({
    get_nexus_accounts: [],
    get_problem_report: reportProblemFixture(undefined, true),
    save_problem_report: SAVED,
  });
});
afterEach(cleanup);

describe("Report a problem in the free build", () => {
  it("the Session page has the button, unlocked and outside any blurred area", () => {
    renderFree();
    const button = screen.getByTestId("report-problem-button");
    expect(button).toBeEnabled();
    expect(button).toHaveAccessibleName("Report a problem");
    expect(button.closest("[inert]")).toBeNull();
    expect(button.closest("[aria-hidden='true']")).toBeNull();
    expect(within(button).queryByTestId(/pro-badge/)).toBeNull();
  });

  it("one click saves the full report, copies the short one and says reconnect is a PRO feature", async () => {
    renderFree();
    await userEvent.click(screen.getByTestId("report-problem-button"));
    const dialog = await screen.findByTestId("report-problem-dialog");
    await waitFor(() => expect(within(dialog).getByTestId("report-problem-status")).toHaveTextContent(/^Copied\./));

    const saved = invokeMock.mock.calls.find(([cmd]) => cmd === "save_problem_report");
    const full = (saved?.[1] as { text: string }).text;
    expect(full).toContain("free build (standard), no PRO");
    expect(full).toContain("Not attempted: automatic reconnect is a MultiAlt PRO feature");
    expect(full).toContain("Roblox log around the drop (redacted):");

    expect(writeText).toHaveBeenCalledTimes(1);
    const short = writeText.mock.calls[0][0] as string;
    expect(short).toContain("Auto-reconnect: not available (PRO feature");
    expect(short).toContain("multialt-report-2026-11-15_14-05-07.txt (attach it)");
    expect(within(dialog).getByTestId("report-problem-preview")).toHaveValue(short);
    expect(within(dialog).getByTestId("report-problem-file")).toHaveTextContent("multialt-report-2026-11-15_14-05-07.txt");
    // Nada de upgrade: não é função paga.
    expect(openUpgradeDialog).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByTestId("report-problem-open-folder"));
    expect(invokeMock).toHaveBeenCalledWith("open_problem_report_folder", { path: SAVED });
  });

  it("when the clipboard refuses, it says to copy by hand and the text is still there", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    renderFree();
    await userEvent.click(screen.getByTestId("report-problem-button"));
    const dialog = await screen.findByTestId("report-problem-dialog");
    await waitFor(() =>
      expect(within(dialog).getByTestId("report-problem-status")).toHaveTextContent("Could not copy automatically")
    );
    expect((within(dialog).getByTestId("report-problem-preview") as HTMLTextAreaElement).value).toContain(
      "MultiAlt problem report"
    );
  });

  it("the Drop report tab stays locked, but the button is still there", async () => {
    renderFree();
    await userEvent.click(screen.getByRole("tab", { name: /Drop report/ }));
    expect(screen.getByTestId("report-problem-button")).toBeEnabled();
  });
});
