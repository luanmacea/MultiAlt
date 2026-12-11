import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { AccountList } from "./AccountList";
import { nextTryClock } from "../../utils/autoReconnect";
import { defaultSettings, makeAccount, setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeMap } from "../../test-utils/tauriMocks";
import { clearGameIdentityCache } from "../../hooks/useGameIdentity";
import { clearRobuxCache } from "../../hooks/useAccountRobux";
import { clearRootPlaceCache } from "../../hooks/useRootPlace";
import type { AutoReconnectEntry, ClientHealth, ClosedClient, CurrentSession, LastPlace } from "../../types";
import type { StoreValue } from "../../store";

/**
 * Tela de contas do redesign (12/11/2026): a grade é o padrão, cada card diz o
 * estado só com o que o app sabe, e o Play de cada conta entra no jogo pelo
 * caminho de launch de sempre (ou mostra a janela / abre a Choose Game).
 */

const BLOX = 6516141723;
const PETS = 8737899170;
/** "Life Sentence (New Player)": sub-place para onde o jogo teleporta quem entra. */
const LIFE_SUB = 112593144270962;
/** O raiz do Life Sentence (o place em que dá para entrar). */
const LIFE_ROOT = 13083893317;

const ACCOUNTS = [
  makeAccount({ UserID: 1, Username: "alpha", Group: "Main" }),
  makeAccount({ UserID: 2, Username: "bravo", Group: "Main" }),
  makeAccount({ UserID: 3, Username: "charlie", Group: "Main" }),
  makeAccount({ UserID: 4, Username: "delta", Group: "Main" }),
];

const GAMES: Record<number, string> = {
  [BLOX]: "Blox Fruits",
  [PETS]: "Pet Simulator 99",
  [LIFE_SUB]: "Life Sentence (New Player)",
  [LIFE_ROOT]: "Life Sentence",
};

/** `resolve_root_place` do backend: cada place é o raiz de si, menos o sub-place. */
const ROOTS: Record<number, number | null> = { [LIFE_SUB]: LIFE_ROOT };

function health(overrides: Partial<ClientHealth> = {}): ClientHealth {
  return { pid: 1, logFound: true, drop: null, inGame: true, ...overrides };
}

function renderList({
  sessions = [],
  lastPlaces = [],
  view,
  columns,
  roots = ROOTS,
  overrides = {},
}: {
  sessions?: CurrentSession[];
  lastPlaces?: LastPlace[];
  view?: "list" | "cards";
  columns?: string;
  /** Place → raiz; `null` = a pergunta falhou. Ausente = o place é o raiz. */
  roots?: Record<number, number | null>;
  overrides?: Partial<StoreValue>;
} = {}) {
  setInvokeMap({
    get_current_sessions: () => sessions,
    get_last_places: () => lastPlaces,
    resolve_root_place: (args: Record<string, unknown> | undefined) => {
      const placeId = Number(args?.placeId);
      return placeId in roots ? roots[placeId] : placeId;
    },
    get_robux: (args: Record<string, unknown> | undefined) => ({ 1: 1240, 2: 85 })[Number(args?.userId)] ?? 0,
    batched_get_game_info: (args: Record<string, unknown> | undefined) => ({
      placeId: Number(args?.placeId),
      universeId: 1,
      name: GAMES[Number(args?.placeId)] ?? null,
      iconUrl: null,
    }),
  });
  const settings = defaultSettings();
  if (view) settings.General.AccountListView = view;
  if (columns !== undefined) settings.General.AccountListColumns = columns;
  const store = setStore({ accounts: ACCOUNTS, settings, ...overrides });
  render(<AccountList />);
  return store;
}

function card(userId: number): HTMLElement {
  const el = document.querySelector(`[data-account-row='true'][data-user-id='${userId}']`);
  if (!el) throw new Error(`account ${userId} not rendered`);
  return el as HTMLElement;
}

function playButton(userId: number): HTMLElement {
  return within(card(userId)).getByTestId(`account-play-${userId}`);
}

beforeEach(() => {
  resetTauriMocks();
  clearGameIdentityCache();
  clearRobuxCache();
  clearRootPlaceCache();
});
afterEach(cleanup);

