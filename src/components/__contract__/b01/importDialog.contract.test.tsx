/**
 * B01 contract: the Import Accounts dialog. What each input form sends to the
 * backend (`validate_cookie`, `add_account`, `import_userpass`,
 * `import_old_account_data`), where a password may travel, how failures are
 * worded and which lines are skipped. Nothing reaches the backend: every
 * command is a mock.
 * See docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../../hooks/usePrompt", async () => (await import("../../../test-utils/promptMocks")).promptModuleMock());

import { ImportDialog, isAccountDataFileName } from "../../dialogs/ImportDialog";
import { makeAccount, setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";
import { promptAnswers, promptMock, resetPromptMocks } from "../../../test-utils/promptMocks";
import type { StoreValue } from "../../../store";

const WARNING =
  "_|WARNING:-DO-NOT-SHARE-THIS.--Sharing-this-will-allow-someone-to-log-in-as-you-and-to-steal-your-ROBUX-and-items.|";
const cookie = (n: number) => `${WARNING}TOKEN${n}`;

let known: Record<string, { user_id: number; name: string }> = {};

function defaultBackend(cmd: string, args: unknown): unknown {
  const a = (args ?? {}) as Record<string, string>;
  switch (cmd) {
    case "validate_cookie": {
      const hit = known[a.cookie];
      if (!hit) throw "Invalid cookie (status 401)";
      return hit;
    }
    case "import_userpass":
      return { user_id: 900, name: `signed_${a.username}` };
    case "import_old_account_data":
      return { total: 3, added: 2, replaced: 1, skipped: 0 };
    default:
      return undefined;
  }
}

function renderDialog(tab: "cookie" | "userpass" | "legacy" | "passwords" = "cookie", overrides: Partial<StoreValue> = {}) {
  const store = setStore({ accounts: [], ...overrides });
  const onClose = vi.fn();
  render(<ImportDialog open onClose={onClose} defaultTab={tab} />);
  return { store, onClose };
}

async function paste(text: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
}

const calls = (cmd: string) => invokeMock.mock.calls.filter((c) => c[0] === cmd).map((c) => c[1]);

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  known = { [cookie(1)]: { user_id: 11, name: "alpha" }, [cookie(2)]: { user_id: 22, name: "bravo" } };
  setInvokeHandler(defaultBackend);
});
afterEach(cleanup);

describe("ImportDialog — tabs", () => {
  it("offers four tabs, in this order, and opens the one asked for", () => {
    renderDialog("userpass");
    const group = screen.getByRole("group", { name: "Import Accounts" });
    const labels = Array.from(group.querySelectorAll("button")).map((b) => b.textContent);
    expect(labels).toEqual(["Import with cookies", "Import with user:pass", "Bring in an old account file", "Passwords (CSV)"]);
    expect(screen.getByRole("button", { name: "Import with user:pass" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Sign in and add" })).toBeDisabled();
  });

  it("renders nothing while closed", () => {
    setStore({});
    const { container } = render(<ImportDialog open={false} onClose={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("the action button stays disabled until something is pasted", async () => {
    renderDialog("cookie");
    expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
    await paste("   ");
    expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
    await paste(cookie(1));
    expect(screen.getByRole("button", { name: "Import" })).toBeEnabled();
  });

  it("switching tabs clears the box and the results", async () => {
    renderDialog("cookie");
    await paste(cookie(1));
    await userEvent.click(screen.getByRole("button", { name: "Import" }));
    await screen.findByText("Added alpha");
    await userEvent.click(screen.getByRole("button", { name: "Import with user:pass" }));
    expect(screen.queryByText("Added alpha")).toBeNull();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  });
});

describe("ImportDialog — Import by Cookie sends", () => {
  it("one cookie: validate_cookie({cookie}) then add_account WITHOUT a password key", async () => {
    const { store } = renderDialog();
    await paste(cookie(1));
    await userEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByText("Added alpha")).toBeInTheDocument();
    expect(calls("validate_cookie")).toEqual([{ cookie: cookie(1) }]);
    expect(calls("add_account")).toEqual([{ securityToken: cookie(1), username: "alpha", userId: 11 }]);
    expect("password" in (calls("add_account")[0] as object)).toBe(false);
    expect(store.loadAccounts).toHaveBeenCalledTimes(1);
  });

  it("user:pass:cookie: the cookie is validated ALONE; the password rides on add_account, once", async () => {
    renderDialog();
    await paste(`bravo:hunter2:${cookie(2)}`);
    await userEvent.click(screen.getByRole("button", { name: "Import" }));
    await screen.findByText("Added bravo");
    expect(calls("validate_cookie")).toEqual([{ cookie: cookie(2) }]);
    expect(calls("add_account")).toEqual([
      { securityToken: cookie(2), username: "bravo", userId: 22, password: "hunter2" },
    ]);
    // The password appears in no other command.
    const others = invokeMock.mock.calls.filter((c) => c[0] !== "add_account");
    expect(JSON.stringify(others)).not.toContain("hunter2");
  });

  it("the name saved is the one Roblox returns, not the one typed in the line", async () => {
    renderDialog();
    await paste(`typed_name:pw:${cookie(1)}`);
    await userEvent.click(screen.getByRole("button", { name: "Import" }));
    // Password rule 3: the typed name is another account, so the line's password is not stored on alpha.
    await screen.findByText("Added alpha without the password: the cookie in this line belongs to alpha, not typed_name");
    expect(calls("add_account")).toEqual([{ securityToken: cookie(1), username: "alpha", userId: 11 }]);
  });

  it("several lines go one by one, blank lines and CRLF are ignored, the list reloads once at the end", async () => {
    const { store } = renderDialog();
    await paste(`${cookie(1)}\r\n\r\n   \r\n${cookie(2)}\r\n`);
    await userEvent.click(screen.getByRole("button", { name: "Import" }));
    await screen.findByText("Added bravo");
    expect(screen.getByText("Added alpha")).toBeInTheDocument();
    expect(calls("validate_cookie")).toHaveLength(2);
    expect(calls("add_account")).toHaveLength(2);
    expect(store.loadAccounts).toHaveBeenCalledTimes(1);
  });

  it("the same account twice in one paste is added once; the second line says it exists", async () => {
    renderDialog();
    await paste(`${cookie(1)}\n${cookie(1)}`);
    await userEvent.click(screen.getByRole("button", { name: "Import" }));
    await screen.findByText("alpha is already in the app");
    expect(calls("add_account")).toHaveLength(1);
  });

  it("an account already in the list never reaches add_account, and a password in the line is reported as not stored", async () => {
    renderDialog("cookie", { accounts: [makeAccount({ UserID: 11, Username: "alpha" })] });
    await paste(`alpha:newpass:${cookie(1)}`);
    await userEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByText("alpha is already in the app; the password in this line was not stored")).toBeInTheDocument();
    expect(calls("add_account")).toEqual([]);
    expect(JSON.stringify(invokeMock.mock.calls)).not.toContain("newpass");

    cleanup();
    resetTauriMocks();
    setInvokeHandler(defaultBackend);
    renderDialog("cookie", { accounts: [makeAccount({ UserID: 11, Username: "alpha" })] });
    await paste(cookie(1));
    await userEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByText("alpha is already in the app")).toBeInTheDocument();
  });

  it("a user:pass line without a cookie is skipped with the name, and nothing is sent for it", async () => {
    renderDialog();
    await paste(`alt_three:hunter2\n${cookie(1)}`);
    await userEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByText("Skipped alt_three: no cookie in this line")).toBeInTheDocument();
    expect(screen.getByText("Added alpha")).toBeInTheDocument();
    expect(calls("validate_cookie")).toHaveLength(1);
    expect(JSON.stringify(invokeMock.mock.calls)).not.toContain("hunter2");
  });

  it("a token that is neither cookie nor user:pass still goes to validate_cookie as typed", async () => {
    renderDialog();
    await paste("loose-token-123");
    await userEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByText(/^Line 1 — failed: Invalid cookie/)).toBeInTheDocument();
    expect(calls("validate_cookie")).toEqual([{ cookie: "loose-token-123" }]);
    expect(calls("add_account")).toEqual([]);
  });

  it("failure names the typed username, or the line number when there is none; the next line still runs", async () => {
    renderDialog();
    await paste(`${cookie(9)}\nghost:pw:${cookie(8)}\n${cookie(1)}`);
    await userEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByText(/^Line 1 — failed: Invalid cookie/)).toBeInTheDocument();
    expect(screen.getByText(/^ghost — failed: Invalid cookie/)).toBeInTheDocument();
    expect(screen.getByText("Added alpha")).toBeInTheDocument();
  });

  it("a moderated account gets the translated sentence instead of the backend text", async () => {
    setInvokeHandler((cmd, args) => {
      if (cmd === "validate_cookie") throw "Roblox is restricting this account (moderated)";
      return defaultBackend(cmd, args);
    });
    renderDialog();
    await paste(cookie(1));
    await userEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByText(/Check it at roblox\.com\/not-approved/)).toBeInTheDocument();
  });

  it("with names hidden, results and failures do not repeat the real name; the backend still gets it", async () => {
    renderDialog("cookie", { hideUsernames: true, hiddenNameLetters: 0 });
    await paste(cookie(1));
    await userEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByText("Added ************")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("alpha");
    expect((calls("add_account")[0] as { username: string }).username).toBe("alpha");
  });

  it("shows progress while importing", async () => {
    let release: (v: unknown) => void = () => {};
    setInvokeHandler((cmd, args) => {
      if (cmd === "validate_cookie") return new Promise((r) => (release = r));
      return defaultBackend(cmd, args);
    });
    renderDialog();
    await paste(cookie(1));
    await userEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Importing 1/1...");
    expect(screen.getByRole("button", { name: "Importing..." })).toBeDisabled();
    release({ user_id: 11, name: "alpha" });
    await screen.findByText("Added alpha");
  });
});

describe("ImportDialog — Import by User:Pass", () => {
  it("a username:password line goes to import_userpass with exactly those two keys", async () => {
    const { store } = renderDialog("userpass");
    await paste("alt_a:pa:ss");
    await userEvent.click(screen.getByRole("button", { name: "Sign in and add" }));
    expect(await screen.findByText("Added signed_alt_a")).toBeInTheDocument();
    expect(calls("import_userpass")).toEqual([{ username: "alt_a", password: "pa:ss" }]);
    expect(calls("validate_cookie")).toEqual([]);
    expect(store.loadAccounts).toHaveBeenCalledTimes(1);
  });

  it("a line that already carries the cookie takes the cookie path (no browser login)", async () => {
    renderDialog("userpass");
    await paste(`bravo:secret:${cookie(2)}`);
    await userEvent.click(screen.getByRole("button", { name: "Sign in and add" }));
    expect(await screen.findByText("Added bravo")).toBeInTheDocument();
    expect(calls("import_userpass")).toEqual([]);
    expect(calls("add_account")).toEqual([{ securityToken: cookie(2), username: "bravo", userId: 22, password: "secret" }]);
  });

  it("an unreadable line is skipped with a fixed sentence; later lines still run", async () => {
    renderDialog("userpass");
    await paste("nocolon\nalt_c:pw");
    await userEvent.click(screen.getByRole("button", { name: "Sign in and add" }));
    expect(await screen.findByText("A line was skipped: write it as username:password")).toBeInTheDocument();
    expect(screen.getByText("Added signed_alt_c")).toBeInTheDocument();
    expect(calls("import_userpass")).toEqual([{ username: "alt_c", password: "pw" }]);
  });

  it("a failed sign-in is prefixed with the username", async () => {
    setInvokeHandler((cmd, args) => {
      if (cmd === "import_userpass") throw "Incorrect password";
      return defaultBackend(cmd, args);
    });
    renderDialog("userpass");
    await paste("alt_d:wrong");
    await userEvent.click(screen.getByRole("button", { name: "Sign in and add" }));
    expect(await screen.findByText("alt_d — failed: Incorrect password")).toBeInTheDocument();
  });
});

describe("ImportDialog — Import Old Account Data", () => {
  function fileNamed(name: string, body = "{}"): File {
    const file = new File([body], name, { type: "application/json" });
    if (typeof file.arrayBuffer !== "function") {
      Object.defineProperty(file, "arrayBuffer", {
        value: async () => new TextEncoder().encode(body).buffer,
      });
    }
    if (typeof file.text !== "function") Object.defineProperty(file, "text", { value: async () => body });
    return file;
  }

  function pick(file: File) {
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });
  }

  it("accepts AccountData.json and the protected export, nothing else", () => {
    expect(isAccountDataFileName("AccountData.json")).toBe(true);
    expect(isAccountDataFileName("accountdata.JSON")).toBe(true);
    expect(isAccountDataFileName(" AccountData-export-20261015-090507.json ")).toBe(true);
    expect(isAccountDataFileName("AccountData.key")).toBe(false);
    expect(isAccountDataFileName("AccountData.json.bak")).toBe(false);
    expect(isAccountDataFileName("RAMSettings.json")).toBe(false);
    expect(isAccountDataFileName("backup.json")).toBe(false);
  });

  it("sends the raw bytes as a number array and password null; reports the summary and toasts", async () => {
    const { store } = renderDialog("legacy");
    pick(fileNamed("AccountData.json", "ABC"));
    expect(await screen.findByText("2 account(s) added")).toBeInTheDocument();
    expect(screen.getByText("1 account(s) already in the app were replaced")).toBeInTheDocument();
    expect(calls("import_old_account_data")).toEqual([{ fileData: [65, 66, 67], password: null }]);
    expect(store.loadAccounts).toHaveBeenCalled();
    expect(store.addToast).toHaveBeenCalledWith("Import done: 2 new, 1 replaced");
    expect(screen.getByText("File: AccountData.json")).toBeInTheDocument();
  });

  it("an encrypted file asks for its password, then retries with it", async () => {
    let attempts = 0;
    setInvokeHandler((cmd, args) => {
      if (cmd === "import_old_account_data") {
        attempts += 1;
        if (attempts === 1) throw "IMPORT_PASSWORD_REQUIRED";
        return { total: 1, added: 1, replaced: 0, skipped: 0 };
      }
      return defaultBackend(cmd, args);
    });
    promptAnswers.prompt = "file-password";
    renderDialog("legacy");
    pick(fileNamed("AccountData.json"));
    expect(await screen.findByText("1 account(s) added")).toBeInTheDocument();
    expect(promptMock).toHaveBeenCalledTimes(1);
    const sent = calls("import_old_account_data") as { password: string | null }[];
    expect(sent.map((c) => c.password)).toEqual([null, "file-password"]);
  });

  it("a wrong password asks again with a different sentence, and a later right one imports", async () => {
    let attempts = 0;
    setInvokeHandler((cmd, args) => {
      if (cmd === "import_old_account_data") {
        attempts += 1;
        if (attempts === 1) throw "IMPORT_PASSWORD_REQUIRED";
        if (attempts === 2) throw "Import password is incorrect";
        return { total: 1, added: 1, replaced: 0, skipped: 0 };
      }
      return defaultBackend(cmd, args);
    });
    promptMock.mockResolvedValueOnce("bad").mockResolvedValueOnce("good");
    renderDialog("legacy");
    pick(fileNamed("AccountData.json"));
    expect(await screen.findByText("1 account(s) added")).toBeInTheDocument();
    expect(promptMock).toHaveBeenCalledTimes(2);
    expect(String(promptMock.mock.calls[1][0])).toContain("Wrong password");
    const sent = calls("import_old_account_data") as { password: string | null }[];
    expect(sent.map((c) => c.password)).toEqual([null, "bad", "good"]);
  });

  it("cancelling the second (wrong password) prompt also ends with `Import cancelled`", async () => {
    let attempts = 0;
    setInvokeHandler((cmd, args) => {
      if (cmd === "import_old_account_data") {
        attempts += 1;
        throw attempts === 1 ? "IMPORT_PASSWORD_REQUIRED" : "Import password is incorrect";
      }
      return defaultBackend(cmd, args);
    });
    promptMock.mockResolvedValueOnce("bad").mockResolvedValueOnce(null);
    renderDialog("legacy");
    pick(fileNamed("AccountData.json"));
    expect(await screen.findByText("Import cancelled")).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("cancelling the first password prompt imports nothing", async () => {
    setInvokeHandler((cmd, args) => {
      if (cmd === "import_old_account_data") throw "IMPORT_PASSWORD_REQUIRED";
      return defaultBackend(cmd, args);
    });
    promptAnswers.prompt = null;
    renderDialog("legacy");
    pick(fileNamed("AccountData.json"));
    expect(await screen.findByText("Import cancelled")).toBeInTheDocument();
    expect(calls("import_old_account_data")).toHaveLength(1);
  });

  it("any other backend error is shown as `Failed: <error>`", async () => {
    setInvokeHandler((cmd, args) => {
      if (cmd === "import_old_account_data") throw "File is not valid JSON";
      return defaultBackend(cmd, args);
    });
    renderDialog("legacy");
    pick(fileNamed("AccountData.json"));
    expect(await screen.findByText("Failed: File is not valid JSON")).toBeInTheDocument();
  });

  it("refuses another file name without calling the backend", async () => {
    renderDialog("legacy");
    pick(fileNamed("notes.json"));
    expect(await screen.findByText("Pick an AccountData.json file")).toBeInTheDocument();
    expect(calls("import_old_account_data")).toEqual([]);
    expect(calls("validate_cookie")).toEqual([]);
  });

  it("skipped records are counted; `Nothing was imported` appears only when the file had none", async () => {
    setInvokeHandler((cmd, args) => {
      if (cmd === "import_old_account_data") return { total: 2, added: 0, replaced: 0, skipped: 2 };
      return defaultBackend(cmd, args);
    });
    renderDialog("legacy");
    pick(fileNamed("AccountData.json"));
    expect(await screen.findByText("2 repeated or broken record(s) left out")).toBeInTheDocument();
    expect(screen.queryByText("Nothing was imported")).toBeNull();

    cleanup();
    resetTauriMocks();
    setInvokeHandler((cmd, args) => {
      if (cmd === "import_old_account_data") return { total: 0, added: 0, replaced: 0, skipped: 0 };
      return defaultBackend(cmd, args);
    });
    renderDialog("legacy");
    pick(fileNamed("AccountData.json"));
    expect(await screen.findByText("Nothing was imported")).toBeInTheDocument();
  });

  it("a saved_accounts.json (other manager) goes through validate_cookie/add_account, not import_old_account_data", async () => {
    known = { [cookie(1)]: { user_id: 11, name: "alpha" } };
    renderDialog("legacy");
    pick(fileNamed("saved_accounts.json", JSON.stringify({ accounts: { alpha: { username: "alpha", cookie: cookie(1), password: "pw-a" } } })));
    await screen.findByText("Added alpha");
    expect(calls("import_old_account_data")).toEqual([]);
    expect(calls("add_account")).toEqual([{ securityToken: cookie(1), username: "alpha", userId: 11, password: "pw-a" }]);
  });
});
