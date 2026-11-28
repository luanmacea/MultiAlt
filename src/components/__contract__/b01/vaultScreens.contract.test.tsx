/**
 * B01 contract: the screens that guard the account file — the unlock screen
 * (boot and inactivity lock), the lock overlay, the key-file banner and the
 * encryption setup screen. They talk to the store, never to the backend
 * directly (the store actions `unlock`, `unlockApp` and `applyEncryptionMethod`
 * are the contract); the only direct commands are `remembered_unlock_state`
 * and the window controls. Nothing reaches the backend: every command is a mock.
 * See docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/window", async () => (await import("../../../test-utils/tauriMocks")).tauriWindowMock());

import { PasswordScreen } from "../../layout/PasswordScreen";
import { LockOverlay } from "../../layout/LockOverlay";
import { VaultKeyBanner } from "../../layout/VaultKeyBanner";
import { EncryptionSetupScreen } from "../../layout/EncryptionSetupScreen";
import { defaultSettings, setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";
import type { StoreValue } from "../../../store";

/** The WebGL backgrounds need a GL context; the "waves" style does not. */
function wavesSettings() {
  const settings = defaultSettings();
  settings.General.RestrictedBackgroundStyle = "waves";
  return settings;
}

const passwordBox = () => screen.getByLabelText("Password") as HTMLInputElement;
const commands = () => invokeMock.mock.calls.map((c) => c[0]);

beforeEach(() => {
  resetTauriMocks();
  setInvokeHandler(() => undefined);
});
afterEach(cleanup);

describe("PasswordScreen — boot unlock", () => {
  function renderUnlock(overrides: Partial<StoreValue> = {}) {
    const store = setStore({ settings: wavesSettings(), ...overrides });
    render(<PasswordScreen />);
    return store;
  }

  it("asks for the password in a masked field and keeps Continue disabled while it is empty", async () => {
    renderUnlock();
    expect(screen.getByText("Restricted Access")).toBeInTheDocument();
    expect(screen.getByText("Type your password to unlock")).toBeInTheDocument();
    expect(passwordBox()).toHaveAttribute("type", "password");
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    await userEvent.type(passwordBox(), "x");
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
  });

  it("unlocks with the password EXACTLY as typed (no trimming) and no remember period by default", async () => {
    const store = renderUnlock();
    await userEvent.type(passwordBox(), " p w ");
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(store.unlock).toHaveBeenCalledTimes(1);
    expect(store.unlock).toHaveBeenCalledWith(" p w ", undefined);
  });

  it("Enter submits; Enter on an empty field does not", async () => {
    const store = renderUnlock();
    passwordBox().focus();
    await userEvent.keyboard("{Enter}");
    expect(store.unlock).not.toHaveBeenCalled();
    await userEvent.type(passwordBox(), "secret{Enter}");
    expect(store.unlock).toHaveBeenCalledWith("secret", undefined);
  });

  it("asks the backend (no arguments) whether the system can remember the password", async () => {
    setInvokeHandler((cmd) => (cmd === "remembered_unlock_state" ? { supported: true, active: false, defaultHours: 12 } : undefined));
    const store = renderUnlock();
    const box = await screen.findByRole("checkbox", { name: "Keep me signed in for 12 hours on this computer" });
    expect(invokeMock.mock.calls.find((c) => c[0] === "remembered_unlock_state")).toEqual(["remembered_unlock_state"]);
    expect(box).not.toBeChecked();
    await userEvent.click(box);
    await userEvent.type(passwordBox(), "secret{Enter}");
    expect(store.unlock).toHaveBeenCalledWith("secret", 12);
  });

  it("starts unticked even when a remembered password exists (it did not work, or the screen would not show)", async () => {
    setInvokeHandler((cmd) => (cmd === "remembered_unlock_state" ? { supported: true, active: true, defaultHours: 24 } : undefined));
    renderUnlock();
    expect(await screen.findByRole("checkbox")).not.toBeChecked();
  });

  it("offers no checkbox where the system cannot protect the password, or when the query fails", async () => {
    setInvokeHandler((cmd) => (cmd === "remembered_unlock_state" ? { supported: false, active: false, defaultHours: 24 } : undefined));
    renderUnlock();
    await waitFor(() => expect(commands()).toContain("remembered_unlock_state"));
    expect(screen.queryByRole("checkbox")).toBeNull();

    cleanup();
    resetTauriMocks();
    setInvokeHandler((cmd) => {
      if (cmd === "remembered_unlock_state") throw "boom";
      return undefined;
    });
    const store = renderUnlock();
    await userEvent.type(passwordBox(), "secret{Enter}");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(store.unlock).toHaveBeenCalledWith("secret", undefined);
  });

  it("shows the store's unlock error as an alert and marks the field invalid; the typed text stays", async () => {
    renderUnlock({ error: "Wrong password" });
    expect(screen.getByRole("alert")).toHaveTextContent("Wrong password");
    expect(passwordBox()).toHaveAttribute("aria-invalid", "true");
    await userEvent.type(passwordBox(), "again");
    expect(passwordBox().value).toBe("again");
  });

  it("shows progress and disables Continue while the store is unlocking", () => {
    renderUnlock({ unlocking: true });
    expect(screen.getByRole("button", { name: "Unlocking..." })).toBeDisabled();
  });

  it("never sends the password anywhere but the store action", async () => {
    setInvokeHandler((cmd) => (cmd === "remembered_unlock_state" ? { supported: true, active: false, defaultHours: 24 } : undefined));
    renderUnlock();
    await userEvent.type(passwordBox(), "very-secret{Enter}");
    expect(JSON.stringify(invokeMock.mock.calls)).not.toContain("very-secret");
  });
});

