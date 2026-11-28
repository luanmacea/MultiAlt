/**
 * B01 contract: the non-credential actions of Account Utilities — privacy
 * selects, friends/blocks, outfits, custom avatar JSON, universe places — and
 * the two pure parsers it exports. Pins command names and payload keys.
 * (The credential flows are in accountUtilsCredentials.contract.test.tsx.)
 * Nothing reaches the backend: every command is a mock.
 * See docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../../hooks/usePrompt", async () => (await import("../../../test-utils/promptMocks")).promptModuleMock());

import { AccountUtilsDialog, parseUniverseIdInput, validateAvatarJson } from "../../dialogs/AccountUtilsDialog";
import { makeAccount, setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";
import { confirmMock, promptAnswers, resetPromptMocks } from "../../../test-utils/promptMocks";

const ACCOUNT = makeAccount({ UserID: 42, Username: "ann", Alias: "Main" });
const calls = (cmd: string) => invokeMock.mock.calls.filter((c) => c[0] === cmd).map((c) => c[1]);

let invalidIds: number[] = [];

function renderDialog() {
  const store = setStore({ accounts: [ACCOUNT], selectedIds: new Set([42]), selectedAccounts: [ACCOUNT] });
  render(<AccountUtilsDialog open onClose={() => {}} />);
  return store;
}
const tab = (name: string) => userEvent.click(screen.getByRole("tab", { name }));

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  invalidIds = [];
  setInvokeHandler((cmd) => {
    switch (cmd) {
      case "get_account_email_verified":
        return true;
      case "get_private_server_invite_privacy":
        return "AllUsers";
      case "lookup_user":
        return { id: 777, name: "Target" };
      case "get_blocked_users":
        return [{ userId: 5, name: "blockedOne" }, { userId: 6, name: "blockedTwo" }];
      case "unblock_all_users":
        return 2;
      case "get_outfits":
        return [{ id: 31, name: "Casual" }];
      case "get_outfit_details":
        return { assets: [{ id: 1 }] };
      case "set_avatar":
        return invalidIds;
      case "get_universe_places":
        return [{ id: 9001, name: "Lobby" }];
      default:
        return undefined;
    }
  });
});
afterEach(cleanup);

describe("parseUniverseIdInput", () => {
  it.each([
    ["123", 123],
    ["  456  ", 456],
    ["https://www.roblox.com/places/1818/universes/configure?universeId=987654", 987654],
    ["https://x/y#UNIVERSEID=55", 55],
    ["https://create.roblox.com/dashboard/creations/experiences/555/overview", 555],
    ["", null],
    ["   ", null],
    ["abc", null],
    ["0", null],
    ["12abc", null],
    ["9007199254740993", null],
    ["https://www.roblox.com/games/1818/Some-Game", null],
  ])("%j -> %s", (text, expected) => {
    expect(parseUniverseIdInput(text)).toBe(expected);
  });
});

describe("validateAvatarJson", () => {
  const t = (s: string) => s;
  it("is empty for blank text and for an object with an assets array", () => {
    expect(validateAvatarJson("", t)).toBe("");
    expect(validateAvatarJson("   ", t)).toBe("");
    expect(validateAvatarJson('{"assets":[{"id":1818}]}', t)).toBe("");
    expect(validateAvatarJson('{"assets":[]}', t)).toBe("");
  });
  it.each(["{", "nope", '{"assets":[}'])("%j is not valid JSON", (text) => {
    expect(validateAvatarJson(text, t)).toBe("That is not valid JSON — check the commas, braces and quotes.");
  });
  it.each(["{}", "[]", "null", "5", '{"assets":5}', '{"assets":{}}'])("%j lacks an assets array", (text) => {
    expect(validateAvatarJson(text, t)).toContain('Expected an object with an "assets" array');
  });
});

describe("Account Utilities — Profile tab privacy", () => {
  it("Follow Privacy sends {userId, privacy} as the numeric code and reloads the list", async () => {
    const store = renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Follow Privacy" }));
    await userEvent.click(await screen.findByRole("button", { name: "Friends" }));
    await waitFor(() => expect(calls("set_follow_privacy")).toEqual([{ userId: 42, privacy: "3" }]));
    expect(store.loadAccounts).toHaveBeenCalled();
  });

  it("Private Servers sends {userId, privacy} as AllUsers / Friends / NoOne and toasts", async () => {
    const store = renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Private Servers" }));
    await userEvent.click(await screen.findByRole("button", { name: "No one" }));
    await waitFor(() => expect(calls("set_private_server_invite_privacy")).toEqual([{ userId: 42, privacy: "NoOne" }]));
    expect(store.addToast).toHaveBeenCalledWith("Updated who can join private servers");
  });
});

describe("Account Utilities — Social tab", () => {
  async function typeTarget() {
    await tab("Social");
    await userEvent.type(screen.getByPlaceholderText("Username"), "  Target ");
  }

  it("Add Friend looks the user up (trimmed) then sends {userId, targetUserId}", async () => {
    const store = renderDialog();
    await typeTarget();
    await userEvent.click(screen.getByRole("button", { name: "Add Friend" }));
    await waitFor(() => expect(calls("send_friend_request")).toEqual([{ userId: 42, targetUserId: 777 }]));
    expect(calls("lookup_user")).toEqual([{ username: "Target" }]);
    expect(store.addToast).toHaveBeenCalledWith("Target got your friend request");
  });

  it("Block sends {userId, targetUserId}", async () => {
    renderDialog();
    await typeTarget();
    await userEvent.click(screen.getByRole("button", { name: "Block" }));
    await waitFor(() => expect(calls("block_user")).toEqual([{ userId: 42, targetUserId: 777 }]));
  });

  it("an unknown user stops before any action and says so", async () => {
    setInvokeHandler((cmd) => {
      if (cmd === "lookup_user") throw "not found";
      return undefined;
    });
    const store = renderDialog();
    await typeTarget();
    await userEvent.click(screen.getByRole("button", { name: "Block" }));
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("No such user: not found"));
    expect(calls("block_user")).toEqual([]);
  });

  it("an empty username does nothing", async () => {
    renderDialog();
    await tab("Social");
    await userEvent.click(screen.getByRole("button", { name: "Block" }));
    expect(calls("lookup_user")).toEqual([]);
  });

  it("View blocked users reads {userId}; Unblock sends {userId, targetUserId}; Unblock All asks first", async () => {
    renderDialog();
    await tab("Social");
    await userEvent.click(screen.getByRole("button", { name: "View blocked users" }));
    expect(await screen.findByText("blockedOne")).toBeInTheDocument();
    expect(calls("get_blocked_users")).toEqual([{ userId: 42 }]);

    await userEvent.click(screen.getAllByRole("button", { name: "Unblock" })[0]);
    await waitFor(() => expect(calls("unblock_user")).toEqual([{ userId: 42, targetUserId: 5 }]));

    await userEvent.click(screen.getByRole("button", { name: "Unblock everyone (1)" }));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(calls("unblock_all_users")).toEqual([]);
    promptAnswers.confirm = true;
    await userEvent.click(screen.getByRole("button", { name: "Unblock everyone (1)" }));
    await waitFor(() => expect(calls("unblock_all_users")).toEqual([{ userId: 42 }]));
  });
});

describe("Account Utilities — Avatar tab", () => {
  it("Load Outfits looks the user up and lists outfits by {targetUserId}; Wear Outfit applies the details with {userId, avatarJson}", async () => {
    const store = renderDialog();
    await tab("Avatar");
    expect((screen.getByPlaceholderText("Username") as HTMLInputElement).value).toBe("ann");
    await userEvent.click(screen.getByRole("button", { name: "Load Outfits" }));
    await userEvent.click(await screen.findByRole("button", { name: "Casual" }));
    expect(calls("get_outfits")).toEqual([{ targetUserId: 777 }]);
    await userEvent.click(screen.getByRole("button", { name: "Wear Outfit" }));
    await waitFor(() => expect(calls("set_avatar")).toEqual([{ userId: 42, avatarJson: { assets: [{ id: 1 }] } }]));
    expect(calls("get_outfit_details")).toEqual([{ outfitId: 31 }]);
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Outfit applied"));
  });

  it("when Roblox rejects some assets the missing-assets screen opens with the account name and ids", async () => {
    invalidIds = [11, 12];
    const store = renderDialog();
    await tab("Avatar");
    await userEvent.click(screen.getByRole("button", { name: "Load Outfits" }));
    await userEvent.click(await screen.findByRole("button", { name: "Casual" }));
    await userEvent.click(screen.getByRole("button", { name: "Wear Outfit" }));
    await waitFor(() => expect(store.setMissingAssets).toHaveBeenCalledWith({ userId: 42, username: "Main", assetIds: [11, 12] }));
  });

  it("Custom Avatar JSON: invalid text shows the reason, disables Apply and calls nothing; valid text sends the PARSED object", async () => {
    renderDialog();
    await tab("Avatar");
    const box = screen.getByLabelText("Avatar as JSON");
    fireEvent.change(box, { target: { value: "{oops" } });
    expect(await screen.findByText("That is not valid JSON — check the commas, braces and quotes.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply Avatar JSON" })).toBeDisabled();
    expect(calls("set_avatar")).toEqual([]);

    fireEvent.change(box, { target: { value: '{"assets":[{"id":1818}]}' } });
    await userEvent.click(screen.getByRole("button", { name: "Apply Avatar JSON" }));
    await waitFor(() => expect(calls("set_avatar")).toEqual([{ userId: 42, avatarJson: { assets: [{ id: 1818 }] } }]));
  });
});

describe("Account Utilities — Places tab", () => {
  it("Load Places sends {universeId, userId}; picking a place sets the Place ID", async () => {
    const store = renderDialog();
    await tab("Places");
    await userEvent.type(screen.getByPlaceholderText("Universe ID"), "555");
    await userEvent.click(screen.getByRole("button", { name: "Load Places" }));
    await userEvent.click(await screen.findByRole("button", { name: /Lobby/ }));
    expect(calls("get_universe_places")).toEqual([{ universeId: 555, userId: 42 }]);
    expect(store.setPlaceId).toHaveBeenCalledWith("9001");
    expect(store.addToast).toHaveBeenCalledWith("The place is now 9001");
  });

  it("an input with no Universe ID explains what is missing and calls nothing", async () => {
    const store = renderDialog();
    await tab("Places");
    await userEvent.type(screen.getByPlaceholderText("Universe ID"), "not an id");
    await userEvent.click(screen.getByRole("button", { name: "Load Places" }));
    expect(calls("get_universe_places")).toEqual([]);
    expect(String((store.addToast as ReturnType<typeof vi.fn>).mock.calls[0][0])).toContain("Couldn't find a Universe ID");
  });
});
