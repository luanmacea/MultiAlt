import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());

import { CopyAvatarSection, copySummary } from "./CopyAvatarSection";
import { makeAccount, setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import { confirmMock, promptAnswers, resetPromptMocks } from "../../test-utils/promptMocks";

const t = ((s: string, o?: Record<string, unknown>) =>
  o ? s.replace(/\{\{(\w+)\}\}/g, (_, k) => String(o[k])) : s) as Parameters<typeof copySummary>[1];

function setup() {
  setStore({
    accounts: [
      makeAccount({ UserID: 1, Username: "source" }),
      makeAccount({ UserID: 2, Username: "two" }),
      makeAccount({ UserID: 3, Username: "three" }),
    ],
  });
  render(<CopyAvatarSection sourceUserId={1} />);
}

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
});
afterEach(cleanup);

describe("copySummary", () => {
  it("counts the accounts and the items left out", () => {
    const snapshot = {
      running: false,
      total: 3,
      done: 3,
      currentUserId: null,
      accounts: [
        { userId: 2, status: "ok" as const, reason: null, claimed: 1, missing: 2 },
        { userId: 3, status: "failed" as const, reason: "x", claimed: 0, missing: 0 },
      ],
    };
    expect(copySummary(snapshot, t)).toBe("1 copied, 1 failed · 2 item(s) left out: not owned and not free");
  });
});

describe("CopyAvatarSection", () => {
  it("never offers the source account as a target", () => {
    setup();
    expect(screen.queryByRole("checkbox", { name: "source" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "two" })).toBeInTheDocument();
  });

  it("copies nothing without the confirmation", async () => {
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "two" }));
    await userEvent.click(screen.getByRole("button", { name: "Copy to 1 account(s)" }));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(String(confirmMock.mock.calls[0][0])).toMatch(/Nothing is bought/);
    expect(invokeMock).not.toHaveBeenCalledWith("avatar_copy_to_accounts", expect.anything());
  });

  it("copies to the picked accounts once confirmed", async () => {
    promptAnswers.confirm = true;
    setInvokeHandler((cmd) =>
      cmd === "avatar_copy_to_accounts"
        ? { running: false, total: 1, done: 1, currentUserId: null, accounts: [{ userId: 3, status: "ok", reason: null, claimed: 0, missing: 0 }] }
        : undefined
    );
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "three" }));
    await userEvent.click(screen.getByRole("button", { name: "Copy to 1 account(s)" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("avatar_copy_to_accounts", { sourceUserId: 1, userIds: [3] })
    );
    expect(await screen.findByText("1 copied")).toBeInTheDocument();
  });
});
