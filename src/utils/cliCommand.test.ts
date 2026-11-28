import { describe, expect, it } from "vitest";
import { findAccountForCli, findPresetForCli } from "./cliCommand";

const ACCOUNTS = [
  { UserID: 11, Username: "alpha", Alias: "Main" },
  { UserID: 22, Username: "bravo", Alias: "" },
  { UserID: 33, Username: "charlie", Alias: "Farm" },
];

describe("findAccountForCli", () => {
  it("finds by alias or username, ignoring case and spaces at the ends", () => {
    expect(findAccountForCli(ACCOUNTS, "main")?.UserID).toBe(11);
    expect(findAccountForCli(ACCOUNTS, "  BRAVO ")?.UserID).toBe(22);
    expect(findAccountForCli(ACCOUNTS, "alpha")?.UserID).toBe(11);
  });

  it("finds by user id when nothing has that name", () => {
    expect(findAccountForCli(ACCOUNTS, "33")?.UserID).toBe(33);
  });

  it("prefers a name over an id", () => {
    const tricky = [...ACCOUNTS, { UserID: 99, Username: "22", Alias: "" }];
    expect(findAccountForCli(tricky, "22")?.UserID).toBe(99);
  });

  it("never picks one at random when two accounts share the name", () => {
    const twins = [...ACCOUNTS, { UserID: 44, Username: "other", Alias: "main" }];
    expect(findAccountForCli(twins, "Main")).toBeNull();
  });

  it("returns null for an unknown or empty name", () => {
    expect(findAccountForCli(ACCOUNTS, "zulu")).toBeNull();
    expect(findAccountForCli(ACCOUNTS, "  ")).toBeNull();
    expect(findAccountForCli([], "alpha")).toBeNull();
  });
});

describe("findPresetForCli", () => {
  const PRESETS = [{ name: "Night farm" }, { name: "Day" }];
  it("finds by name without caring about case", () => {
    expect(findPresetForCli(PRESETS, " night FARM ")).toBe(PRESETS[0]);
  });
  it("returns null when it does not exist or is ambiguous", () => {
    expect(findPresetForCli(PRESETS, "nope")).toBeNull();
    expect(findPresetForCli([...PRESETS, { name: "day" }], "Day")).toBeNull();
    expect(findPresetForCli(PRESETS, "")).toBeNull();
  });
});
