/**
 * B01 contract: the confirmation shown before a cookie / password / user:pass
 * goes to the clipboard (`useCopyCredentialWarning`) and its opt-out
 * (`General.WarnOnCopyCredential`). Nothing reaches the backend: every
 * command is a mock.
 * See docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../../hooks/usePrompt", async () => (await import("../../../test-utils/promptMocks")).promptModuleMock());

import { useCopyCredentialWarning, type CopyCredentialKind } from "../../../hooks/useCopyCredentialWarning";
import { defaultSettings, makePlatformCapabilities, setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";
import { confirmWithOptOutMock, promptAnswers, resetPromptMocks } from "../../../test-utils/promptMocks";
import { SECRET_CLEAR_SECONDS } from "../../../utils/copySecret";

function ask(kind: CopyCredentialKind, count: number) {
  const { result } = renderHook(() => useCopyCredentialWarning());
  return result.current(kind, count);
}

const message = () => String(confirmWithOptOutMock.mock.calls[0][0]);
const options = () => confirmWithOptOutMock.mock.calls[0][1] as Record<string, unknown>;

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  setInvokeHandler(() => undefined);
  promptAnswers.confirmWithOptOut = { confirmed: true, dontShowAgain: false };
});
afterEach(cleanup);

describe("useCopyCredentialWarning — when it asks", () => {
  it("does not ask for zero accounts", async () => {
    setStore({});
    expect(await ask("cookie", 0)).toBe(true);
    expect(confirmWithOptOutMock).not.toHaveBeenCalled();
  });

  it("asks by default (setting absent or `true`) and passes the answer through", async () => {
    setStore({});
    expect(await ask("cookie", 1)).toBe(true);
    expect(confirmWithOptOutMock).toHaveBeenCalledTimes(1);

    resetPromptMocks();
    promptAnswers.confirmWithOptOut = { confirmed: false, dontShowAgain: false };
    const settings = defaultSettings();
    settings.General.WarnOnCopyCredential = "true";
    setStore({ settings });
    expect(await ask("password", 2)).toBe(false);
  });

  it("is skipped only when General.WarnOnCopyCredential is exactly `false`", async () => {
    const settings = defaultSettings();
    settings.General.WarnOnCopyCredential = "false";
    setStore({ settings });
    expect(await ask("cookie", 5)).toBe(true);
    expect(confirmWithOptOutMock).not.toHaveBeenCalled();
  });
});

describe("useCopyCredentialWarning — the message", () => {
  it("is a destructive confirmation with fixed button labels and an opt-out", async () => {
    setStore({});
    await ask("cookie", 1);
    expect(options()).toEqual({
      destructive: true,
      confirmLabel: "Copy Anyway",
      optOutLabel: "Don't show this warning again", cancelLabel: "Cancel",
    });
  });

  it.each([
    ["cookie", 1, [".ROBLOSECURITY cookie of 1 account", "whole session"]],
    ["cookie", 3, [".ROBLOSECURITY cookie of 3 accounts", "Each cookie"]],
    ["password", 1, ["password of 1 account", "sign in as that account on roblox.com"]],
    ["password", 4, ["passwords of 4 accounts"]],
    ["userpass", 1, ["username and password of 1 account"]],
    ["userpass", 2, ["username and password of 2 accounts"]],
    ["userpasscookie", 1, ["username, password and .ROBLOSECURITY cookie of 1 account"]],
    ["userpasscookie", 7, ["username, password and .ROBLOSECURITY cookie of 7 accounts"]],
  ] as const)("%s x %s says how many accounts go to the clipboard", async (kind, count, fragments) => {
    setStore({});
    await ask(kind, count);
    for (const fragment of fragments) expect(message()).toContain(fragment);
  });

  it("on Windows it says the copy is cleared after N seconds and stays out of Win+V", async () => {
    setStore({ platformCapabilities: makePlatformCapabilities({ os: "windows" }) });
    await ask("cookie", 1);
    expect(SECRET_CLEAR_SECONDS).toBe(30);
    expect(message()).toContain("Cleared from the clipboard in 30 s, and kept out of the Win+V history.");
  });

  it("elsewhere it says the clipboard stays readable until something else is copied", async () => {
    setStore({ platformCapabilities: makePlatformCapabilities({ os: "macos" }) });
    await ask("cookie", 1);
    expect(message()).toContain("until you copy something else");
    expect(message()).not.toContain("Win+V");
  });

  it("never contains a credential value (it only counts accounts)", async () => {
    setStore({});
    await ask("userpasscookie", 2);
    expect(message()).not.toMatch(/_\|WARNING/);
  });
});

describe("useCopyCredentialWarning — the opt-out", () => {
  it("`Don't show again` writes General.WarnOnCopyCredential=false, reloads the settings and toasts", async () => {
    promptAnswers.confirmWithOptOut = { confirmed: true, dontShowAgain: true };
    const store = setStore({});
    expect(await ask("cookie", 1)).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith("update_setting", { section: "General", key: "WarnOnCopyCredential", value: "false" });
    expect(store.reloadSettings).toHaveBeenCalledTimes(1);
    expect(store.addToast).toHaveBeenCalledWith("Credential copy warning disabled", "info");
  });

  it("without the opt-out nothing is written", async () => {
    const store = setStore({});
    await ask("cookie", 1);
    expect(invokeMock).not.toHaveBeenCalled();
    expect(store.reloadSettings).not.toHaveBeenCalled();
  });

  it("a failing settings write does not break the copy answer", async () => {
    promptAnswers.confirmWithOptOut = { confirmed: true, dontShowAgain: true };
    setInvokeHandler((cmd) => {
      if (cmd === "update_setting") throw "ini is locked";
      return undefined;
    });
    setStore({});
    expect(await ask("cookie", 1)).toBe(true);
  });
});
