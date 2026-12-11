import { describe, expect, it } from "vitest";
import {
  DEFAULT_SHORTCUTS,
  READ_ONLY_SHORTCUTS,
  SHORTCUT_IDS,
  comboFromEvent,
  findConflict,
  parseCombo,
  resolveShortcuts,
} from "./shortcuts";

function ev(code: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean } = {}, key = "") {
  return { code, key, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, altKey: !!mods.alt, metaKey: !!mods.meta };
}

describe("shortcuts registry", () => {
  it("defaults_have_no_conflicts", () => {
    const seen = new Set<string>();
    for (const id of SHORTCUT_IDS) {
      const combo = DEFAULT_SHORTCUTS[id];
      expect(parseCombo(combo), id).toBe(combo);
      expect(seen.has(combo), combo).toBe(false);
      seen.add(combo);
      expect(findConflict(DEFAULT_SHORTCUTS, id, combo), id).toBeNull();
    }
    for (const builtin of READ_ONLY_SHORTCUTS) expect(seen.has(builtin.combo)).toBe(false);
  });

  it("parse_and_event_agree", () => {
    const table: Array<[string, ReturnType<typeof ev>, string]> = [
      ["ctrl+1", ev("Digit1", { ctrl: true }), "Ctrl+1"],
      ["Ctrl+,", ev("Comma", { ctrl: true }), "Ctrl+,"],
      ["ctrl+/", ev("Slash", { ctrl: true }), "Ctrl+/"],
      ["Shift+Ctrl+w", ev("KeyW", { ctrl: true, shift: true }), "Ctrl+Shift+W"],
      ["alt+shift+ctrl+k", ev("KeyK", { ctrl: true, shift: true, alt: true }), "Ctrl+Shift+Alt+K"],
      ["Alt+Left", ev("ArrowLeft", { alt: true }), "Alt+Left"],
      ["F2", ev("F2"), "F2"],
      ["Shift+F9", ev("F9", { shift: true }), "Shift+F9"],
      ["Cmd+G", ev("KeyG", { meta: true }), "Ctrl+G"],
      ["Ctrl+Numpad7", ev("Numpad7", { ctrl: true }), "Ctrl+7"],
    ];
    for (const [text, event, canonical] of table) {
      if (text !== "Ctrl+Numpad7") expect(parseCombo(text), text).toBe(canonical);
      expect(comboFromEvent(event), text).toBe(canonical);
    }
    // Tecla sozinha ou só com Shift dispararia enquanto se digita: recusada.
    expect(parseCombo("A")).toBeNull();
    expect(parseCombo("Shift+A")).toBeNull();
    expect(comboFromEvent(ev("KeyA", { shift: true }))).toBeNull();
    expect(parseCombo("Ctrl+")).toBeNull();
    expect(parseCombo("Ctrl+Ctrl+A")).toBeNull();
    expect(parseCombo("Hyper+A")).toBeNull();
  });

  it("ini_override_and_empty_disables", () => {
    const map = resolveShortcuts({ "page.session": "Ctrl+Shift+S", "page.afk": "", "page.console": "garbage", "action.chooseGame": "Ctrl+W" });
    expect(map["page.session"]).toBe("Ctrl+Shift+S");
    expect(map["page.afk"]).toBe("");
    expect(map["page.console"]).toBe(DEFAULT_SHORTCUTS["page.console"]);
    // Combinação reservada no INI: volta o padrão.
    expect(map["action.chooseGame"]).toBe(DEFAULT_SHORTCUTS["action.chooseGame"]);
    expect(resolveShortcuts(undefined)).toEqual(DEFAULT_SHORTCUTS);
  });

  it("reserved_combos_are_refused", () => {
    for (const combo of ["Ctrl+W", "Ctrl+R", "Ctrl+Q", "F5", "Alt+F4", "Ctrl+Shift+I", "Ctrl+F", "Ctrl+K", "Ctrl+A", "Alt+Left", "Ctrl+Shift+O"]) {
      expect(findConflict(DEFAULT_SHORTCUTS, "page.accounts", combo), combo).toBe("reserved");
    }
    expect(findConflict(DEFAULT_SHORTCUTS, "page.accounts", "Ctrl+2")).toBe("page.session");
    expect(findConflict(DEFAULT_SHORTCUTS, "page.session", "Ctrl+2")).toBeNull();
  });
});