describe("Accounts grid — the default view", () => {
  it("draws cards for someone who never chose a view", () => {
    renderList();
    expect(card(1)).toHaveAttribute("data-variant", "card");
    expect(document.querySelector("[data-tour='accounts-list']")).toHaveAttribute("data-view", "grid");
  });

  it("an account in game shows the game and the time in it, with the green ring", async () => {
    renderList({
      sessions: [{ userId: 1, placeId: BLOX, jobId: "j", sinceMs: Date.now() - 134 * 60_000, privateServer: false }],
      overrides: { launchedByProgram: new Set([1]), clientHealth: new Map([[1, health()]]) },
    });
    const live = await within(card(1)).findByTestId("account-live-1");
    expect(live).toHaveAttribute("data-state", "ingame");
    expect(await within(live).findByText("Blox Fruits")).toBeInTheDocument();
    expect(within(live).getByText("2h 14m")).toBeInTheDocument();
    expect(card(1)).toHaveAttribute("data-ingame", "true");
    expect(card(1).querySelector("[data-ring='ingame']")).not.toBeNull();
  });

  /**
   * Revisão do redesign (13/11/2026): numa linha só com o foguete e o tempo,
   * o nome do jogo virava "Pet Simulator …" a 1440 px. O jogo ganha a linha.
   */
  it("gives the game its own line, the time the line below and the rocket a badge on the avatar", async () => {
    renderList({
      sessions: [{ userId: 1, placeId: BLOX, jobId: "j", sinceMs: Date.now() - 134 * 60_000, privateServer: false }],
      overrides: { launchedByProgram: new Set([1]), clientHealth: new Map([[1, health()]]) },
    });
    const live = await within(card(1)).findByTestId("account-live-1");
    const game = await within(live).findByText("Blox Fruits");
    const time = within(live).getByText("2h 14m");
    expect(game.parentElement).not.toContainElement(time);
    expect(within(live).queryByLabelText("Launched by MultiAlt")).toBeNull();
    expect(within(card(1)).getByLabelText("Launched by MultiAlt")).toHaveAttribute("data-status", "launched");
  });

  it("reconnecting counts down to the next try and says the attempt", () => {
    const entry: AutoReconnectEntry = {
      userId: 2,
      phase: "waiting",
      attempt: 2,
      nextAttemptAtMs: Date.now() + 12_000,
      reason: null,
      error: null,
      drop: { kind: "disconnected", reason: "connectionLost", code: 277, message: null, sinceMs: 1 },
    };
    renderList({ overrides: { autoReconnect: [entry] } });
    const live = within(card(2)).getByTestId("account-live-2");
    expect(live).toHaveAttribute("data-state", "reconnecting");
    expect(within(live).getByText(/^Reconnecting in 1[12]s$/)).toBeInTheDocument();
    expect(within(live).getByText("Attempt 2")).toBeInTheDocument();
  });

  // Sem teto de tentativas (ideia 55): a espera chega a 15 min e aparece como horário.
  it("a long wait shows the time of the next try, with no attempt cap", () => {
    const at = Date.now() + 14 * 60_000;
    const entry: AutoReconnectEntry = {
      userId: 2,
      phase: "waiting",
      attempt: 12,
      nextAttemptAtMs: at,
      reason: null,
      error: null,
      drop: { kind: "disconnected", reason: "connectionLost", code: 277, message: null, sinceMs: 1 },
    };
    renderList({ overrides: { autoReconnect: [entry] } });
    const live = within(card(2)).getByTestId("account-live-2");
    expect(within(live).getByText(`Reconnecting at ${nextTryClock(at)}`)).toBeInTheDocument();
    expect(within(live).getByText("Attempt 12")).toBeInTheDocument();
    expect(live.textContent).not.toMatch(/\d+\/\d+/);
  });

  it("an idle account says the human check left open, a dead session, or when it was last used", () => {
    const accounts = [
      makeAccount({ UserID: 1, Username: "alpha", HumanCheckAt: "2026-11-01T00:00:00Z" }),
      makeAccount({ UserID: 2, Username: "bravo", Valid: false }),
      makeAccount({ UserID: 3, Username: "charlie", LastUse: new Date(Date.now() - 11 * 86_400_000).toISOString() }),
    ];
    renderList({ overrides: { accounts } });
    expect(within(card(1)).getByText("Human check")).toBeInTheDocument();
    expect(within(card(2)).getByText("Invalid session", { selector: "span" })).toBeInTheDocument();
    expect(within(card(3)).getByText("11d ago")).toBeInTheDocument();
  });

  it("an account online by Roblox presence says so, with when it last played", () => {
    renderList({
      overrides: {
        accounts: [makeAccount({ UserID: 1, Username: "alpha", LastUse: new Date(Date.now() - 3 * 3_600_000).toISOString() })],
        presenceByUserId: new Map([[1, 1]]),
      },
    });
    expect(within(card(1)).getByText("Online")).toBeInTheDocument();
    expect(within(card(1)).getByText("played 3h ago")).toBeInTheDocument();
  });

  it("the group header counts who is in game and who is reconnecting", async () => {
    renderList({
      sessions: [{ userId: 1, placeId: BLOX, jobId: "j", sinceMs: Date.now() - 60_000, privateServer: false }],
      overrides: {
        launchedByProgram: new Set([1]),
        clientHealth: new Map([[1, health()]]),
        presenceByUserId: new Map([[3, 2]]),
        autoReconnect: [
          {
            userId: 2,
            phase: "launching",
            attempt: 1,
            nextAttemptAtMs: null,
            reason: null,
            error: null,
            drop: { kind: "crashed", reason: null, code: null, message: null, sinceMs: 1 },
          },
        ],
      },
    });
    const header = document.querySelector("[data-group-header='true']") as HTMLElement;
    expect(await within(header).findByText("2 in game")).toBeInTheDocument();
    expect(within(header).getByText("1 reconnecting")).toBeInTheDocument();
    expect(within(header).queryByText(/banned/)).not.toBeInTheDocument();
  });

  it("a collapsed group shows a stack of its avatars", () => {
    renderList({ overrides: { collapsedGroups: new Set(["Main"]) } });
    const header = document.querySelector("[data-group-header='true']") as HTMLElement;
    expect(header.querySelectorAll(".acct-stack .acct-ph")).toHaveLength(4);
  });
});

