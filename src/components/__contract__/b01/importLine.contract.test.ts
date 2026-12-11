/**
 * B01 contract: the import-line format and the small account-name helpers.
 * `parseImportLine` is what every "paste a cookie / user:pass:cookie" box
 * shares (Import dialog, Quick Add); the format must stay compatible with the
 * lines people already keep in text files. `quickAddAccount` is the Quick Add
 * decision table, `accountName` the single "Names hidden" mask.
 * See docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md.
 * Nothing here reaches the backend: `invoke` is a mock.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());

import { COOKIE_MARKER, COOKIE_PATTERN, parseImportLine } from "../../../utils/cookies";
import { quickAddAccount, type QuickAddStore } from "../../../utils/quickAdd";
import {
  HIDDEN_NAME,
  accountInitial,
  accountLabel,
  hideAccountAvatar,
  maskAccountName,
  rawAccountLabel,
} from "../../../utils/accountName";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";

const WARNING =
  "_|WARNING:-DO-NOT-SHARE-THIS.--Sharing-this-will-allow-someone-to-log-in-as-you-and-to-steal-your-ROBUX-and-items.|";
const COOKIE = `${WARNING}ABC123DEF456`;

describe("cookie constants", () => {
  it("marks a cookie by its first nine characters", () => {
    expect(COOKIE_MARKER).toBe("_|WARNING");
  });

  it("COOKIE_PATTERN matches the warning plus the word-character token", () => {
    expect(COOKIE.match(COOKIE_PATTERN)?.[0]).toBe(COOKIE);
    expect(`user:pass:${COOKIE}`.match(COOKIE_PATTERN)?.[0]).toBe(COOKIE);
    expect("user:pass".match(COOKIE_PATTERN)).toBeNull();
    expect(WARNING.match(COOKIE_PATTERN)).toBeNull(); // no token after the last bar
  });
});

describe("parseImportLine — empty and unknown", () => {
  it.each(["", " ", "   \t  ", "\r"])("%j is an empty line", (raw) => {
    expect(parseImportLine(raw)).toEqual({ kind: "empty", username: "", password: "", cookie: "" });
  });

  it.each([
    ["justatoken", "justatoken"],
    ["  spaced token  ", "spaced token"],
    ["user:", "user:"],
    [":pass", ":pass"],
    [":", ":"],
    ["user\tpass", "user\tpass"],
  ])("%j is unknown and keeps the trimmed line in `cookie`", (raw, kept) => {
    expect(parseImportLine(raw)).toEqual({ kind: "unknown", username: "", password: "", cookie: kept });
  });
});

describe("parseImportLine — username:password", () => {
  it.each([
    ["alt:hunter2", "alt", "hunter2"],
    ["  alt : hunter2  ", "alt", "hunter2"],
    ["alt:pa:ss:word", "alt", "pa:ss:word"],
    ["alt:p@ss;w0rd!", "alt", "p@ss;w0rd!"],
    ["alt:with space", "alt", "with space"],
  ])("%j -> user %j / password %j", (raw, username, password) => {
    expect(parseImportLine(raw)).toEqual({ kind: "userpass", username, password, cookie: "" });
  });

  it("splits on the FIRST colon only", () => {
    const result = parseImportLine("a:b:c");
    expect(result.username).toBe("a");
    expect(result.password).toBe("b:c");
  });
});

describe("parseImportLine — cookie forms", () => {
  it("a bare cookie has no credentials", () => {
    expect(parseImportLine(COOKIE)).toEqual({ kind: "cookie", username: "", password: "", cookie: COOKIE });
  });

  it("trims space and a trailing carriage return around the cookie", () => {
    expect(parseImportLine(`   ${COOKIE}  `).cookie).toBe(COOKIE);
    expect(parseImportLine(`${COOKIE}\r`).cookie).toBe(COOKIE);
  });

  it("username:password:cookie keeps the colon inside the cookie", () => {
    const result = parseImportLine(`alt_one:hunter2:${COOKIE}`);
    expect(result).toEqual({ kind: "cookie", username: "alt_one", password: "hunter2", cookie: COOKIE });
    expect(result.cookie).toContain("_|WARNING:-DO-NOT-SHARE");
  });

  it("a password with colons survives", () => {
    const result = parseImportLine(`alt:a:b:c:${COOKIE}`);
    expect(result.username).toBe("alt");
    expect(result.password).toBe("a:b:c");
  });

  it("only the delimiter before the cookie is removed, not punctuation the password ends with", () => {
    expect(parseImportLine(`alt:hunter2;:${COOKIE}`).password).toBe("hunter2;");
    expect(parseImportLine(`alt:hunter2,:${COOKIE}`).password).toBe("hunter2,");
    expect(parseImportLine(`alt:hunter2:${COOKIE}`).password).toBe("hunter2");
  });

  it("space around the delimiters is ignored", () => {
    const result = parseImportLine(`  alt : hunter2 : ${COOKIE}  `);
    expect([result.username, result.password, result.cookie]).toEqual(["alt", "hunter2", COOKIE]);
  });

  it.each([
    ["username only", `alt:${COOKIE}`],
    ["empty username", `:pw:${COOKIE}`],
    ["empty password", `alt::${COOKIE}`],
  ])("a prefix without both sides (%s) is dropped: the cookie goes alone", (_label, line) => {
    const result = parseImportLine(line);
    expect(result.kind).toBe("cookie");
    expect(result.username).toBe("");
    expect(result.password).toBe("");
    expect(result.cookie).toBe(COOKIE);
  });

  it("a cookie with a damaged warning text is still a cookie (found by the marker)", () => {
    const damaged = "_|WARNING:-DO-NOT-SHARE...";
    expect(parseImportLine(damaged)).toEqual({ kind: "cookie", username: "", password: "", cookie: damaged });
    const withCreds = parseImportLine(`alt:hunter2:${damaged}`);
    expect(withCreds).toEqual({ kind: "cookie", username: "alt", password: "hunter2", cookie: damaged });
  });

  it("a `.ROBLOSECURITY=` prefix (copied from the DevTools table) is dropped: the cookie is cut at its own start", () => {
    expect(parseImportLine(`.ROBLOSECURITY=${COOKIE}`)).toEqual({ kind: "cookie", username: "", password: "", cookie: COOKIE });
  });

  it("the cookie runs to the end of the line, including characters after the token", () => {
    const result = parseImportLine(`${COOKIE}-extra.part`);
    expect(result.cookie).toBe(`${COOKIE}-extra.part`);
  });
});

describe("quickAddAccount — the Quick Add decision table", () => {
  function fakeStore() {
    return {
      addAccountByCookie: vi.fn(async (_cookie: string, _password?: string) => {}),
      loadAccounts: vi.fn(async () => {}),
      addToast: vi.fn((_message: string, _tone?: string) => {}),
    } satisfies QuickAddStore;
  }

  beforeEach(() => {
    resetTauriMocks();
    setInvokeHandler((cmd) => {
      if (cmd === "lookup_user") return { id: 77, name: "RealName" };
      return undefined;
    });
  });

  it.each(["", "   ", "\n"])("does nothing for %j", async (input) => {
    const store = fakeStore();
    await quickAddAccount(input, store);
    expect(invokeMock).not.toHaveBeenCalled();
    expect(store.addAccountByCookie).not.toHaveBeenCalled();
    expect(store.addToast).not.toHaveBeenCalled();
  });

  it("a cookie goes to addAccountByCookie alone, with one argument", async () => {
    const store = fakeStore();
    await quickAddAccount(`  ${COOKIE} `, store);
    expect(store.addAccountByCookie.mock.calls).toEqual([[COOKIE]]);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("user:pass:cookie sends ONLY the cookie as cookie, and the password separately with the typed name", async () => {
    const store = fakeStore();
    await quickAddAccount(`alt:hunter2:${COOKIE}`, store);
    expect(store.addAccountByCookie.mock.calls).toEqual([[COOKIE, "hunter2", "alt"]]);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("user:pass without a cookie is refused with a warning and nothing leaves the screen", async () => {
    const store = fakeStore();
    await quickAddAccount("alt:hunter2", store);
    expect(invokeMock).not.toHaveBeenCalled();
    expect(store.addAccountByCookie).not.toHaveBeenCalled();
    expect(store.addToast).toHaveBeenCalledTimes(1);
    const [message, tone] = store.addToast.mock.calls[0];
    expect(tone).toBe("warn");
    expect(message).toContain("no cookie");
    expect(message).toContain("User:Pass Login");
  });

  it("a plain username looks the user up and adds the account with an empty token", async () => {
    const store = fakeStore();
    await quickAddAccount("  somebody ", store);
    expect(invokeMock.mock.calls).toEqual([
      ["lookup_user", { username: "somebody" }],
      ["add_account", { securityToken: "", username: "RealName", userId: 77 }],
    ]);
    expect(store.loadAccounts).toHaveBeenCalledTimes(1);
    expect(store.addToast.mock.calls[0][0]).toContain("Added RealName with no session");
  });

  it("a failed lookup reports `Add failed` and adds nothing", async () => {
    setInvokeHandler((cmd) => {
      if (cmd === "lookup_user") throw "User not found";
      return undefined;
    });
    const store = fakeStore();
    await quickAddAccount("ghost", store);
    expect(invokeMock.mock.calls.map((c) => c[0])).toEqual(["lookup_user"]);
    expect(store.addToast.mock.calls[0][0]).toBe("Adding failed: User not found");
  });
});

describe("accountName — the single mask for hidden names", () => {
  it("HIDDEN_NAME is twelve asterisks", () => {
    expect(HIDDEN_NAME).toBe("************");
  });

  it.each([
    ["annabelle", false, 3, "annabelle"],
    ["annabelle", true, 3, "ann********"],
    ["annabelle", true, 0, "************"],
    ["annabelle", true, -2, "************"],
    ["ann", true, 3, "************"],
    ["ann", true, 9, "************"],
    ["Main Farm", true, 1, "M********"],
    ["Ação", true, 2, "Aç********"],
    ["", true, 2, "************"],
    ["x", true, 1, "************"],
  ])("maskAccountName(%j, hidden=%s, letters=%s) = %j", (name, hidden, letters, expected) => {
    expect(maskAccountName(name, hidden, letters)).toBe(expected);
  });

  it("rawAccountLabel prefers Alias, then Username, then the fallback", () => {
    expect(rawAccountLabel({ Alias: "Main", Username: "u" })).toBe("Main");
    expect(rawAccountLabel({ Alias: "", Username: "u" })).toBe("u");
    expect(rawAccountLabel(null, "User ID: 5")).toBe("User ID: 5");
    expect(rawAccountLabel(undefined, 12)).toBe("12");
    expect(rawAccountLabel(undefined)).toBe("");
  });

  it("accountLabel masks the alias, username and fallback alike", () => {
    const on = { hideUsernames: true, hiddenNameLetters: 2 };
    const off = { hideUsernames: false, hiddenNameLetters: 2 };
    expect(accountLabel({ Alias: "Main", Username: "u" }, off)).toBe("Main");
    expect(accountLabel({ Alias: "Main", Username: "u" }, on)).toBe("Ma********");
    expect(accountLabel(null, on, "User ID: 5")).toBe("Us********");
  });

  it("the avatar hides with the names unless `show avatars` is on", () => {
    expect(hideAccountAvatar({ hideUsernames: true, showAvatarsWhenHidden: false })).toBe(true);
    expect(hideAccountAvatar({ hideUsernames: true, showAvatarsWhenHidden: true })).toBe(false);
    expect(hideAccountAvatar({ hideUsernames: false, showAvatarsWhenHidden: false })).toBe(false);
  });

  it("the initial is the first letter, upper-cased, '?' without a name, masked when hidden", () => {
    const off = { hideUsernames: false, hiddenNameLetters: 0 };
    expect(accountInitial({ Username: "anna" }, off)).toBe("A");
    expect(accountInitial({ Username: "" }, off)).toBe("?");
    expect(accountInitial(null, off)).toBe("?");
    expect(accountInitial({ Username: "anna" }, { hideUsernames: true, hiddenNameLetters: 2 })).toBe("A");
    expect(accountInitial({ Username: "anna" }, { hideUsernames: true, hiddenNameLetters: 0 })).toBe("*");
  });
});
