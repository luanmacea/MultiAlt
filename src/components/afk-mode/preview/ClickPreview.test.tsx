import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());

import { ClicksTab } from "../ClicksTab";
import type { AfkStatus, StoreValue } from "../../../store";
import { defaultSettings, makeAccount, setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";
import afkKeyCases from "../clicks/afkKeyCases.json";

const SHOT = { width: 640, height: 360, sourceWidth: 1280, sourceHeight: 720, pngBase64: "iVBORw0KGgo=" };

const CLICK_INI = {
  ...defaultSettings(),
  Afk: { IntervalMinutes: "10", Key: "", Mode: "click", ClickX: "50", ClickY: "50" },
};

function afkStatus(overrides: Partial<AfkStatus> = {}): AfkStatus {
  return {
    active: false,
    startedAtMs: null,
    intervalSeconds: 600,
    key: "",
    mode: "click",
    clickX: 50,
    clickY: 50,
    accounts: [],
    ...overrides,
  };
}

let snapshotReply: () => unknown;

function renderTab(overrides: Partial<StoreValue> = {}) {
  const store = setStore({
    accounts: [makeAccount({ UserID: 11, Username: "alpha" }), makeAccount({ UserID: 22, Username: "bravo" })],
    launchedByProgram: new Set([11, 22]),
    afkKeys: afkKeyCases.baseKeys,
    afkStatus: afkStatus(),
    settings: CLICK_INI,
    ...overrides,
  });
  render(<ClicksTab />);
  return { store };
}

function snapshotCalls() {
  return invokeMock.mock.calls.filter((c) => c[0] === "window_snapshot");
}

async function turnPreviewOn() {
  await userEvent.click(screen.getByRole("button", { name: "Preview" }));
}

/** A imagem desenhada em 400×200 a partir de (100, 50). */
function placeOverlay() {
  const overlay = document.querySelector(".snap-overlay") as HTMLElement;
  overlay.getBoundingClientRect = () =>
    ({ left: 100, top: 50, width: 400, height: 200, right: 500, bottom: 250, x: 100, y: 50, toJSON: () => ({}) }) as DOMRect;
}

function drag(marker: HTMLElement, x: number, y: number) {
  fireEvent.pointerDown(marker, { pointerId: 1, button: 0, buttons: 1, clientX: 300, clientY: 150 });
  fireEvent.pointerMove(marker, { pointerId: 1, buttons: 1, clientX: x, clientY: y });
  fireEvent.pointerUp(marker, { pointerId: 1, button: 0, buttons: 0, clientX: x, clientY: y });
}

beforeEach(() => {
  resetTauriMocks();
  snapshotReply = () => SHOT;
  setInvokeHandler((cmd) => (cmd === "window_snapshot" ? snapshotReply() : undefined));
});

afterEach(cleanup);

describe("AFK clicks — pré-visualização do ponto (grátis)", () => {
  it("vem desligada e não tira foto até a pessoa pedir", async () => {
    renderTab();
    expect(screen.getByRole("button", { name: "Preview" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("afk-click-preview")).not.toBeInTheDocument();
    expect(snapshotCalls()).toHaveLength(0);
  });

  it("ligada, mostra a foto da conta escolhida com o ponto em cima", async () => {
    renderTab();
    await turnPreviewOn();
    expect(await screen.findByRole("img", { name: "Picture of alpha's Roblox window" })).toBeInTheDocument();
    expect(snapshotCalls()[0][1]).toEqual({ userId: 11, maxWidth: 640 });
    const point = screen.getByTestId("afk-preview-point");
    expect(point).toHaveStyle({ left: "50%", top: "50%" });
    expect(screen.getByText("Updated just now")).toBeInTheDocument();
    // Não é PRO: sem selo nem trava.
    expect(screen.getByTestId("afk-click-preview").querySelector("[data-pro-badge]")).toBeNull();
  });

  it("arrastar o ponto grava o ponto padrão, o mesmo que o Mark grava", async () => {
    const { store } = renderTab();
    await turnPreviewOn();
    await screen.findByRole("img", { name: /alpha/ });
    placeOverlay();
    drag(screen.getByTestId("afk-preview-point"), 200, 100);
    expect(store.updateSetting).toHaveBeenCalledWith("Afk", "ClickX", "25");
    expect(store.updateSetting).toHaveBeenCalledWith("Afk", "ClickY", "25");
    expect(await screen.findByText("25% × 25%")).toBeInTheDocument();
  });

  it("as setas mexem o ponto e gravam", async () => {
    const { store } = renderTab();
    await turnPreviewOn();
    await screen.findByRole("img", { name: /alpha/ });
    fireEvent.keyDown(screen.getByTestId("afk-preview-point"), { key: "ArrowRight" });
    expect(store.updateSetting).toHaveBeenCalledWith("Afk", "ClickX", "51");
  });

  it("clicar no ponto já o deixa pronto para as setas (sem precisar de Tab; achado no teste real)", async () => {
    renderTab();
    await turnPreviewOn();
    await screen.findByRole("img", { name: /alpha/ });
    placeOverlay();
    const point = screen.getByTestId("afk-preview-point");
    fireEvent.pointerDown(point, { pointerId: 1, button: 0, buttons: 1, clientX: 300, clientY: 150 });
    fireEvent.pointerUp(point, { pointerId: 1, button: 0, buttons: 0, clientX: 300, clientY: 150 });
    expect(document.activeElement).toBe(point);
  });

  it("a foto grande nunca fica mais alta que a janela do app", async () => {
    const { SnapshotStage } = await import("./SnapshotStage");
    const { container } = render(
      <SnapshotStage
        title="alpha"
        size="lg"
        snapshot={{ status: "ready", shot: { ...SHOT, width: 800, height: 600 }, takenAt: Date.now(), error: null } as never}
        onRefresh={() => undefined}
      />,
    );
    const image = container.querySelector(".snap-image") as HTMLElement;
    expect(image.style.maxWidth).toContain("100vh");
    expect(image.style.maxWidth).toContain("800 / 600");
  });

  it("conta com ponto próprio: arrastar muda o dela, e o padrão aparece tracejado", async () => {
    const own = makeAccount({ UserID: 11, Username: "alpha", Fields: { AfkClickX: "10", AfkClickY: "90" } });
    const { store } = renderTab({ accounts: [own, makeAccount({ UserID: 22, Username: "bravo" })] });
    await turnPreviewOn();
    await screen.findByRole("img", { name: /alpha/ });
    expect(screen.getByTestId("afk-preview-default-point")).toHaveAttribute("data-dashed", "true");
    expect(screen.getByTestId("afk-preview-point")).toHaveStyle({ left: "10%", top: "90%" });
    placeOverlay();
    drag(screen.getByTestId("afk-preview-point"), 500, 50);
    expect(store.updateAccount).toHaveBeenCalledWith(
      expect.objectContaining({ UserID: 11, Fields: { AfkClickX: "100", AfkClickY: "0" } })
    );
    expect(store.updateSetting).not.toHaveBeenCalledWith("Afk", "ClickX", expect.anything());
  });

  it("trocar de conta tira a foto da outra", async () => {
    renderTab();
    await turnPreviewOn();
    await screen.findByRole("img", { name: /alpha/ });
    await userEvent.click(screen.getByRole("button", { name: "Account to preview" }));
    const list = document.querySelector(".ui-popover") as HTMLElement;
    await userEvent.click(within(list).getByRole("button", { name: "bravo" }));
    expect(await screen.findByRole("img", { name: "Picture of bravo's Roblox window" })).toBeInTheDocument();
    expect(snapshotCalls()[snapshotCalls().length - 1]?.[1]).toEqual({ userId: 22, maxWidth: 640 });
  });

  it("sem conta aberta pelo app, diz como ter uma e não pede foto", async () => {
    renderTab({ launchedByProgram: new Set() });
    await turnPreviewOn();
    expect(screen.getByText("Open an account with the app to see its window here.")).toBeInTheDocument();
    expect(snapshotCalls()).toHaveLength(0);
  });

  it("conta no modo sem cliente aberto: diz isso e não pede foto", async () => {
    renderTab({
      launchedByProgram: new Set(),
      afkStatus: afkStatus({
        active: true,
        startedAtMs: 1,
        accounts: [{ userId: 11, lastSendAtMs: 1, nextSendAtMs: 2, sends: 0, lastError: null, lastErrorCode: null }],
      }),
    });
    await turnPreviewOn();
    expect(screen.getByText("alpha has no Roblox client open right now.")).toBeInTheDocument();
    expect(snapshotCalls()).toHaveLength(0);
  });

  it("janela minimizada: diz o que fazer, e o Refresh tenta de novo", async () => {
    snapshotReply = () => {
      throw "minimized";
    };
    renderTab();
    await turnPreviewOn();
    expect(await screen.findByText("The window is minimized. Restore it, then refresh.")).toBeInTheDocument();
    snapshotReply = () => SHOT;
    await userEvent.click(screen.getByRole("button", { name: "Refresh the preview" }));
    expect(await screen.findByRole("img", { name: /alpha/ })).toBeInTheDocument();
    expect(snapshotCalls()).toHaveLength(2);
  });

  it("o \"Updated\" conta os segundos desde a foto", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderTab();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(screen.getByRole("button", { name: "Preview" }));
      await screen.findByRole("img", { name: /alpha/ });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      await waitFor(() => expect(screen.getByText(/Updated [56] s ago/)).toBeInTheDocument());
    } finally {
      vi.useRealTimers();
    }
  });

  it("com o modo ligado, o ponto padrão não se arrasta (como o Mark)", async () => {
    const { store } = renderTab({
      afkStatus: afkStatus({
        active: true,
        startedAtMs: 1,
        accounts: [{ userId: 11, lastSendAtMs: 1, nextSendAtMs: 2, sends: 0, lastError: null, lastErrorCode: null }],
      }),
    });
    await turnPreviewOn();
    await screen.findByRole("img", { name: /alpha/ });
    placeOverlay();
    drag(screen.getByTestId("afk-preview-point"), 200, 100);
    fireEvent.keyDown(screen.getByTestId("afk-preview-point"), { key: "ArrowRight" });
    expect(store.updateSetting).not.toHaveBeenCalledWith("Afk", "ClickX", expect.anything());
    expect(screen.getByText("Turn AFK mode off to move the point for all accounts.")).toBeInTheDocument();
  });
});