describe("PasswordScreen — lock mode (inactivity)", () => {
  function renderLock(unlockApp: StoreValue["unlockApp"] = vi.fn(async () => null)) {
    const store = setStore({ settings: wavesSettings(), unlockApp });
    render(<PasswordScreen mode="lock" />);
    return store;
  }

  it("says the app is locked, only verifies the password, and has no remember box or remembered-state query", async () => {
    const store = renderLock();
    expect(screen.getByText("MultiAlt is locked")).toBeInTheDocument();
    expect(screen.getByText(/everything you started keeps running/)).toBeInTheDocument();
    await userEvent.type(passwordBox(), "pw{Enter}");
    expect(store.unlockApp).toHaveBeenCalledWith("pw");
    expect(store.unlock).not.toHaveBeenCalled();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(commands()).not.toContain("remembered_unlock_state");
  });

  it("a successful verification empties the field", async () => {
    renderLock();
    await userEvent.type(passwordBox(), "pw{Enter}");
    await waitFor(() => expect(passwordBox().value).toBe(""));
  });

  it.each([
    ["Wrong password. 3 tries left", "Wrong password."],
    ["Wait 12 seconds before trying again", "Too many wrong passwords. Wait 12 seconds and try again."],
    ["Something else broke", "Something else broke"],
  ])("the backend error %j is shown as %j and the field keeps its text", async (backendError, shown) => {
    renderLock(vi.fn(async () => backendError));
    await userEvent.type(passwordBox(), "nope{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(shown);
    expect(passwordBox().value).toBe("nope");
  });

  // Bug de 20/11/2026: a espera era um texto parado ("Wait 1 seconds").
  it("counts the wait down second by second, singular at 1, and clears it at 0", async () => {
    vi.useFakeTimers();
    try {
      const unlockApp = vi.fn(async () => "Too many wrong passwords. Wait 3 seconds and try again.");
      renderLock(unlockApp);
      fireEvent.change(passwordBox(), { target: { value: "nope" } });
      await act(async () => {
        fireEvent.submit(passwordBox().closest("form")!);
      });
      expect(screen.getByRole("alert")).toHaveTextContent("Wait 3 seconds and try again.");
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByRole("alert")).toHaveTextContent("Wait 2 seconds and try again.");
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByRole("alert")).toHaveTextContent("Wait 1 second and try again.");
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.queryByRole("alert")).toBeNull();
      // A espera é só aviso: quem recusa é o backend, e o botão segue ativo.
      expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a second submit while the first is still being checked", async () => {
    let release: (v: string | null) => void = () => {};
    const unlockApp = vi.fn(() => new Promise<string | null>((r) => (release = r)));
    renderLock(unlockApp);
    await userEvent.type(passwordBox(), "pw{Enter}");
    await userEvent.keyboard("{Enter}");
    expect(unlockApp).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Unlocking..." })).toBeDisabled();
    release(null);
  });
});

