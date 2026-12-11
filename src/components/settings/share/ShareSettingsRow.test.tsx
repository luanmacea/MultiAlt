import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());

import { ShareSettingsRow } from "./ShareSettingsRow";
import { setStore, storeRef } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";
import i18n from "../../../i18n";

// Código de configurações (06/12/2026): o backend é o único que lê o código.

const PREVIEW = {
  changes: [
    { section: "General", key: "AccountJoinDelay", before: "8", after: "12" },
    { section: "Afk", key: "Mode", before: "key", after: "click" },
  ],
  skipped: [
    { key: "General.Cookie", reason: "unknown" },
    { key: "Optimization.FollowFocus", reason: "pro" },
  ],
};

function calls(cmd: string) {
  return invokeMock.mock.calls.filter((c) => c[0] === cmd);
}

function backend(over: Record<string, (args: Record<string, unknown> | undefined) => unknown> = {}) {
  setInvokeHandler((cmd, args) => {
    if (over[cmd]) return over[cmd](args);
    if (cmd === "export_settings_code") return "MACFG1:mine";
    if (cmd === "preview_settings_code") return PREVIEW;
    if (cmd === "apply_settings_code") return ["General.AccountJoinDelay", "Afk.Mode"];
    return null;
  });
}

async function pasteAndCheck(text: string) {
  await userEvent.click(screen.getByRole("button", { name: "Paste a code" }));
  fireEvent.change(screen.getByLabelText("Settings code to use"), { target: { value: text } });
  await userEvent.click(screen.getByRole("button", { name: "Check code" }));
}

beforeEach(async () => {
  resetTauriMocks();
  await i18n.changeLanguage("en");
  setStore({});
  Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn(async () => {}) }, configurable: true });
  backend();
});
afterEach(cleanup);

describe("ShareSettingsRow", () => {
  it("copy_puts_the_backend_code_on_the_clipboard", async () => {
    render(<ShareSettingsRow />);
    await userEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith("MACFG1:mine"));
    expect(storeRef.current.addToast).toHaveBeenCalledWith("Settings code copied", "success");
  });

  it("paste_shows_preview_and_cancel_writes_nothing", async () => {
    render(<ShareSettingsRow />);
    await pasteAndCheck("MACFG1:theirs");
    const dialog = await screen.findByTestId("confirm-changes-dialog");
    expect(calls("preview_settings_code")[0][1]).toEqual({ code: "MACFG1:theirs" });
    expect(within(dialog).getByText("Delay between accounts")).toBeInTheDocument();
    // O que ficou de fora aparece, com o motivo.
    expect(within(dialog).getByTestId("share-skipped")).toHaveTextContent("General.Cookie");
    expect(within(dialog).getByTestId("share-skipped")).toHaveTextContent("not allowed");
    expect(within(dialog).getByTestId("share-skipped")).toHaveTextContent("PRO only");
    await userEvent.click(within(dialog).getByTestId("confirm-changes-cancel"));
    await waitFor(() => expect(screen.queryByTestId("confirm-changes-dialog")).not.toBeInTheDocument());
    expect(calls("apply_settings_code")).toHaveLength(0);
    expect(storeRef.current.updateSetting).not.toHaveBeenCalled();
  });

  it("apply_then_undo_restores_before_values", async () => {
    const onApplied = vi.fn();
    render(<ShareSettingsRow onApplied={onApplied} />);
    await pasteAndCheck("MACFG1:theirs");
    await userEvent.click(await screen.findByTestId("confirm-changes-apply"));
    await waitFor(() => expect(calls("apply_settings_code")).toHaveLength(1));
    expect(calls("apply_settings_code")[0][1]).toEqual({ code: "MACFG1:theirs" });
    await waitFor(() => expect(storeRef.current.reloadSettings).toHaveBeenCalled());
    expect(onApplied).toHaveBeenCalled();
    const toasts = vi.mocked(storeRef.current.addToast).mock.calls;
    const [message, tone, options] = toasts[toasts.length - 1];
    expect(message).toBe("Settings code applied");
    expect(tone).toBe("success");
    expect(options?.action?.label).toBe("Undo");

    options!.action!.run();
    await waitFor(() => expect(storeRef.current.updateSetting).toHaveBeenCalledTimes(2));
    expect(vi.mocked(storeRef.current.updateSetting).mock.calls.map((c) => [...c])).toEqual([
      ["General", "AccountJoinDelay", "8"],
      ["Afk", "Mode", "key"],
    ]);
    await waitFor(() => expect(storeRef.current.addToast).toHaveBeenCalledWith("Settings restored", "success"));
  });

  it("a_non_code_paste_shows_the_backend_error_and_no_dialog", async () => {
    backend({
      preview_settings_code: () => {
        throw "This is not a MultiAlt settings code.";
      },
    });
    render(<ShareSettingsRow />);
    await pasteAndCheck("hello there");
    expect(await screen.findByRole("alert")).toHaveTextContent("This is not a MultiAlt settings code.");
    expect(screen.queryByTestId("confirm-changes-dialog")).not.toBeInTheDocument();
    expect(calls("apply_settings_code")).toHaveLength(0);
  });

  it("a_code_over_the_cap_is_refused_without_calling_the_backend", async () => {
    render(<ShareSettingsRow />);
    await userEvent.click(screen.getByRole("button", { name: "Paste a code" }));
    const box = screen.getByLabelText("Settings code to use");
    expect(box).toHaveAttribute("maxLength", "16384");
    fireEvent.change(box, { target: { value: "MACFG1:" + "A".repeat(16_400) } });
    await userEvent.click(screen.getByRole("button", { name: "Check code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This code is too long.");
    expect(calls("preview_settings_code")).toHaveLength(0);
  });
});
