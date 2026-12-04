import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// A build grátis: no menu Actions, "Follow a user" e "Change password /
// email..." são PRO (`batch_actions`). "Check Accounts", "Make Friends" e
// "Check Terms" em lote são grátis desde 03/12/2026 (decisão do dono).
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { BottomActionBar } from "./BottomActionBar";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { makeAccount, setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks } from "../../test-utils/tauriMocks";
import { resetPromptMocks } from "../../test-utils/promptMocks";

const A = makeAccount({ UserID: 1, Username: "ann" });
const B = makeAccount({ UserID: 2, Username: "bob" });

const LOCKED = ["pro-locked-follow", "pro-locked-bulk-credentials"] as const;

const PRO_COMMANDS = [
  "resolve_follow_target",
  "follow_user_with_accounts",
  "get_follow_user_state",
  "begin_bulk_credentials",
  "change_password_random",
];

function renderBar(selected = [A, B]) {
  const store = setStore({
    accounts: [A, B],
    selectedIds: new Set(selected.map((a) => a.UserID)),
    selectedAccounts: selected,
  });
  render(<BottomActionBar />);
  return store;
}

async function openActions() {
  await userEvent.click(screen.getByRole("button", { name: /^Actions/ }));
}

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  vi.mocked(openUpgradeDialog).mockClear();
});
afterEach(cleanup);

describe("Batch Actions in the free build", () => {
  it("keeps Follow a user and the bulk password change locked, each with the PRO badge", async () => {
    renderBar();
    await openActions();
    for (const id of LOCKED) {
      expect(within(screen.getByTestId(id)).getByTestId("pro-badge")).toBeInTheDocument();
    }
    expect(screen.getByTestId("pro-locked-follow")).toHaveTextContent("Follow a user (2)");
    expect(screen.getByTestId("pro-locked-bulk-credentials")).toHaveTextContent("Change password / email...");
  });

  it("opens the upgrade dialog from each locked one and runs nothing", async () => {
    const store = renderBar();
    for (const id of LOCKED) {
      await openActions();
      await userEvent.click(screen.getByTestId(id));
      expect(openUpgradeDialog).toHaveBeenLastCalledWith("batch_actions");
      expect(screen.queryByTestId(id)).toBeNull();
      expect(screen.queryByTestId("follow-menu")).toBeNull();
    }
    expect(openUpgradeDialog).toHaveBeenCalledTimes(LOCKED.length);
    expect(store.setBulkCredentialsOpen).not.toHaveBeenCalled();
    expect(store.startActionReport).not.toHaveBeenCalled();
    for (const cmd of PRO_COMMANDS) {
      expect(invokeMock).not.toHaveBeenCalledWith(cmd, expect.anything());
      expect(invokeMock).not.toHaveBeenCalledWith(cmd);
    }
  });

  it("Check Accounts is free: no PRO badge, and it runs the check", async () => {
    const store = renderBar();
    await openActions();
    expect(screen.queryByTestId("pro-locked-check-accounts")).toBeNull();
    const item = screen.getByRole("button", { name: /Check Accounts \(2\)/ });
    expect(within(item).queryByTestId("pro-badge")).toBeNull();
    await userEvent.click(item);
    expect(store.checkAccounts).toHaveBeenCalledWith([1, 2]);
    expect(openUpgradeDialog).not.toHaveBeenCalled();
  });

  it("Make Friends is free: no PRO badge, and it sends the friend requests", async () => {
    const store = renderBar();
    await openActions();
    expect(screen.queryByTestId("pro-locked-make-friends")).toBeNull();
    const item = screen.getByRole("button", { name: /Make Friends \(2\)/ });
    expect(within(item).queryByTestId("pro-badge")).toBeNull();
    await userEvent.click(item);
    await userEvent.click(screen.getByRole("button", { name: /Mesh - all friend all/ }));
    expect(store.startActionReport).toHaveBeenCalledWith("make-friends", expect.anything(), [1, 2]);
    expect(invokeMock).toHaveBeenCalledWith("make_selected_friends", expect.objectContaining({ userIds: [1, 2], mode: "mesh" }));
    expect(openUpgradeDialog).not.toHaveBeenCalled();
  });

  it("still offers Make Friends only from two accounts up", async () => {
    renderBar([A]);
    await openActions();
    expect(screen.queryByRole("button", { name: /Make Friends/ })).toBeNull();
    expect(screen.getByTestId("pro-locked-follow")).toBeInTheDocument();
  });

  it("leaves the other free batch actions alone, Check Terms included", async () => {
    const store = renderBar();
    await openActions();
    for (const name of [/Renew cookies \(2\)/, /Check Terms \(2\)/, /Copy every cookie/, /Move to a group/, /Close every Roblox client/, /Remove \(2\)/]) {
      const item = screen.getByRole("button", { name });
      expect(within(item).queryByTestId("pro-badge")).toBeNull();
    }
    await userEvent.click(screen.getByRole("button", { name: /Check Terms \(2\)/ }));
    expect(store.checkTermsBatch).toHaveBeenCalledWith([1, 2]);
    expect(openUpgradeDialog).not.toHaveBeenCalled();
  });
});
