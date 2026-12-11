import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../store", async () => (await import("../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../test-utils/tauriMocks")).tauriEventMock());

const confirmJoin = vi.fn(async (_ids: number[]) => true);
vi.mock("./useJoinOnlineWarning", () => ({ useJoinOnlineWarning: () => confirmJoin }));
const confirm = vi.fn(async (_message: string) => true);
vi.mock("./usePrompt", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./usePrompt")>()),
  useConfirm: () => confirm,
}));

import { looksLikeJoinLink, useJoinLinkPaste } from "./useJoinFromLink";
import { useCliCommand } from "./useCliCommand";
import { makeAccount, setStore } from "../test-utils/renderWithStore";
import { emitTauriEvent, invokeMock, resetTauriMocks, setInvokeHandler } from "../test-utils/tauriMocks";

/**
 * Ideia 80 (02/12/2026): um usuário escreveu um AutoHotkey só para colar um link no MultiAlt e entrar. Agora colar um
 * link do Roblox fora de um campo pergunta e entra com as contas selecionadas; `--join <link>` faz o mesmo de fora.
 */
const ACCOUNTS = [makeAccount({ UserID: 11, Username: "alpha" }), makeAccount({ UserID: 22, Username: "bravo" })];
const VIP = "https://www.roblox.com/games/606849621/Jailbreak?privateServerLinkCode=abc123";

function paste(text: string, target: EventTarget = document.body) {
  const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  resetTauriMocks();
  confirmJoin.mockClear();
  confirmJoin.mockResolvedValue(true);
  confirm.mockClear();
  confirm.mockResolvedValue(true);
  setInvokeHandler((cmd) => {
    if (cmd === "resolve_join_link") return { kind: "private", placeId: 606849621, jobId: "", linkCode: "abc123", accessCode: null, launchData: null };
    return undefined;
  });
});

afterEach(cleanup);

describe("looksLikeJoinLink", () => {
  it("takes what the join-link parser takes and nothing else", () => {
    for (const ok of [
      VIP,
      "https://www.roblox.com/share?code=abc&type=ExperienceInvite",
      "roblox.com/games/1818/Classic",
      "https://www.roblox.com/games/start?placeId=1&gameInstanceId=x",
      "roblox://experiences/start?placeId=1",
      "https://ro.blox.com/Ebh5",
      "vip:abc123",
    ]) {
      expect(looksLikeJoinLink(ok), ok).toBe(true);
    }
    for (const no of [
      "",
      "hello world",
      "https://www.roblox.com/users/1/profile",
      "https://www.roblox.com/groups/1/x",
      "https://evil.example/games/1",
      "https://roblox.com.evil.example/games/1",
      `${VIP} extra`,
      `https://www.roblox.com/games/1/${"x".repeat(3000)}`,
    ]) {
      expect(looksLikeJoinLink(no), no).toBe(false);
    }
  });
});

