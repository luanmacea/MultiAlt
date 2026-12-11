import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { AccountLaunchOverrides } from "./AccountLaunchOverrides";
import { makeAccount, setStore } from "../../test-utils/renderWithStore";
import type { Account } from "../../types";
import { resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

/**
 * FastFlags por conta (13/11/2026): a linha "FastFlags" do painel de exceções
 * escolhe Global / Off / Custom; Custom abre um editor de JSON com a lista do
 * Roblox e o aviso das chaves que ele ignora.
 */
function renderSection(fields: Record<string, string>) {
  const account = makeAccount({ UserID: 7, Fields: { ClientOverridesEnabled: "true", ...fields } });
  const store = setStore({ accounts: [account], selectedAccounts: [account] });
  render(<AccountLaunchOverrides account={account} />);
  return store;
}

function lastSaved(store: ReturnType<typeof setStore>): Account {
  const calls = (store.updateAccount as unknown as { mock: { calls: [Account][] } }).mock.calls;
  return calls[calls.length - 1][0];
}

async function pickMode(label: string) {
  await userEvent.click(screen.getByRole("button", { name: "FastFlags" }));
  await userEvent.click(screen.getByRole("button", { name: label }));
}

beforeEach(() => {
  vi.clearAllMocks();
  resetTauriMocks();
});

afterEach(cleanup);

describe("AccountLaunchOverrides › FastFlags", () => {
  it("follows the global profile by default, with no editor", () => {
    renderSection({});
    expect(screen.getByRole("button", { name: "FastFlags" })).toHaveTextContent("Global");
    expect(screen.queryByLabelText("This account's fast flags JSON")).not.toBeInTheDocument();
  });

  it("Off saves the mode and says the person's own keys stay", async () => {
    const store = renderSection({});
    await pickMode("Off");
    expect(lastSaved(store).Fields.ClientOverrideFastFlagsMode).toBe("off");
    expect(screen.getByText(/opens without the FastFlags MultiAlt writes/)).toBeInTheDocument();
    expect(screen.queryByLabelText("This account's fast flags JSON")).not.toBeInTheDocument();
  });

  it("Custom opens the editor and saves the JSON when leaving the field", async () => {
    const store = renderSection({});
    await pickMode("Custom");
    expect(lastSaved(store).Fields.ClientOverrideFastFlagsMode).toBe("custom");

    const editor = screen.getByLabelText("This account's fast flags JSON");
    await userEvent.click(editor);
    await userEvent.paste('{"FFlagDebugSkyGray": "True"}');
    await userEvent.tab();
    expect(lastSaved(store).Fields.ClientOverrideFastFlags).toBe('{"FFlagDebugSkyGray": "True"}');
    // Os outros campos da exceção não são levados embora.
    expect(lastSaved(store).Fields.ClientOverridesEnabled).toBe("true");
  });

  it("shows a JSON error while typing, without blocking anything", async () => {
    renderSection({ ClientOverrideFastFlagsMode: "custom" });
    const editor = screen.getByLabelText("This account's fast flags JSON");
    await userEvent.click(editor);
    await userEvent.paste("[1, 2]");
    expect(screen.getByText("The allowed FastFlags JSON has to be an object")).toBeInTheDocument();
  });

  it("saves JSON with a broken entry and says which entries are kept and which are dropped", async () => {
    setInvokeHandler((cmd) =>
      cmd === "preview_fast_flags"
        ? {
            accepted: ["FFlagDebugSkyGray"],
            dropped: [{ name: "FIntDebugForceMSAASamples", reason: "invalidValue" }],
            duplicates: [],
            fatal: null,
          }
        : undefined
    );
    const store = renderSection({ ClientOverrideFastFlagsMode: "custom" });
    const editor = screen.getByLabelText("This account's fast flags JSON");
    await userEvent.click(editor);
    await userEvent.paste('{"FFlagDebugSkyGray": "True", "FIntDebugForceMSAASamples": tru}');
    await userEvent.tab();
    // Not blocked: a broken entry only costs that entry.
    expect(lastSaved(store).Fields.ClientOverrideFastFlags).toBe(
      '{"FFlagDebugSkyGray": "True", "FIntDebugForceMSAASamples": tru}'
    );
    expect(screen.getByText(/The allowed FastFlags JSON is not valid/)).toBeInTheDocument();
    expect(await screen.findByText("These entries will be kept: FFlagDebugSkyGray")).toBeInTheDocument();
    expect(
      screen.getByText("These entries will be dropped: FIntDebugForceMSAASamples (its value is not a string, number or true/false)")
    ).toBeInTheDocument();
  });

  it("warns about keys Roblox ignores, like the global editor", () => {
    renderSection({
      ClientOverrideFastFlagsMode: "custom",
      ClientOverrideFastFlags: '{"FFlagDebugSkyGray": "True", "DFIntTaskSchedulerTargetFps": 30}',
    });
    expect(screen.getByText(/Roblox ignores these, so they are left out at launch/)).toHaveTextContent(
      "DFIntTaskSchedulerTargetFps"
    );
    expect(screen.getByText("FFlagDebugSkyGray")).toBeInTheDocument();
  });

  it("going back to Global keeps the JSON for later", async () => {
    const store = renderSection({
      ClientOverrideFastFlagsMode: "custom",
      ClientOverrideFastFlags: '{"FFlagDebugSkyGray": "True"}',
    });
    await pickMode("Global");
    const saved = lastSaved(store).Fields;
    expect("ClientOverrideFastFlagsMode" in saved).toBe(false);
    expect(saved.ClientOverrideFastFlags).toBe('{"FFlagDebugSkyGray": "True"}');
  });
});
