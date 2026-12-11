import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { ShortcutsTab } from "./ShortcutsTab";
import { setStore, storeRef } from "../../test-utils/renderWithStore";
import { resetTauriMocks } from "../../test-utils/tauriMocks";
import type { UseSettingsReturn } from "../../hooks/useSettings";
import i18n from "../../i18n";

// Settings › Shortcuts (06/12/2026).

const s = {} as UseSettingsReturn;

async function capture(id: string, code: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) {
  const button = screen.getByTestId(`shortcut-capture-${id}`);
  await userEvent.click(button);
  expect(button).toHaveTextContent("Press keys…");
  fireEvent.keyDown(button, { code, key: code, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, altKey: !!mods.alt });
}

function writes() {
  return vi.mocked(storeRef.current.updateSetting).mock.calls.map((c) => [...c]);
}

beforeEach(async () => {
  resetTauriMocks();
  await i18n.changeLanguage("en");
  setStore({});
});
afterEach(cleanup);

describe("ShortcutsTab", () => {
  it("rebinding_saves_to_the_shortcuts_section", async () => {
    render(<ShortcutsTab s={s} />);
    await capture("page.session", "KeyS", { ctrl: true, shift: true });
    expect(writes()).toEqual([["Shortcuts", "page.session", "Ctrl+Shift+S"]]);
  });

  it("a_conflict_is_shown_and_not_saved", async () => {
    render(<ShortcutsTab s={s} />);
    await capture("page.accounts", "Digit2", { ctrl: true });
    expect(screen.getByTestId("shortcut-conflict")).toHaveTextContent("Already used by Go to Session.");
    await capture("page.accounts", "KeyW", { ctrl: true });
    expect(screen.getByTestId("shortcut-conflict")).toHaveTextContent("Windows or MultiAlt already use Ctrl+W.");
    expect(writes()).toEqual([]);
  });

  it("escape_cancels_the_capture", async () => {
    render(<ShortcutsTab s={s} />);
    await capture("page.session", "Escape");
    expect(screen.getByTestId("shortcut-capture-page.session")).toHaveTextContent("Ctrl2");
    expect(writes()).toEqual([]);
  });

  it("reset_restores_default", async () => {
    setStore({ settings: { Shortcuts: { "page.session": "Ctrl+Shift+S" } } });
    render(<ShortcutsTab s={s} />);
    expect(screen.getByTestId("shortcut-reset-page.accounts")).toBeDisabled();
    await userEvent.click(screen.getByTestId("shortcut-reset-page.session"));
    expect(writes()).toEqual([["Shortcuts", "page.session", "Ctrl+2"]]);
  });

  it("turning_one_off_saves_empty", async () => {
    render(<ShortcutsTab s={s} />);
    await userEvent.click(screen.getByTestId("shortcut-off-page.afk"));
    expect(writes()).toEqual([["Shortcuts", "page.afk", ""]]);
  });

  it("lists_the_built_in_shortcuts_read_only", () => {
    render(<ShortcutsTab s={s} />);
    const group = document.querySelector('[data-settings-group="shortcuts-builtin"]') as HTMLElement;
    expect(group).toHaveTextContent("Search the accounts");
    expect(group).toHaveTextContent("Ctrl");
    expect(group.querySelector("button[data-testid^='shortcut-capture']")).toBeNull();
  });
});
