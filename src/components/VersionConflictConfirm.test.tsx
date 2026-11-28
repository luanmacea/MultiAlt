import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../hooks/usePrompt", async () => (await import("../test-utils/promptMocks")).promptModuleMock());

import { VersionConflictConfirm } from "./VersionConflictConfirm";
import { emitTauriEvent, invokeMock, listenMock, resetTauriMocks, unlistenMock } from "../test-utils/tauriMocks";
import { confirmMock, promptAnswers, resetPromptMocks } from "../test-utils/promptMocks";

/**
 * Decisão D1 do B02 (17/11/2026): outra versão do Roblox aberta não recusa
 * mais o launch. A tela pergunta (`version-conflict-confirm`) e devolve a
 * resposta (`answer_version_conflict_confirm`); "não" pula só aquela conta.
 */
describe("VersionConflictConfirm", () => {
  beforeEach(() => {
    resetTauriMocks();
    resetPromptMocks();
  });
  afterEach(cleanup);

  async function mount() {
    const view = render(<VersionConflictConfirm />);
    await waitFor(() => expect(listenMock).toHaveBeenCalledWith("version-conflict-confirm", expect.any(Function)));
    return view;
  }

  it("names both versions and sends a yes back", async () => {
    promptAnswers.confirm = true;
    const view = await mount();
    expect(view.container).toBeEmptyDOMElement();
    await act(async () =>
      emitTauriEvent("version-conflict-confirm", { target: "LIVE:version-a", blocking: ["zcanary:version-b"] })
    );
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("answer_version_conflict_confirm", { allow: true }));
    expect(confirmMock).toHaveBeenCalledWith(
      "Another Roblox version is open (zcanary:version-b). This account opens on LIVE:version-a. Open it anyway?",
      false,
      {
        confirmLabel: "Open anyway",
        note: "Cancel skips only this account; the other accounts in the queue still open.",
      }
    );
  });

  it("calls the system install by a readable name and sends a no on cancel", async () => {
    promptAnswers.confirm = false;
    await mount();
    await act(async () =>
      emitTauriEvent("version-conflict-confirm", { target: "system install", blocking: ["LIVE:version-a", "zc:v"] })
    );
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("answer_version_conflict_confirm", { allow: false }));
    expect(confirmMock.mock.calls[0][0]).toBe(
      "Another Roblox version is open (LIVE:version-a, zc:v). This account opens on the regular Roblox install. Open it anyway?"
    );
  });

  it("stops listening when it unmounts", async () => {
    const view = await mount();
    view.unmount();
    await waitFor(() => expect(unlistenMock).toHaveBeenCalled());
  });
});
