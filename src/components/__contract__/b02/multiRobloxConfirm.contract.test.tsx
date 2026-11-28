/**
 * B02 contract: "Open anyway?" (`multi-roblox-confirm`). When opening one
 * more account would close a window MultiAlt cannot unlock, the launch waits
 * for this answer instead of failing (rule nº 1). See
 * docs/gpl-rewrite/specs/B02-launch-multiroblox-tracking.md, §4.5 and §11.1.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../../hooks/usePrompt", async () => (await import("../../../test-utils/promptMocks")).promptModuleMock());

import { MultiRobloxConfirm } from "../../MultiRobloxConfirm";
import { emitTauriEvent, invokeMock, listenMock, resetTauriMocks, unlistenMock } from "../../../test-utils/tauriMocks";
import { confirmMock, promptAnswers, resetPromptMocks } from "../../../test-utils/promptMocks";

const ADMIN =
  "A Roblox window is running as administrator, so MultiAlt cannot unlock it. Opening another account will close that window.";

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
});
afterEach(cleanup);

async function mount() {
  const view = render(<MultiRobloxConfirm />);
  await waitFor(() => expect(listenMock).toHaveBeenCalledWith("multi-roblox-confirm", expect.any(Function)));
  return view;
}

describe("MultiRobloxConfirm contract", () => {
  it("asks about the administrator window with the exact sentence, label and note", async () => {
    promptAnswers.confirm = true;
    const view = await mount();
    expect(view.container).toBeEmptyDOMElement();
    await act(async () => emitTauriEvent("multi-roblox-confirm", { kind: "admin", programs: "" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("answer_multi_roblox_confirm", { allow: true }));
    expect(confirmMock).toHaveBeenCalledWith(ADMIN, true, {
      confirmLabel: "Open anyway",
      // Decisão D3 (17/11/2026): um "não" para a fila inteira, e a pergunta diz isso.
      note: "Cancel keeps every open window as it is, and the accounts still waiting in the queue do not open.",
    });
  });

  it("names the program that holds the lock and sends a no on cancel", async () => {
    promptAnswers.confirm = false;
    await mount();
    await act(async () => emitTauriEvent("multi-roblox-confirm", { kind: "program", programs: "RobloxCopy.exe" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("answer_multi_roblox_confirm", { allow: false }));
    expect(confirmMock.mock.calls[0][0]).toBe(
      "RobloxCopy.exe looks like a Roblox window that MultiAlt cannot unlock. Opening another account may close it."
    );
  });

  it("treats any other kind as the program question", async () => {
    await mount();
    await act(async () => emitTauriEvent("multi-roblox-confirm", { kind: "client-open", programs: "X.exe" }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalled());
    expect(confirmMock.mock.calls[0][0]).toContain("X.exe looks like a Roblox window");
  });

  it("stops listening when it unmounts", async () => {
    const view = await mount();
    view.unmount();
    await waitFor(() => expect(unlistenMock).toHaveBeenCalled());
  });
});
