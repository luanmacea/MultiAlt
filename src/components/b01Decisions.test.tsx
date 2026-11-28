/**
 * Decisões da reescrita do B01 no front (spec do B01, "Decisões (17/11/2026)",
 * DF1–DF15). Cada teste falhava com o comportamento de antes. Nada chega ao
 * backend: todo comando é dublê.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../store", async () => (await import("../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/window", async () => (await import("../test-utils/tauriMocks")).tauriWindowMock());
vi.mock("../hooks/usePrompt", async () => (await import("../test-utils/promptMocks")).promptModuleMock());

import { parseImportLine } from "../utils/cookies";
import { quickAddAccount, type QuickAddStore } from "../utils/quickAdd";
import { useCopyCredentialWarning } from "../hooks/useCopyCredentialWarning";
import { AccountUtilsDialog } from "./dialogs/AccountUtilsDialog";
import { PasswordScreen } from "./layout/PasswordScreen";
import { EncryptionSetupScreen } from "./layout/EncryptionSetupScreen";
import { defaultSettings, makeAccount, setStore } from "../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../test-utils/tauriMocks";
import { promptAnswers, resetPromptMocks } from "../test-utils/promptMocks";

const COOKIE =
  "_|WARNING:-DO-NOT-SHARE-THIS.--Sharing-this-will-allow-someone-to-log-in-as-you-and-to-steal-your-ROBUX-and-items.|TOKEN99";

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  setInvokeHandler(() => undefined);
});
afterEach(cleanup);

describe("DF2 — cookie copied from an HTTP header or JSON", () => {
  it("`Cookie: .ROBLOSECURITY=<cookie>` is a cookie, never a username and password", () => {
    expect(parseImportLine(`Cookie: .ROBLOSECURITY=${COOKIE}`)).toEqual({
      kind: "cookie",
      username: "",
      password: "",
      cookie: COOKIE,
    });
  });

  it("quotes and a `;` at the end are not part of the cookie", () => {
    expect(parseImportLine(`"${COOKIE}";`).cookie).toBe(COOKIE);
    expect(parseImportLine(`alt:pw:${COOKIE};`)).toEqual({ kind: "cookie", username: "alt", password: "pw", cookie: COOKIE });
  });
});

describe("DF3 — Quick Add of a name already in the list", () => {
  it("does not send an empty-cookie add_account and says the account is already there", async () => {
    setInvokeHandler((cmd) => (cmd === "lookup_user" ? { id: 77, name: "Saved" } : undefined));
    const store = {
      addAccountByCookie: vi.fn(async () => {}),
      loadAccounts: vi.fn(async () => {}),
      addToast: vi.fn(),
      accounts: [{ UserID: 77 }],
    } satisfies QuickAddStore;
    await quickAddAccount("Saved", store);
    expect(invokeMock.mock.calls.map((c) => c[0])).toEqual(["lookup_user"]);
    expect(store.addToast).toHaveBeenCalledWith("Saved is already in the list", "info");
  });
});

describe("DF8 — cancelling the copy warning never turns it off", () => {
  it("`Don't show again` ticked with Cancel writes nothing", async () => {
    promptAnswers.confirmWithOptOut = { confirmed: false, dontShowAgain: true };
    const store = setStore({});
    const { result } = renderHook(() => useCopyCredentialWarning());
    expect(await result.current("cookie", 1)).toBe(false);
    expect(invokeMock).not.toHaveBeenCalled();
    expect(store.reloadSettings).not.toHaveBeenCalled();
  });
});

describe("DF10 — password fields say what they hold", () => {
  it("the unlock field is the current password; the setup fields are new passwords", () => {
    const settings = defaultSettings();
    settings.General.RestrictedBackgroundStyle = "waves";
    setStore({ settings });
    render(<PasswordScreen />);
    expect(screen.getByLabelText("Password")).toHaveAttribute("autocomplete", "current-password");
    cleanup();
    setStore({ encryptionSetupMode: "firstRun" });
    render(<EncryptionSetupScreen />);
    expect(screen.getByLabelText("Choose a password")).toHaveAttribute("autocomplete", "new-password");
    expect(screen.getByLabelText("Type the password again")).toHaveAttribute("autocomplete", "new-password");
  });
});

describe("DF1 — changing the password from Account Utilities", () => {
  const account = makeAccount({ UserID: 42, Username: "ann", HasCookie: true, HasPassword: true });

  function open() {
    setInvokeHandler((cmd) => (cmd === "get_account_email_verified" ? true : undefined));
    const store = setStore({ accounts: [account], selectedIds: new Set([42]), selectedAccounts: [account] });
    render(<AccountUtilsDialog open onClose={() => {}} />);
    return store;
  }

  async function changePassword(current: string, next: string) {
    await userEvent.click(screen.getByRole("tab", { name: "Security" }));
    if (current) await userEvent.type(screen.getByPlaceholderText("Current Password"), current);
    if (next) await userEvent.type(screen.getByPlaceholderText("New Password"), next);
    await userEvent.click(screen.getByRole("button", { name: "Change Password" }));
  }

  it("a new password made only of spaces is refused before the confirmation and nothing is sent", async () => {
    promptAnswers.confirm = true;
    const store = open();
    await changePassword("old-pass", "   ");
    expect(invokeMock.mock.calls.map((c) => c[0])).not.toContain("change_password");
    expect(store.addToast).toHaveBeenCalledWith(expect.any(String), "warn");
  });

  it("a missing field says so instead of doing nothing in silence", async () => {
    const store = open();
    await changePassword("", "new-pass-1");
    expect(invokeMock.mock.calls.map((c) => c[0])).not.toContain("change_password");
    expect(store.addToast).toHaveBeenCalledWith(expect.any(String), "warn");
  });

  it("the new password still goes as typed (not trimmed)", async () => {
    promptAnswers.confirm = true;
    open();
    await changePassword("old-pass", " new pass ");
    expect(invokeMock).toHaveBeenCalledWith("change_password", {
      userId: 42,
      currentPassword: "old-pass",
      newPassword: " new pass ",
    });
  });
});
