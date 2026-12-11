import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());

import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";
import type { Rect } from "./previewLayout";
import { MINIMIZED_RECHECK_MS, SCROLL_IDLE_MS, SNAPSHOT_REFRESH_MS, useSessionPreview, type PreviewCellState } from "./useSessionPreview";

const SHOT = { width: 480, height: 270, sourceWidth: 1280, sourceHeight: 720, pngBase64: "AAAA" };

let frames: FrameRequestCallback[] = [];
function flushFrame() {
  const run = frames;
  frames = [];
  for (const cb of run) cb(0);
}

function rectOf(el: HTMLElement, r: Rect) {
  el.getBoundingClientRect = () =>
    ({ x: r.x, y: r.y, left: r.x, top: r.y, width: r.width, height: r.height, right: r.x + r.width, bottom: r.y + r.height, toJSON: () => ({}) }) as DOMRect;
}

let latest: ReadonlyMap<number, PreviewCellState> = new Map();
let viewport: Rect | null = { x: 0, y: 0, width: 800, height: 600 };

function Harness({ enabled, cells, liveMinimized = false }: { enabled: boolean; cells: ReadonlyMap<number, HTMLElement>; liveMinimized?: boolean }) {
  latest = useSessionPreview({ enabled, cells, viewport: () => viewport, liveMinimized });
  return null;
}

function cell(userId: number, r: Rect) {
  const el = document.createElement("div");
  rectOf(el, r);
  document.body.appendChild(el);
  return [userId, el] as const;
}

function setCalls() {
  return invokeMock.mock.calls.filter((c) => c[0] === "session_preview_set").map((c) => (c[1] as { cells: unknown[] }).cells);
}
function lastSet() {
  const calls = setCalls();
  return calls[calls.length - 1];
}
function count(cmd: string) {
  return invokeMock.mock.calls.filter((c) => c[0] === cmd).length;
}

