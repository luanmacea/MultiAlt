import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { PrivateServersSection, accountsWithAccess, groupPrivateServers, privateServerKey } from "./PrivateServersSection";
import { ServersTab } from "./ServersTab";
import { makeAccount, renderWithStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import { clearGameIdentityCache } from "../../hooks/useGameIdentity";
import type { PrivateServer } from "../../types";

const ACCOUNT_A = makeAccount({ UserID: 1001, Username: "alpha" });
const ACCOUNT_B = makeAccount({ UserID: 1002, Username: "bravo" });
const ACCOUNT_C = makeAccount({ UserID: 1003, Username: "charlie" });
const ACCOUNT_D = makeAccount({ UserID: 1004, Username: "delta" });

function vip(overrides: Partial<PrivateServer> = {}): PrivateServer {
  return {
    id: null,
    name: "Base",
    vipServerId: 91,
    accessCode: "aaaa-bbbb-cccc-dddd-eeee",
    maxPlayers: 12,
    playing: 2,
    owner: { id: 77, name: "owner77", displayName: "Owner Seven" },
    ...overrides,
  };
}

/** `get_private_servers` por conta; o valor `Error` vira falha daquela conta. */
function routePrivate(byAccount: Record<number, { data: PrivateServer[]; nextPageCursor?: string | null } | Error>) {
  setInvokeHandler((cmd, args) => {
    if (cmd === "get_private_servers") {
      const entry = byAccount[(args as { userId: number }).userId];
      if (entry instanceof Error) throw entry;
      return { nextPageCursor: null, ...(entry ?? { data: [] }) };
    }
    if (cmd === "start_server_scan") return 7;
    return undefined;
  });
}

function privateCalls() {
  return invokeMock.mock.calls.filter((call) => call[0] === "get_private_servers");
}

function renderSection(onJoin = vi.fn(), userIds = [1001, 1002], placeId = 606849621) {
  renderWithStore(<PrivateServersSection userIds={userIds} placeId={placeId} onJoin={onJoin} />, {
    accounts: [ACCOUNT_A, ACCOUNT_B],
  });
  return onJoin;
}

beforeEach(() => {
  resetTauriMocks();
  clearGameIdentityCache();
  localStorage.clear();
});

afterEach(cleanup);

describe("privateServerKey / accountsWithAccess", () => {
  it("identifies the same VIP seen by two accounts and keeps the selection order", () => {
    const entries = new Map([
      [1002, { servers: [vip()] }],
      [1001, { servers: [vip(), vip({ vipServerId: 92 })] }],
      [1003, { servers: [] }],
    ]);
    expect(privateServerKey(vip())).toBe("vip:91");
    expect(accountsWithAccess("vip:91", entries, [1001, 1002, 1003])).toEqual([1001, 1002]);
    expect(accountsWithAccess("vip:92", entries, [1001, 1002, 1003])).toEqual([1001]);
    expect(privateServerKey(vip({ vipServerId: null }))).toBe("code:aaaa-bbbb-cccc-dddd-eeee");
  });
});

describe("groupPrivateServers", () => {
  it("lists each server once, in the order first seen, with every selected account that sees it", () => {
    const entries = new Map([
      [1001, { servers: [vip(), vip({ vipServerId: 92, name: "Other" })] }],
      [1002, { servers: [vip()] }],
      [1003, { servers: [vip(), vip({ vipServerId: 93, name: "Third" })] }],
      [1004, { servers: [] }],
    ]);
    const groups = groupPrivateServers(entries, [1001, 1002, 1003, 1004]);
    expect(groups.map((g) => [g.key, g.holders])).toEqual([
      ["vip:91", [1001, 1002, 1003]],
      ["vip:92", [1001]],
      ["vip:93", [1003]],
    ]);
  });

  it("takes the first account's copy that has a join code", () => {
    const entries = new Map([
      [1001, { servers: [vip({ accessCode: null })] }],
      [1002, { servers: [vip()] }],
    ]);
    expect(groupPrivateServers(entries, [1001, 1002])[0].server.accessCode).toBe("aaaa-bbbb-cccc-dddd-eeee");
  });
});

describe("PrivateServersSection", () => {
  it("is closed by default and asks nothing until opened", async () => {
    routePrivate({ 1001: { data: [vip()] } });
    renderSection();
    await new Promise((r) => setTimeout(r, 500));
    expect(privateCalls()).toHaveLength(0);
    expect(screen.getByRole("button", { name: /Private servers/ })).toHaveAttribute("aria-expanded", "false");
  });

  it("lists each account's private servers with name, owner and players, one account at a time", async () => {
    routePrivate({ 1001: { data: [vip()] }, 1002: { data: [] } });
    renderSection();
    await userEvent.click(screen.getByRole("button", { name: /Private servers/ }));

    expect(await screen.findByText("Base")).toBeInTheDocument();
    expect(screen.getByText("by Owner Seven")).toBeInTheDocument();
    expect(screen.getByText("2/12")).toBeInTheDocument();
    expect(await screen.findByTestId("private-servers-none")).toHaveTextContent(
      "No private servers in this game: 1002"
    );
    expect(privateCalls().map((call) => (call[1] as { userId: number }).userId)).toEqual([1001, 1002]);
    expect(privateCalls()[0][1]).toEqual({ userId: 1001, placeId: 606849621, cursor: null });
  });

  it("shows one account's error without hiding the others", async () => {
    routePrivate({ 1001: new Error("Failed to get private servers (status 401)"), 1002: { data: [vip()] } });
    renderSection();
    await userEvent.click(screen.getByRole("button", { name: /Private servers/ }));

    expect(await screen.findByTestId("private-servers-error-1001")).toHaveTextContent(
      "1001: Error: Failed to get private servers (status 401)"
    );
    expect(await screen.findByText("Base")).toBeInTheDocument();
  });

  it("pages with Load more", async () => {
    let calls = 0;
    setInvokeHandler((cmd, args) => {
      if (cmd !== "get_private_servers") return undefined;
      calls++;
      const cursor = (args as { cursor: string | null }).cursor;
      return cursor === "page-2"
        ? { data: [vip({ vipServerId: 93, name: "Second page" })], nextPageCursor: null }
        : { data: [vip()], nextPageCursor: "page-2" };
    });
    renderSection(vi.fn(), [1001]);
    await userEvent.click(screen.getByRole("button", { name: /Private servers/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Load more" }));

    expect(await screen.findByText("Second page")).toBeInTheDocument();
    expect(screen.getByText("Base")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(calls).toBe(2);
  });

  it("joins with only the selected accounts that can see the server", async () => {
    routePrivate({ 1001: { data: [vip()] }, 1002: { data: [] } });
    const onJoin = renderSection();
    await userEvent.click(screen.getByRole("button", { name: /Private servers/ }));
    await screen.findByTestId("private-servers-none");

    await userEvent.click(screen.getByRole("button", { name: "Join with 1" }));
    expect(onJoin).toHaveBeenCalledWith(expect.objectContaining({ accessCode: "aaaa-bbbb-cccc-dddd-eeee" }), [1001]);
  });

  it("shows a VIP seen by several accounts once, with who can join and one Join for them", async () => {
    // O relato do dono: 4 contas, 3 veem o mesmo VIP — ele aparecia 3 vezes.
    routePrivate({ 1001: { data: [vip()] }, 1002: { data: [vip()] }, 1003: { data: [vip()] }, 1004: { data: [] } });
    const onJoin = vi.fn();
    renderWithStore(
      <PrivateServersSection
        userIds={[1001, 1002, 1003, 1004]}
        placeId={606849621}
        onJoin={onJoin}
        accountName={(id) => ({ 1001: "alpha", 1002: "bravo", 1003: "charlie", 1004: "delta" })[id] ?? null}
      />,
      { accounts: [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C, ACCOUNT_D] }
    );
    await userEvent.click(screen.getByRole("button", { name: /Private servers/ }));
    expect(await screen.findByTestId("private-servers-none")).toHaveTextContent("No private servers in this game: delta");

    expect(screen.getAllByText("Base")).toHaveLength(1);
    expect(screen.getByText("(1)")).toBeInTheDocument();
    const holders = screen.getByTestId("private-server-holders");
    expect(holders).toHaveTextContent("3 of your 4 accounts can join");
    expect(holders).toHaveAttribute("title", "alpha, bravo, charlie");
    const joins = screen.getAllByRole("button", { name: "Join with 3" });
    expect(joins).toHaveLength(1);
    await userEvent.click(joins[0]);
    expect(onJoin).toHaveBeenCalledWith(expect.objectContaining({ vipServerId: 91 }), [1001, 1002, 1003]);
  });

  it("the card layout also shows each server once", async () => {
    routePrivate({ 1001: { data: [vip()] }, 1002: { data: [vip()] } });
    renderWithStore(
      <PrivateServersSection userIds={[1001, 1002]} placeId={606849621} onJoin={vi.fn()} variant="cards" />,
      { accounts: [ACCOUNT_A, ACCOUNT_B] }
    );
    await userEvent.click(screen.getByRole("button", { name: /Private servers/ }));
    await waitFor(() => expect(screen.getByTestId("private-server-holders")).toHaveTextContent("All 2 accounts can join"));
    expect(screen.getAllByTestId("private-server-card")).toHaveLength(1);
  });

  it("names the owner and the account headers through accountName (the user's own accounts get the mask)", async () => {
    routePrivate({ 1001: { data: [vip()] } });
    renderWithStore(
      <PrivateServersSection
        userIds={[1001]}
        placeId={606849621}
        onJoin={vi.fn()}
        accountName={(id) => (id === 77 ? "My main" : id === 1001 ? "alpha" : null)}
      />,
      { accounts: [ACCOUNT_A] }
    );
    await userEvent.click(screen.getByRole("button", { name: /Private servers/ }));
    expect(await screen.findByText("by My main")).toBeInTheDocument();
    // Uma conta só: sem a linha "quem pode entrar" (seria redundante).
    expect(screen.queryByTestId("private-server-holders")).toBeNull();
  });

  it("a server without a join code cannot be joined", async () => {
    routePrivate({ 1001: { data: [vip({ accessCode: null })] } });
    renderSection(vi.fn(), [1001]);
    await userEvent.click(screen.getByRole("button", { name: /Private servers/ }));
    expect(await screen.findByRole("button", { name: "Join" })).toBeDisabled();
  });

  it("stops loading the remaining accounts when the section unmounts mid-load", async () => {
    // Troca de aba / fechar a seção no meio do carregamento não pode deixar o
    // laço por conta seguir chamando get_private_servers conta após conta.
    const calls: number[] = [];
    let resolveFirst: () => void = () => {};
    setInvokeHandler((cmd, args) => {
      if (cmd !== "get_private_servers") return undefined;
      const userId = (args as { userId: number }).userId;
      calls.push(userId);
      if (userId === 1001) {
        return new Promise<{ data: PrivateServer[]; nextPageCursor: null }>((res) => {
          resolveFirst = () => res({ data: [], nextPageCursor: null });
        });
      }
      return { data: [], nextPageCursor: null };
    });
    localStorage.setItem("ram_private_servers_open", "1");
    const { unmount } = renderWithStore(
      <PrivateServersSection userIds={[1001, 1002]} placeId={606849621} onJoin={vi.fn()} />,
      { accounts: [ACCOUNT_A, ACCOUNT_B] }
    );

    // Debounce passou e a 1ª conta já foi consultada (resposta ainda pendente).
    await waitFor(() => expect(calls).toEqual([1001]));
    // A seção some antes de a 1ª resposta chegar.
    unmount();
    resolveFirst();
    await new Promise((r) => setTimeout(r, 50));

    // O laço desistiu: a 2ª conta nunca foi consultada.
    expect(calls).toEqual([1001]);
  });

  it("remembers that it was opened", async () => {
    routePrivate({ 1001: { data: [] } });
    renderSection(vi.fn(), [1001]);
    await userEvent.click(screen.getByRole("button", { name: /Private servers/ }));
    cleanup();
    renderSection(vi.fn(), [1001]);
    expect(screen.getByRole("button", { name: /Private servers/ })).toHaveAttribute("aria-expanded", "true");
  });
});

describe("Choose Game Servers tab — private servers", () => {
  it("joins through the existing VIP path (joinVip + access code) with the accounts that have access", async () => {
    routePrivate({ 1001: { data: [vip()] }, 1002: { data: [vip()] } });
    const launchAll = vi.fn(async () => ({ ok: true }));
    renderWithStore(
      <ServersTab userIds={[1001, 1002]} placeId="606849621" setPlaceId={vi.fn()} launchAll={launchAll} />,
      { accounts: [ACCOUNT_A, ACCOUNT_B], selectedIds: new Set([1001, 1002]), selectedAccounts: [ACCOUNT_A, ACCOUNT_B] }
    );
    await userEvent.click(screen.getByRole("button", { name: /Private servers/ }));
    await waitFor(() => expect(screen.getByTestId("private-server-holders")).toHaveTextContent("All 2 accounts can join"));
    await userEvent.click(screen.getByRole("button", { name: "Join" }));

    await waitFor(() =>
      expect(launchAll).toHaveBeenCalledWith([1001, 1002], 606849621, "", undefined, {
        joinVip: true,
        linkCode: "aaaa-bbbb-cccc-dddd-eeee",
      })
    );
  });
});
