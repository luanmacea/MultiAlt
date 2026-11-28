import { describe, expect, it } from "vitest";
import { isEvanovarFileName, parseEvanovarFile } from "./evanovarImport";

const COOKIE = "_|WARNING:-DO-NOT-SHARE-THIS.--Sharing-this-will-allow-someone-to-log-in-as-you-and-to-steal-your-ROBUX-and-items.|_ABC123";

describe("evanovar import", () => {
  it("recognises the file name, with the backup they leave next to it", () => {
    expect(isEvanovarFileName("saved_accounts.json")).toBe(true);
    expect(isEvanovarFileName("Saved_Accounts.json.bak")).toBe(true);
    expect(isEvanovarFileName("AccountData.json")).toBe(false);
  });

  it("reads the accounts map with username, password and cookie", () => {
    const raw = JSON.stringify({
      accounts: {
        alpha: { username: "alpha", cookie: COOKIE, user_id: 11, password: "pw-a", note: "n", cookie_valid: true },
        bravo: { cookie: COOKIE + "2", password: "" },
      },
      secure_settings: {},
    });
    const parsed = parseEvanovarFile(raw);
    expect(parsed).toEqual({
      kind: "accounts",
      skippedWithoutCookie: 0,
      accounts: [
        { username: "alpha", password: "pw-a", cookie: COOKIE },
        { username: "bravo", password: "", cookie: COOKIE + "2" },
      ],
    });
  });

  it("reads the old format, a bare map of accounts", () => {
    const parsed = parseEvanovarFile(JSON.stringify({ alpha: { cookie: COOKIE, password: "x" } }));
    expect(parsed).toMatchObject({ kind: "accounts", accounts: [{ username: "alpha", password: "x" }] });
  });

  it("counts the records that have no cookie instead of importing them half", () => {
    const parsed = parseEvanovarFile(JSON.stringify({ accounts: { a: { password: "x" }, b: { cookie: COOKIE } } }));
    expect(parsed).toMatchObject({ kind: "accounts", skippedWithoutCookie: 1 });
    if (parsed.kind === "accounts") expect(parsed.accounts).toHaveLength(1);
  });

  it("says when the file is encrypted by evanovar instead of guessing", () => {
    expect(parseEvanovarFile(JSON.stringify({ encrypted: true, data: "xyz" }))).toEqual({ kind: "encrypted" });
  });

  it("refuses files that are not an account map", () => {
    expect(parseEvanovarFile("")).toEqual({ kind: "invalid" });
    expect(parseEvanovarFile("{broken")).toEqual({ kind: "invalid" });
    expect(parseEvanovarFile("[1,2]")).toEqual({ kind: "invalid" });
    expect(parseEvanovarFile(JSON.stringify({ foo: "bar" }))).toEqual({ kind: "invalid" });
  });

  it("an empty map is an empty import, not an error", () => {
    expect(parseEvanovarFile(JSON.stringify({ accounts: {} }))).toEqual({
      kind: "accounts",
      accounts: [],
      skippedWithoutCookie: 0,
    });
  });

  it("tolerates a byte order mark", () => {
    expect(parseEvanovarFile("\uFEFF" + JSON.stringify({ accounts: { a: { cookie: COOKIE } } })).kind).toBe("accounts");
  });
});