async function settle() {
  await act(async () => {
    flushFrame();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

let setReply: () => unknown;
let shotReply: (args: unknown) => unknown;

beforeEach(() => {
  resetTauriMocks();
  frames = [];
  viewport = { x: 0, y: 0, width: 800, height: 600 };
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
  setReply = () => ({ shown: 1, minimized: [] });
  shotReply = () => SHOT;
  setInvokeHandler((cmd, args) => {
    if (cmd === "session_preview_set") return setReply();
    if (cmd === "window_snapshot") return shotReply(args);
    return undefined;
  });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useSessionPreview", () => {
  it("sends physical cells scaled by devicePixelRatio", async () => {
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1.25 });
    render(<Harness enabled cells={new Map([cell(5, { x: 0, y: 0, width: 320, height: 180 })])} />);
    await settle();
    expect(lastSet()).toEqual([{ userId: 5, x: 0, y: 0, width: 400, height: 225 }]);
    expect(latest.get(5)?.mode).toBe("live");
  });

  it("freezes a cell under an open menu", async () => {
    const cells = new Map([cell(5, { x: 0, y: 0, width: 320, height: 180 }), cell(6, { x: 400, y: 0, width: 320, height: 180 })]);
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    rectOf(menu, { x: 100, y: 50, width: 100, height: 100 });
    document.body.appendChild(menu);
    render(<Harness enabled cells={cells} />);
    await settle();
    expect(lastSet()).toEqual([{ userId: 6, x: 400, y: 0, width: 320, height: 180 }]);
    expect(latest.get(5)?.mode).toBe("frozen");
  });

  it("freezes every cell while a modal backdrop is open, even one outside the dialog box", async () => {
    const cells = new Map([cell(5, { x: 0, y: 0, width: 320, height: 180 }), cell(6, { x: 400, y: 0, width: 320, height: 180 })]);
    render(<Harness enabled cells={cells} />);
    await settle();
    expect(lastSet()).toHaveLength(2);
    const layer = document.createElement("div");
    layer.className = "modal-layer";
    const box = document.createElement("div");
    box.setAttribute("role", "dialog");
    rectOf(box, { x: 100, y: 50, width: 100, height: 100 });
    layer.appendChild(box);
    document.body.appendChild(layer);
    await act(async () => {
      await Promise.resolve();
    });
    await settle();
    expect(lastSet()).toEqual([]);
    expect(latest.get(6)?.mode).toBe("frozen");
    layer.remove();
    await act(async () => {
      await Promise.resolve();
    });
    await settle();
    expect(lastSet()).toHaveLength(2);
  });

  it("freezes a cell scrolled under the page header", async () => {
    viewport = { x: 0, y: 120, width: 800, height: 480 };
    render(<Harness enabled cells={new Map([cell(5, { x: 0, y: 100, width: 320, height: 180 })])} />);
    await settle();
    expect(latest.get(5)?.mode).toBe("frozen");
    expect(lastSet()).toEqual([]);
  });

  it("clears when disabled, unmounted or the window is hidden", async () => {
    const cells = new Map([cell(5, { x: 0, y: 0, width: 320, height: 180 })]);
    const { rerender, unmount } = render(<Harness enabled cells={cells} />);
    await settle();
    rerender(<Harness enabled={false} cells={cells} />);
    expect(count("session_preview_clear")).toBe(1);

    rerender(<Harness enabled cells={cells} />);
    await settle();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(count("session_preview_clear")).toBe(2);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });

    unmount();
    expect(count("session_preview_clear")).toBe(3);
  });

  it("a failed snapshot leaves the placeholder and never toasts", async () => {
    shotReply = () => {
      throw new Error("blank");
    };
    render(<Harness enabled cells={new Map([cell(5, { x: 0, y: 0, width: 320, height: 180 })])} />);
    await settle();
    expect(count("window_snapshot")).toBe(1);
    expect(latest.get(5)?.snapshot).toBeNull();
  });

  it("a minimized account keeps its last snapshot and is tagged", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    render(<Harness enabled cells={new Map([cell(7, { x: 0, y: 0, width: 320, height: 180 })])} />);
    await settle();
    expect(latest.get(7)?.snapshot).toBe("data:image/png;base64,AAAA");
    setReply = () => ({ shown: 0, minimized: [7] });
    await act(async () => {
      vi.advanceTimersByTime(SNAPSHOT_REFRESH_MS);
    });
    await settle();
    expect(latest.get(7)).toMatchObject({ snapshot: "data:image/png;base64,AAAA", minimized: true });
    expect(count("window_snapshot")).toBe(1);
  });

  it("a restored account is picked up within the quick recheck, not the 10 s refresh", async () => {
    // Root cause of the slow comeback: while minimized the cell sent the same
    // payload every time, so nothing asked the backend again until the 10 s
    // refresh. The minimized cell now rechecks quickly (without new snapshots).
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    setReply = () => ({ shown: 0, minimized: [7] });
    render(<Harness enabled cells={new Map([cell(7, { x: 0, y: 0, width: 320, height: 180 })])} />);
    await settle();
    expect(latest.get(7)?.minimized).toBe(true);
    const shots = count("window_snapshot");
    setReply = () => ({ shown: 1, minimized: [] });
    await act(async () => {
      vi.advanceTimersByTime(MINIMIZED_RECHECK_MS);
    });
    await settle();
    expect(MINIMIZED_RECHECK_MS).toBeLessThan(1000);
    expect(latest.get(7)?.minimized).toBe(false);
    expect(count("window_snapshot")).toBe(shots + 1);
  });

  it("the quick recheck only runs while someone is minimized", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    render(<Harness enabled cells={new Map([cell(7, { x: 0, y: 0, width: 320, height: 180 })])} />);
    await settle();
    const before = setCalls().length;
    await act(async () => {
      vi.advanceTimersByTime(MINIMIZED_RECHECK_MS * 5);
    });
    await settle();
    expect(setCalls().length).toBe(before);
  });

  it("changing the live-minimized option asks the backend again at once", async () => {
    const cells = new Map([cell(7, { x: 0, y: 0, width: 320, height: 180 })]);
    const { rerender } = render(<Harness enabled cells={cells} liveMinimized={false} />);
    await settle();
    const before = setCalls().length;
    rerender(<Harness enabled cells={cells} liveMinimized />);
    await settle();
    expect(setCalls().length).toBe(before + 1);
  });

  it("measures at most once per frame", async () => {
    const [id, el] = cell(5, { x: 0, y: 0, width: 320, height: 180 });
    render(<Harness enabled cells={new Map([[id, el]])} />);
    await settle();
    const before = setCalls().length;
    rectOf(el, { x: 10, y: 0, width: 320, height: 180 });
    for (let i = 0; i < 10; i++) window.dispatchEvent(new Event("resize"));
    await settle();
    expect(setCalls().length).toBe(before + 1);
  });

  it("hides every thumbnail while scrolling and resumes after idle", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    render(<Harness enabled cells={new Map([cell(5, { x: 0, y: 0, width: 320, height: 180 })])} />);
    await settle();
    act(() => {
      document.dispatchEvent(new Event("scroll"));
    });
    await settle();
    expect(lastSet()).toEqual([]);
    expect(latest.get(5)?.mode).toBe("frozen");
    const during = setCalls().length;
    await act(async () => {
      vi.advanceTimersByTime(SCROLL_IDLE_MS - 10);
    });
    await settle();
    expect(setCalls().length).toBe(during);
    await act(async () => {
      vi.advanceTimersByTime(20);
    });
    await settle();
    expect(lastSet()).toEqual([{ userId: 5, x: 0, y: 0, width: 320, height: 180 }]);
  });

  it("re-measures after the page entrance animation", async () => {
    const [id, el] = cell(5, { x: 0, y: 20, width: 320, height: 180 });
    render(<Harness enabled cells={new Map([[id, el]])} />);
    await settle();
    const before = setCalls().length;
    rectOf(el, { x: 0, y: 0, width: 320, height: 180 });
    act(() => {
      document.body.dispatchEvent(new Event("animationend", { bubbles: true }));
    });
    await settle();
    expect(setCalls().length).toBe(before + 1);
    expect(lastSet()).toEqual([{ userId: 5, x: 0, y: 0, width: 320, height: 180 }]);
  });
});