describe("Play — launches the account the most obvious way", () => {
  it("joins the account's last game, in any server, through the normal launch", async () => {
    const store = renderList({ lastPlaces: [{ userId: 3, placeId: PETS, at: 1 }] });
    await waitFor(() => expect(playButton(3)).toHaveAttribute("data-action", "join"));
    expect(await within(card(3)).findByRole("button", { name: "Play Pet Simulator 99 with charlie" })).toBeInTheDocument();
    await userEvent.click(playButton(3));
    expect(store.joinServer).toHaveBeenCalledWith(3, { placeId: String(PETS), jobId: "", launchData: "", askRobloxUpdate: true });
    // O Play não mexe na seleção.
    expect(store.handleSelect).not.toHaveBeenCalled();
    expect(store.setChooseGameOpen).not.toHaveBeenCalled();
  });

  /**
   * Teste de ponta a ponta de 13/11/2026: o histórico tinha `joined` no
   * "Life Sentence (New Player)", um sub-place em que o Roblox não deixa
   * entrar direto — o cliente ficou 7 min em "Launching experience". O Play
   * abre sempre o raiz do jogo.
   */
  it("a sub-place in the history plays the game's root place, and says so", async () => {
    const store = renderList({ lastPlaces: [{ userId: 3, placeId: LIFE_SUB, at: 1 }] });
    await waitFor(() => expect(playButton(3)).toHaveAttribute("data-action", "join"));
    expect(await within(card(3)).findByRole("button", { name: "Play Life Sentence with charlie" })).toBeInTheDocument();
    await userEvent.click(playButton(3));
    expect(store.joinServer).toHaveBeenCalledWith(3, { placeId: String(LIFE_ROOT), jobId: "", launchData: "", askRobloxUpdate: true });
    expect(store.joinServer).not.toHaveBeenCalledWith(3, expect.objectContaining({ placeId: String(LIFE_SUB) }));
  });

  it("when the game's root place can't be found, Play opens Choose Game with the account instead of guessing", async () => {
    const store = renderList({ lastPlaces: [{ userId: 3, placeId: LIFE_SUB, at: 1 }], roots: { [LIFE_SUB]: null } });
    await waitFor(() => expect(playButton(3)).toHaveAttribute("data-action", "join"));
    await userEvent.click(playButton(3));
    expect(store.joinServer).not.toHaveBeenCalled();
    expect(store.selectSingle).toHaveBeenCalledWith(3);
    expect(store.setChooseGameOpen).toHaveBeenCalledWith(true);
  });

  /**
   * No app de verdade (WebView2) a dica do Play saía como uma barra escura
   * vazia: era o `title` nativo. Agora é a dica do app, com o texto da ação.
   */
  it("hovering Play shows the app's tooltip with the action", async () => {
    renderList({ lastPlaces: [{ userId: 3, placeId: PETS, at: 1 }] });
    await within(card(3)).findByRole("button", { name: "Play Pet Simulator 99 with charlie" });
    expect(playButton(3)).not.toHaveAttribute("title");
    await userEvent.hover(playButton(3));
    const tip = await screen.findByRole("tooltip");
    expect(tip).toHaveTextContent("Play Pet Simulator 99 with charlie");
    expect(tip).toHaveClass("ui-tooltip");
  });

  it("with no game known, opens Choose Game with this account selected", async () => {
    const store = renderList();
    expect(playButton(4)).toHaveAttribute("data-action", "choose");
    await userEvent.click(playButton(4));
    expect(store.selectSingle).toHaveBeenCalledWith(4);
    expect(store.setChooseGameOpen).toHaveBeenCalledWith(true);
    expect(store.joinServer).not.toHaveBeenCalled();
  });

  it("an account already in game is not launched again: Play brings its window forward", async () => {
    const store = renderList({
      sessions: [{ userId: 1, placeId: BLOX, jobId: "j", sinceMs: Date.now(), privateServer: false }],
      lastPlaces: [{ userId: 1, placeId: BLOX, at: 1 }],
      overrides: { launchedByProgram: new Set([1]), clientHealth: new Map([[1, health()]]) },
    });
    expect(playButton(1)).toHaveAttribute("data-action", "focus");
    await userEvent.click(playButton(1));
    expect(store.focusRobloxClient).toHaveBeenCalledWith(1);
    expect(store.joinServer).not.toHaveBeenCalled();
  });

  it("a client that closed mid-game goes back to the same server", async () => {
    const closed: ClosedClient = {
      userId: 2,
      closedAtMs: Date.now() - 60_000,
      drop: { kind: "crashed", reason: null, code: null, message: null, sinceMs: 1 },
      placeId: BLOX,
      rejoin: { placeId: BLOX, jobId: "job-b", launchData: "", joinVip: false, linkCode: "" },
    };
    const store = renderList({ overrides: { closedClients: new Map([[2, closed]]) } });
    // Embaixo de "Closed" vai o jogo; o motivo fica no tooltip.
    const live = within(card(2)).getByTestId("account-live-2");
    expect(within(live).getByText("Closed")).toBeInTheDocument();
    expect(await within(live).findByText("Blox Fruits")).toBeInTheDocument();
    expect(live.getAttribute("title")).toMatch(/Blox Fruits/);
    await userEvent.click(playButton(2));
    expect(store.joinServer).toHaveBeenCalledWith(2, { placeId: String(BLOX), jobId: "job-b", launchData: "", askRobloxUpdate: true });
  });

  it("while the launch queue is opening the account, Play is off", () => {
    renderList({
      lastPlaces: [{ userId: 2, placeId: BLOX, at: 1 }],
      overrides: {
        launchQueue: {
          entries: [{ userId: 2, state: "queued", error: null, updatedAtMs: 1, placeId: BLOX, jobId: "" }],
          active: true,
          placeId: BLOX,
          jobId: "",
        },
      },
    });
    expect(playButton(2)).toBeDisabled();
    expect(playButton(2)).toHaveAttribute("data-action", "busy");
  });

  it("while reconnection waits, Play reconnects now", async () => {
    const store = renderList({
      overrides: {
        autoReconnect: [
          {
            userId: 2,
            phase: "waiting",
            attempt: 1,
            nextAttemptAtMs: Date.now() + 30_000,
            reason: null,
            error: null,
            drop: { kind: "crashed", reason: null, code: null, message: null, sinceMs: 1 },
          },
        ],
      },
    });
    await userEvent.click(playButton(2));
    expect(store.retryAutoReconnect).toHaveBeenCalledWith(2);
    expect(store.joinServer).not.toHaveBeenCalled();
  });

  it("the list row has the same Play, as a pill", async () => {
    const store = renderList({ view: "list", lastPlaces: [{ userId: 1, placeId: BLOX, at: 1 }] });
    expect(card(1)).toHaveAttribute("data-variant", "row");
    await waitFor(() => expect(playButton(1)).toHaveTextContent("Play"));
    await userEvent.click(playButton(1));
    expect(store.joinServer).toHaveBeenCalledWith(1, { placeId: String(BLOX), jobId: "", launchData: "", askRobloxUpdate: true });
  });
});

