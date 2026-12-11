import { describe, expect, it } from "vitest";
import {
  MAX_TABS,
  TRADE_TEMPLATE,
  addTab,
  applyTradeTemplate,
  removeTab,
  renameTab,
  updateTabText,
  type NoteTab,
} from "./notes";

const tab = (id: string, title = id, text = ""): NoteTab => ({ id, title, text });

function added(r: ReturnType<typeof addTab>) {
  if (!r) throw new Error("addTab returned null");
  return r;
}

describe("addTab", () => {
  it("adds a tab with a fresh id and a numbered name, and makes it the active one", () => {
    const r = added(addTab([tab("note-1", "Notes")], "Notes", "New note"));
    expect(r.tabs).toHaveLength(2);
    expect(r.activeId).toBe(r.tabs[1].id);
    expect(r.tabs[1].id).not.toBe("note-1");
    expect(r.tabs[1].title).toBe("New note");
  });

  it("numbers the name when it is taken", () => {
    let r = added(addTab([tab("a", "New note")], "a", "New note"));
    expect(r.tabs[1].title).toBe("New note 2");
    r = added(addTab(r.tabs, r.activeId, "New note"));
    expect(r.tabs[2].title).toBe("New note 3");
  });

  it("uses the given text (an opened .txt) and trims the name to the limit", () => {
    const r = added(addTab([tab("a")], "a", "x".repeat(80), "hello"));
    expect(r.tabs[1].text).toBe("hello");
    expect(r.tabs[1].title.length).toBeLessThanOrEqual(40);
  });

  it("refuses beyond the tab limit", () => {
    const many = Array.from({ length: MAX_TABS }, (_, i) => tab(`t${i}`));
    expect(addTab(many, "t0", "New note")).toBeNull();
  });
});

describe("removeTab", () => {
  it("moves to the neighbour when the active tab goes", () => {
    const r = removeTab([tab("a"), tab("b"), tab("c")], "b", "b");
    expect(r.tabs.map((t) => t.id)).toEqual(["a", "c"]);
    expect(r.activeId).toBe("c");
  });

  it("keeps the active tab when another goes", () => {
    expect(removeTab([tab("a"), tab("b")], "a", "b").activeId).toBe("a");
  });

  it("never leaves the list empty: the last tab is cleared instead", () => {
    const r = removeTab([tab("a", "Mine", "text")], "a", "a");
    expect(r.tabs).toHaveLength(1);
    expect(r.tabs[0].text).toBe("");
  });
});

describe("renameTab / updateTabText", () => {
  it("renames with the name trimmed and capped; blank names are ignored", () => {
    expect(renameTab([tab("a", "Old")], "a", "  New  ")[0].title).toBe("New");
    expect(renameTab([tab("a", "Old")], "a", "   ")[0].title).toBe("Old");
    expect(renameTab([tab("a")], "a", "y".repeat(90))[0].title).toHaveLength(40);
  });

  it("changes only the text of that tab", () => {
    const next = updateTabText([tab("a", "A", "1"), tab("b", "B", "2")], "b", "3");
    expect(next.map((t) => t.text)).toEqual(["1", "3"]);
  });
});

describe("applyTradeTemplate", () => {
  it("fills an empty note with the template", () => {
    expect(applyTradeTemplate("")).toBe(TRADE_TEMPLATE);
  });

  it("appends after what is already written, never replacing it", () => {
    const out = applyTradeTemplate("my notes");
    expect(out.startsWith("my notes\n\n")).toBe(true);
    expect(out.endsWith(TRADE_TEMPLATE)).toBe(true);
  });

  it("has a HAVE and a WANT list", () => {
    expect(TRADE_TEMPLATE).toMatch(/HAVE/);
    expect(TRADE_TEMPLATE).toMatch(/WANT/);
  });
});
