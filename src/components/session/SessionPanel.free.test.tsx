import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// A build grátis (13/11/2026): Make Friends e Follow a user em lote são PRO
// (`batch_actions`); o progresso deles no Painel de Sessão não existe.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));

import { SessionPanel } from "./SessionPanel";
import { makeAccount, renderWithStore } from "../../test-utils/renderWithStore";
import { resetPromptMocks } from "../../test-utils/promptMocks";
import { resetTauriMocks, setInvokeMap } from "../../test-utils/tauriMocks";

const ACCOUNTS = [makeAccount({ UserID: 1, Username: "alpha" }), makeAccount({ UserID: 2, Username: "bravo" })];

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  setInvokeMap({ get_nexus_accounts: [] });
});
afterEach(cleanup);

describe("Session panel in the free build — batch actions", () => {
  it("has no Make Friends or Follow progress, even with a state lying around", () => {
    renderWithStore(<SessionPanel />, {
      accounts: ACCOUNTS,
      friendLinkState: {
        active: true,
        phase: "linking",
        processed: 1,
        total: 2,
        mode: "mesh",
        mainUserId: null,
        accounts: [
          { userId: 1, state: "processing", error: null },
          { userId: 2, state: "pending", error: null },
        ],
      },
      followUserState: {
        active: true,
        processed: 1,
        total: 2,
        targetUserId: 9999,
        targetName: "starplayer",
        accounts: [{ userId: 1, state: "followed", error: null }],
      },
    });
    expect(screen.queryByTestId("friend-link-panel")).toBeNull();
    expect(screen.queryByTestId("follow-user-panel")).toBeNull();
  });
});
