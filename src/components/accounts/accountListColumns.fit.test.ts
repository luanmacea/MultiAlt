import { describe, expect, it } from "vitest";
import { fitAccountListColumns, type AccountListColumn } from "./accountListColumns";

const all = new Set<AccountListColumn>(["game", "time", "robux", "lastPlayed"]);

describe("fitAccountListColumns", () => {
  it("keeps every chosen column on a wide list", () => {
    expect([...fitAccountListColumns(all, 1400)].sort()).toEqual([...all].sort());
  });
  it("drops Robux first, then Last played, then Time, game last", () => {
    expect(fitAccountListColumns(all, 800).has("robux")).toBe(false);
    expect(fitAccountListColumns(all, 800).has("game")).toBe(true);
    const narrow = fitAccountListColumns(all, 640);
    expect(narrow.has("robux") || narrow.has("lastPlayed")).toBe(false);
    expect(fitAccountListColumns(all, 400).size).toBe(0);
  });
  it("shows everything when the width is unknown (jsdom)", () => {
    expect(fitAccountListColumns(all, 0).size).toBe(4);
  });
  it("never changes the chosen set", () => {
    const input = new Set(all);
    fitAccountListColumns(input, 500);
    expect(input.size).toBe(4);
  });
});