describe("Accounts list view — columns", () => {
  it("shows the last game dimmed for an idle account, and Robux only when asked", async () => {
    renderList({ view: "list", lastPlaces: [{ userId: 1, placeId: BLOX, at: 1 }] });
    expect(await within(card(1)).findByText("Blox Fruits")).toBeInTheDocument();
    expect(screen.getByText("Time in game")).toBeInTheDocument();
    expect(screen.queryByText("Robux")).not.toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("get_robux", expect.anything());
  });

  it("the last game of a sub-place is shown as the game Play opens (its root)", async () => {
    renderList({ view: "list", lastPlaces: [{ userId: 1, placeId: LIFE_SUB, at: 1 }] });
    expect(await within(card(1)).findByText("Life Sentence")).toBeInTheDocument();
    expect(within(card(1)).queryByText("Life Sentence (New Player)")).toBeNull();
    expect(await within(card(1)).findByRole("button", { name: "Play Life Sentence with alpha" })).toBeInTheDocument();
  });

  it("the Columns menu turns Robux on and saves the choice", async () => {
    renderList({ view: "list" });
    await userEvent.click(screen.getByTestId("account-columns"));
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Robux" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", {
        section: "General",
        key: "AccountListColumns",
        value: "game,time,robux,lastPlayed",
      })
    );
  });

  it("with Robux on, each row reads its balance", async () => {
    renderList({ view: "list", columns: "game,robux" });
    expect(await within(card(1)).findByText("1,240")).toBeInTheDocument();
    expect(await within(card(2)).findByText("85")).toBeInTheDocument();
    expect(screen.queryByText("Time in game")).not.toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("get_robux", { userId: 1 });
  });

  it("hidden names hide the balance too", async () => {
    renderList({ view: "list", columns: "robux", overrides: { hideUsernames: true } });
    await waitFor(() => expect(within(card(1)).getByText("****")).toBeInTheDocument());
  });
});