describe("LockOverlay", () => {
  it("is a modal dialog named `MultiAlt is locked` holding the lock-mode password screen", () => {
    setStore({ settings: wavesSettings(), appLocked: true });
    render(<LockOverlay />);
    const dialog = screen.getByRole("dialog", { name: "MultiAlt is locked" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toContainElement(passwordBox());
  });

  it("keys typed while it is open never reach the window-level shortcuts", async () => {
    setStore({ settings: wavesSettings(), appLocked: true });
    const behind = vi.fn();
    window.addEventListener("keydown", behind);
    try {
      render(<LockOverlay />);
      await userEvent.type(passwordBox(), "a{Escape}");
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(behind).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", behind);
    }
  });
});

describe("VaultKeyBanner", () => {
  const PATH = "C:\\data\\AccountData.key";

  function banner(warning: StoreValue["vaultKeyWarning"]) {
    setStore({ vaultKeyWarning: warning });
    render(<VaultKeyBanner />);
  }

  it("draws nothing without a warning", () => {
    banner(null);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["writeFailedTransient", "warn", /try again on the next change/i],
    ["weakWrapper", "warn", /without Windows protection/i],
    ["syncUnconfirmed", "warn", /did not confirm the write/i],
    ["migrationFailed", "danger", /still plain text/i],
    ["writeFailed", "danger", /may not open after you close it/i],
  ] as const)("%s is a %s alert that names the file", (code, tone, text) => {
    banner({ code, path: PATH });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveAttribute("data-tone", tone);
    expect(alert).toHaveTextContent(PATH);
    expect(alert).toHaveTextContent(text);
  });

  it("any unknown code falls back to the serious `could not be written` text", () => {
    banner({ code: "somethingNew" as never, path: PATH });
    expect(screen.getByRole("alert")).toHaveAttribute("data-tone", "danger");
    expect(screen.getByRole("alert")).toHaveTextContent(/could not be written/i);
  });

  it("the serious texts point at Change account protection; the file-not-written one says a backup alone does not fix it", () => {
    banner({ code: "writeFailed", path: PATH });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/Change account protection/);
    expect(alert).toHaveTextContent(/a backup alone does not fix this/i);
    cleanup();
    banner({ code: "migrationFailed", path: "C:\\data\\AccountData.json" });
    expect(screen.getByRole("alert")).toHaveTextContent(/Nothing was lost/);
  });

  it("shows the technical detail next to the message when there is one", () => {
    banner({ code: "writeFailed", path: PATH, detail: "access denied by the OS" });
    expect(screen.getByRole("alert")).toHaveTextContent("access denied by the OS");
  });
});

describe("EncryptionSetupScreen", () => {
  function renderSetup(overrides: Partial<StoreValue> = {}) {
    const store = setStore({ encryptionSetupMode: "firstRun", ...overrides });
    render(<EncryptionSetupScreen />);
    return store;
  }

  const newPassword = () => screen.getByLabelText("Choose a password");
  const confirmPassword = () => screen.getByLabelText("Type the password again");
  const applyButton = () => screen.getByRole("button", { name: /^(Continue|Apply Encryption|Applying encryption\.\.\.)$/ });
  const choice = (name: RegExp) => screen.getByRole("button", { name });

  it("first run: password method preselected, mandatory (no Cancel), button says Continue", () => {
    renderSetup();
    expect(screen.getByText("Protect your accounts")).toBeInTheDocument();
    expect(choice(/Password lock/)).toHaveAttribute("aria-pressed", "true");
    expect(choice(/No Password/)).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(applyButton()).toHaveTextContent("Continue");
    expect(newPassword()).toHaveAttribute("type", "password");
    expect(confirmPassword()).toHaveAttribute("type", "password");
  });

  it.each([
    [true, "In use now: password lock", /Password lock/],
    [false, "Current method: Device Key (no password)", /No Password/],
  ])("from Settings with accountsEncrypted=%s: shows the current method and preselects it", (encrypted, label, selected) => {
    renderSetup({ encryptionSetupMode: "settings", accountsEncrypted: encrypted });
    expect(screen.getByText("Change account protection")).toBeInTheDocument();
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(choice(selected)).toHaveAttribute("aria-pressed", "true");
    expect(applyButton()).toHaveTextContent("Apply Encryption");
  });

  it("from Settings, Cancel and Escape call closeEncryptionSetup; on first run Escape does nothing", async () => {
    const store = renderSetup({ encryptionSetupMode: "settings", accountsEncrypted: true });
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.keyboard("{Escape}");
    expect(store.closeEncryptionSetup).toHaveBeenCalledTimes(2);
    cleanup();
    const first = renderSetup();
    await userEvent.keyboard("{Escape}");
    expect(first.closeEncryptionSetup).not.toHaveBeenCalled();
  });

  it.each([
    ["", "", "Type a password first"],
    ["        ", "        ", "Type a password first"],
    ["short", "short", "The password needs 8 characters or more"],
    ["abcdefg ", "abcdefg ", "The password needs 8 characters or more"],
    ["longenough1", "longenough2", "The two passwords are different"],
  ])("password %j / confirmation %j is refused with %j and nothing is applied", async (pw, confirm, message) => {
    const store = renderSetup();
    if (pw) await userEvent.type(newPassword(), pw);
    if (confirm) await userEvent.type(confirmPassword(), confirm);
    await userEvent.click(applyButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(store.applyEncryptionMethod).not.toHaveBeenCalled();
  });

  it("a valid password is applied once with ('password', password); Enter on the confirmation does the same", async () => {
    const store = renderSetup();
    await userEvent.type(newPassword(), "longenough1");
    await userEvent.type(confirmPassword(), "longenough1");
    await userEvent.click(applyButton());
    expect(store.applyEncryptionMethod).toHaveBeenCalledTimes(1);
    expect(store.applyEncryptionMethod).toHaveBeenCalledWith("password", "longenough1");

    cleanup();
    const second = renderSetup();
    await userEvent.type(newPassword(), "another-pass1");
    await userEvent.type(confirmPassword(), "another-pass1{Enter}");
    expect(second.applyEncryptionMethod).toHaveBeenCalledWith("password", "another-pass1");
  });

  it("the password is validated trimmed but sent as typed (surrounding spaces included)", async () => {
    const store = renderSetup();
    await userEvent.type(newPassword(), " spaced-pass ");
    await userEvent.type(confirmPassword(), " spaced-pass ");
    await userEvent.click(applyButton());
    expect(store.applyEncryptionMethod).toHaveBeenCalledWith("password", " spaced-pass ");
  });

  it("the device-key method needs no password and sends none, even if one was typed before switching", async () => {
    const store = renderSetup();
    await userEvent.type(newPassword(), "longenough1");
    await userEvent.click(choice(/No Password/));
    expect(screen.queryByLabelText("Choose a password")).toBeNull();
    expect(screen.getByText(/the key sits in a file next to AccountData\.json/i)).toBeInTheDocument();
    await userEvent.click(applyButton());
    expect(store.applyEncryptionMethod).toHaveBeenCalledWith("default", undefined);
  });

  it("the device-key text states the real limit: a leaked backup is NOT protected", async () => {
    renderSetup();
    await userEvent.click(choice(/No Password/));
    expect(screen.getByText(/does not protect a leaked backup/i)).toHaveTextContent(/backup zip has to carry the key/i);
    expect(choice(/No Password/)).toHaveTextContent(/encrypted with a key stored on this device/i);
  });

  it("shows the local validation error first, otherwise the store's error", async () => {
    renderSetup({ encryptionSetupError: "Could not re-encrypt AccountData.json" });
    expect(screen.getByRole("alert")).toHaveTextContent("Could not re-encrypt AccountData.json");
    await userEvent.click(applyButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("Type a password first");
  });

  it("a rejected apply is swallowed by the screen (the store shows the error); the button follows `applyingEncryption`", async () => {
    const store = renderSetup({ applyEncryptionMethod: vi.fn(async () => Promise.reject(new Error("nope"))) });
    await userEvent.type(newPassword(), "longenough1");
    await userEvent.type(confirmPassword(), "longenough1");
    await userEvent.click(applyButton());
    expect(store.applyEncryptionMethod).toHaveBeenCalledTimes(1);

    cleanup();
    renderSetup({ applyingEncryption: true });
    expect(screen.getByRole("button", { name: "Applying encryption..." })).toBeDisabled();
  });

  it("has the window controls pill (the window has no frame on this screen)", () => {
    renderSetup();
    expect(screen.getByRole("button", { name: "Minimize" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });
});
