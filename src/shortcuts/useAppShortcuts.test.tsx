import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";

vi.mock("../store", async () => (await import("../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());

import { useAppShortcuts } from "./useAppShortcuts";
import { makeAccount, setStore, storeRef } from "../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../test-utils/tauriMocks";

function Host({ children }: { children?: React.ReactNode }) {
  useAppShortcuts();
  return <>{children}</>;
}

function press(code: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}, target: Window | Element = window, repeat = false) {
  fireEvent.keyDown(target, { code, key: code, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, altKey: !!mods.alt, repeat });
}

function calls(cmd: string) {
  return invokeMock.mock.calls.filter((c) => c[0] === cmd);
}

beforeEach(() => {
  resetTauriMocks();
  setInvokeHandler((cmd) => (cmd === "list_display_monitors" ? [{ index: 0 }] : cmd === "arrange_windows_grid" ? { arranged: 0, total: 0 } : null));
  setStore({});
});
afterEach(cleanup);

describe("useAppShortcuts", () => {
  it("ctrl_2_opens_session", () => {
    render(<Host />);
    press("Digit2", { ctrl: true });
    expect(storeRef.current.setActivePage).toHaveBeenCalledWith("session");
  });

  it("shortcuts_never_fire_from_a_text_field", () => {
    render(
      <Host>
        <input aria-label="field" />
        <textarea aria-label="area" />
        <div className="cm-editor">
          <div className="cm-content" tabIndex={0} data-testid="cm" />
        </div>
      </Host>
    );
    for (const el of [document.querySelector("input")!, document.querySelector("textarea")!, document.querySelector("[data-testid=cm]")!]) {
      (el as HTMLElement).focus();
      press("Digit2", { ctrl: true }, el);
    }
    expect(storeRef.current.setActivePage).not.toHaveBeenCalled();
  });

  it("ctrl_shift_a_opens_afk_and_never_calls_start_afk_mode", () => {
    render(<Host />);
    press("KeyA", { ctrl: true, shift: true });
    expect(storeRef.current.setActivePage).toHaveBeenCalledWith("afk");
    expect(invokeMock.mock.calls.some(([cmd]) => String(cmd).includes("afk"))).toBe(false);
  });

  it("no_shortcut_while_locked_or_modal_open", () => {
    setStore({ appLocked: true });
    const { unmount } = render(<Host />);
    press("Digit2", { ctrl: true });
    expect(storeRef.current.setActivePage).not.toHaveBeenCalled();
    unmount();

    setStore({});
    render(
      <Host>
        <div role="dialog" aria-modal="true" />
      </Host>
    );
    press("Digit2", { ctrl: true });
    expect(storeRef.current.setActivePage).not.toHaveBeenCalled();
  });

  it("a_held_key_fires_once", () => {
    render(<Host />);
    press("Digit2", { ctrl: true }, window, true);
    expect(storeRef.current.setActivePage).not.toHaveBeenCalled();
  });

  it("a_rebound_or_disabled_shortcut_follows_the_ini", () => {
    setStore({ settings: { Shortcuts: { "page.session": "Ctrl+Shift+S", "page.afk": "" } } });
    render(<Host />);
    press("Digit2", { ctrl: true });
    press("Digit4", { ctrl: true });
    expect(storeRef.current.setActivePage).not.toHaveBeenCalled();
    press("KeyS", { ctrl: true, shift: true });
    expect(storeRef.current.setActivePage).toHaveBeenCalledWith("session");
  });

  it("ctrl_g_opens_choose_game_only_with_a_selection", () => {
    render(<Host />);
    press("KeyG", { ctrl: true });
    expect(storeRef.current.setChooseGameOpen).not.toHaveBeenCalled();
    expect(storeRef.current.addToast).toHaveBeenCalled();
    cleanup();

    const account = makeAccount({ UserID: 7 });
    setStore({ accounts: [account], selectedIds: new Set([7]) });
    render(<Host />);
    press("KeyG", { ctrl: true });
    expect(storeRef.current.setChooseGameOpen).toHaveBeenCalledWith(true);
    expect(calls("launch_roblox")).toHaveLength(0);
  });

  it("ctrl_shift_w_arranges_the_windows", async () => {
    render(<Host />);
    press("KeyW", { ctrl: true, shift: true });
    await waitFor(() => expect(calls("arrange_windows_grid")).toHaveLength(1));
  });

  it("ctrl_slash_opens_settings_shortcuts", () => {
    render(<Host />);
    press("Slash", { ctrl: true });
    expect(storeRef.current.openSettingsSection).toHaveBeenCalledWith("shortcuts");
  });
});
