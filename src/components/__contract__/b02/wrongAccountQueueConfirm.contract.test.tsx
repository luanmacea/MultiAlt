/**
 * B02 contract: "Keep launching the other accounts?" after a client opened as
 * a different Roblox account. The queue waits for this answer; nothing is
 * closed. See docs/gpl-rewrite/specs/B02-launch-multiroblox-tracking.md, §11.2.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../../store", () => ({
  useStore: () => ({
    accounts: [{ UserID: 7, Username: "main_account", Alias: "" }],
    hideUsernames: false,
    hiddenNameLetters: 0,
  }),
}));

import { WrongAccountQueueConfirm } from "../../WrongAccountQueueConfirm";
import { emitTauriEvent, invokeMock, listenMock, resetTauriMocks } from "../../../test-utils/tauriMocks";

beforeEach(() => resetTauriMocks());
afterEach(cleanup);

async function ask(payload: Record<string, unknown> = { userId: 7, loggedUserId: 99, queueAsked: true }) {
  render(<WrongAccountQueueConfirm />);
  await waitFor(() => expect(listenMock).toHaveBeenCalledWith("roblox-client-wrong-account", expect.any(Function)));
  await act(async () => emitTauriEvent("roblox-client-wrong-account", payload));
}

const answered = (keepLaunching: boolean, remember: boolean) =>
  waitFor(() => expect(invokeMock).toHaveBeenCalledWith("answer_wrong_account_queue", { keepLaunching, remember }));

describe("WrongAccountQueueConfirm contract", () => {
  it("opens only when the backend holds the queue (queueAsked)", async () => {
    await ask({ userId: 7, loggedUserId: 99 });
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => emitTauriEvent("roblox-client-wrong-account", { userId: 7, loggedUserId: 99, queueAsked: false }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says who opened as whom, that the client stays, and starts unticked", async () => {
    await ask();
    const dialog = screen.getByRole("dialog", { name: "Keep launching the other accounts?" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByText("main_account opened as a different Roblox account (user 99).")).toBeInTheDocument();
    expect(screen.getByText("That client stays open. The queue is waiting for your answer.")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Don't ask again (change it in Settings › Launch)" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Keep launching" })).toHaveFocus();
  });

  it("answers keep or stop, with the remember box", async () => {
    await ask();
    fireEvent.click(screen.getByRole("button", { name: "Stop the queue" }));
    await answered(false, false);
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    invokeMock.mockClear();
    await ask();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Keep launching" }));
    await answered(true, true);
  });

  it("Escape and the backdrop stop the queue", async () => {
    await ask();
    fireEvent.keyDown(window, { key: "Escape" });
    await answered(false, false);
    cleanup();
    invokeMock.mockClear();
    await ask();
    const backdrop = screen.getByRole("dialog").parentElement as HTMLElement;
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    await answered(false, false);
  });

  it("closes by itself when the queue ends, without answering", async () => {
    await ask();
    await act(async () => emitTauriEvent("launch-complete", {}));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(invokeMock).not.toHaveBeenCalledWith("answer_wrong_account_queue", expect.anything());
  });
});