describe("pasting a link anywhere in the app", () => {
  it("asks and joins with the selected accounts, through the normal launch", async () => {
    const store = setStore({ accounts: ACCOUNTS, selectedAccounts: ACCOUNTS });
    renderHook(() => useJoinLinkPaste());
    await act(async () => {
      paste(VIP);
    });
    await waitFor(() =>
      expect(store.launchMultiple).toHaveBeenCalledWith([11, 22], {
        placeId: "606849621",
        jobId: "",
        joinVip: true,
        linkCode: "abc123",
        launchData: undefined,
      })
    );
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("2"), false, expect.anything());
    expect(invokeMock).toHaveBeenCalledWith("resolve_join_link", { userId: 11, link: VIP });
    expect(confirmJoin).toHaveBeenCalledWith([11, 22]);
  });

  it("leaves pasting into a text field alone", async () => {
    const store = setStore({ accounts: ACCOUNTS, selectedAccounts: ACCOUNTS });
    renderHook(() => useJoinLinkPaste());
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    await act(async () => {
      paste(VIP, input);
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(store.launchMultiple).not.toHaveBeenCalled();
    input.remove();
  });

  it("ignores text that is not a join link, and says what to do with no account selected", async () => {
    const store = setStore({ accounts: ACCOUNTS, selectedAccounts: [] });
    renderHook(() => useJoinLinkPaste());
    await act(async () => {
      paste("just some text");
    });
    expect(store.addToast).not.toHaveBeenCalled();
    await act(async () => {
      paste(VIP);
    });
    expect(store.addToast).toHaveBeenCalledWith(expect.stringContaining("Select the accounts first"), "warn");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("does nothing when the person says no", async () => {
    confirm.mockResolvedValue(false);
    const store = setStore({ accounts: ACCOUNTS, selectedAccounts: ACCOUNTS });
    renderHook(() => useJoinLinkPaste());
    await act(async () => {
      paste(VIP);
    });
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(invokeMock).not.toHaveBeenCalledWith("resolve_join_link", expect.anything());
    expect(store.launchMultiple).not.toHaveBeenCalled();
  });
});

/** Um arraste de fora (navegador): `text/uri-list` e `text/plain`. */
function dragEvent(type: "dragover" | "drop", data: Record<string, string>, target: EventTarget = document.body) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
  const dataTransfer = {
    types: Object.keys(data),
    getData: (format: string) => data[format] ?? "",
    dropEffect: "none",
  };
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
  target.dispatchEvent(event);
  return event;
}

describe("dragging a game link onto the window (onda 3 do lote RAM+)", () => {
  it("asks and joins with the selected accounts, the same as pasting", async () => {
    const store = setStore({ accounts: ACCOUNTS, selectedAccounts: ACCOUNTS });
    renderHook(() => useJoinLinkPaste());
    const over = dragEvent("dragover", { "text/uri-list": VIP });
    // Sem isto o WebView2 não deixa soltar (e, solto, navegaria para o link).
    expect(over.defaultPrevented).toBe(true);
    let drop: Event | undefined;
    await act(async () => {
      drop = dragEvent("drop", { "text/uri-list": `# comentario\r\n${VIP}\r\n`, "text/plain": VIP });
    });
    expect(drop?.defaultPrevented).toBe(true);
    await waitFor(() => expect(store.launchMultiple).toHaveBeenCalledWith([11, 22], expect.objectContaining({ placeId: "606849621" })));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("2"), false, expect.anything());
    expect(invokeMock).toHaveBeenCalledWith("resolve_join_link", { userId: 11, link: VIP });
  });

  it("never lets a dropped link navigate the window, even when it is not a join link", async () => {
    const store = setStore({ accounts: ACCOUNTS, selectedAccounts: ACCOUNTS });
    renderHook(() => useJoinLinkPaste());
    let drop: Event | undefined;
    await act(async () => {
      drop = dragEvent("drop", { "text/uri-list": "https://example.com/" });
    });
    expect(drop?.defaultPrevented).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(store.launchMultiple).not.toHaveBeenCalled();
  });

  it("leaves drops that the screen already handled alone (account list, import)", async () => {
    const store = setStore({ accounts: ACCOUNTS, selectedAccounts: ACCOUNTS });
    renderHook(() => useJoinLinkPaste());
    const zone = document.createElement("div");
    zone.addEventListener("drop", (e) => e.preventDefault());
    document.body.appendChild(zone);
    await act(async () => {
      dragEvent("drop", { "text/plain": VIP }, zone);
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(store.launchMultiple).not.toHaveBeenCalled();
    zone.remove();
  });

  it("leaves a drop into a text field alone", async () => {
    setStore({ accounts: ACCOUNTS, selectedAccounts: ACCOUNTS });
    renderHook(() => useJoinLinkPaste());
    const input = document.createElement("input");
    document.body.appendChild(input);
    let drop: Event | undefined;
    await act(async () => {
      drop = dragEvent("drop", { "text/plain": VIP }, input);
    });
    expect(drop?.defaultPrevented).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    input.remove();
  });

  it("says what to do with no account selected", async () => {
    const store = setStore({ accounts: ACCOUNTS, selectedAccounts: [] });
    renderHook(() => useJoinLinkPaste());
    await act(async () => {
      dragEvent("drop", { "text/uri-list": VIP });
    });
    expect(store.addToast).toHaveBeenCalledWith(expect.stringContaining("Select the accounts first"), "warn");
  });
});

describe("--join <link> from the command line", () => {
  it("joins with the named account, or with the selected ones", async () => {
    const store = setStore({ accounts: ACCOUNTS, selectedAccounts: [ACCOUNTS[1]] });
    renderHook(() => useCliCommand());
    await act(async () => {});
    await act(async () => {
      emitTauriEvent("cli-command", { kind: "join", link: VIP, account: "alpha" });
    });
    await waitFor(() => expect(store.launchMultiple).toHaveBeenCalledWith([11], expect.objectContaining({ placeId: "606849621" })));
    await act(async () => {
      emitTauriEvent("cli-command", { kind: "join", link: VIP, account: null });
    });
    await waitFor(() => expect(store.launchMultiple).toHaveBeenCalledWith([22], expect.objectContaining({ joinVip: true })));
  });
});

/** Portão de dab5bbdb: o `--join` pergunta como o Ctrl+V, filtra o link e nada roda com o app trancado. */
describe("--join: the same question, the same filter, and nothing while locked", () => {
  it("asks before joining and does nothing when the person says no", async () => {
    confirm.mockResolvedValue(false);
    const store = setStore({ accounts: ACCOUNTS, selectedAccounts: ACCOUNTS });
    renderHook(() => useCliCommand());
    await act(async () => {});
    await act(async () => {
      emitTauriEvent("cli-command", { kind: "join", link: VIP, account: null });
    });
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining("2"), false, expect.anything()));
    expect(invokeMock).not.toHaveBeenCalledWith("resolve_join_link", expect.anything());
    expect(store.launchMultiple).not.toHaveBeenCalled();
  });

  it("never sends a link that is not a Roblox join link to the backend", async () => {
    const store = setStore({ accounts: ACCOUNTS, selectedAccounts: ACCOUNTS });
    renderHook(() => useCliCommand());
    await act(async () => {});
    await act(async () => {
      emitTauriEvent("cli-command", { kind: "join", link: "https://evil.example/x", account: null });
    });
    await waitFor(() => expect(store.addToast).toHaveBeenCalled());
    expect(confirm).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalledWith("resolve_join_link", expect.anything());
  });

  it("runs no command line request while the app is locked", async () => {
    const store = setStore({ accounts: ACCOUNTS, selectedAccounts: ACCOUNTS, appLocked: true });
    renderHook(() => useCliCommand());
    await act(async () => {});
    for (const command of [
      { kind: "join", link: VIP, account: null },
      { kind: "launch", account: "alpha" },
      { kind: "preset", name: "x" },
    ]) {
      await act(async () => {
        emitTauriEvent("cli-command", command);
      });
    }
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Unlock MultiAlt first", "warn"));
    expect(confirm).not.toHaveBeenCalled();
    expect(store.launchMultiple).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalledWith("get_launch_presets");
  });
});