// Relato do dono (03/12/2026): depois de reabrir o app, "Account locked" voltava como "Offline". O resultado gravado
// da conferência volta para a lista (o store junta o gravado com o desta sessão) e diz de quando ele é.
describe("Accounts grid — the saved check result", () => {
  it("a locked account says when it was checked", async () => {
    const at = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const locked = { state: "locked" as const, until: null, note: null, punishment: null };
    setInvokeMap({ get_current_sessions: () => [], get_last_places: () => [] });
    setStore({
      accounts: [makeAccount({ UserID: 1, Username: "alpha", LastCheck: { At: at, Moderation: locked } })],
      settings: defaultSettings(),
      moderationByUserId: new Map([[1, locked]]),
    });
    render(<AccountList />);
    const line = card(1).querySelector(".acct-card-status") as HTMLElement;
    await waitFor(() => expect(line).toHaveTextContent("Account locked"));
    expect(line).toHaveTextContent("checked 2h ago");
  });

  it("without a saved check there is no 'checked' line", async () => {
    const locked = { state: "locked" as const, until: null, note: null, punishment: null };
    setInvokeMap({ get_current_sessions: () => [], get_last_places: () => [] });
    setStore({ accounts: [makeAccount({ UserID: 1, Username: "alpha" })], settings: defaultSettings(), moderationByUserId: new Map([[1, locked]]) });
    render(<AccountList />);
    const line = card(1).querySelector(".acct-card-status") as HTMLElement;
    await waitFor(() => expect(line).toHaveTextContent("Account locked"));
    expect(line).not.toHaveTextContent("checked");
  });
});
