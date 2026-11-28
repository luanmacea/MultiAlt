/**
 * Test helper for the B07 contract tests (docs/gpl-rewrite/specs/B07-scripts.md).
 *
 * Boots the REAL sandbox worker source — the exact text `createScriptWorker()`
 * hands to `new Worker(...)` — inside a fresh `node:vm` realm that imitates a
 * dedicated worker global, and drives it only through the documented message
 * protocol (`start`, `host-response`, `host-event`, `stop`). Nothing here knows
 * the names of functions inside the worker, so any rewrite that keeps the
 * protocol passes.
 *
 * A separate realm is required: the sandbox freezes and strips its own
 * intrinsics (Object, Function, ...), which would break the test runner if it
 * ran in the test's own realm.
 *
 * Every host capability given to the realm (timers, TextEncoder...) is wrapped
 * by code compiled INSIDE the realm and timers hand out plain numbers, so no
 * object from the test realm (whose `Function` is not hardened) leaks to the
 * script.
 */
import vm from "node:vm";
import { createScriptWorker } from "../workerSource";

export type WorkerMessage = Record<string, unknown> & { type: string };

export async function captureWorkerSource(): Promise<{ source: string; name: string | undefined; blobType: string }> {
  const blobs: Blob[] = [];
  let name: string | undefined;
  const realWorker = globalThis.Worker;
  const realUrl = globalThis.URL;
  class FakeWorker {
    constructor(_url: string, options?: { name?: string }) {
      name = options?.name;
    }
  }
  (globalThis as { Worker: unknown }).Worker = FakeWorker;
  (globalThis as { URL: unknown }).URL = Object.assign(function URLStub() {}, {
    createObjectURL: (blob: Blob) => {
      blobs.push(blob);
      return "blob:contract";
    },
    revokeObjectURL: () => {},
  });
  try {
    createScriptWorker();
  } finally {
    (globalThis as { Worker: unknown }).Worker = realWorker;
    (globalThis as { URL: unknown }).URL = realUrl;
  }
  if (blobs.length !== 1) throw new Error("createScriptWorker must build the worker from one Blob URL");
  return { source: await blobs[0].text(), name, blobType: blobs[0].type };
}

interface Timer {
  id: number;
  at: number;
  fn: () => void;
  every: number | null;
}

export interface SandboxWorker {
  /** Every message the worker posted, cloned (JSON) like a structured clone would. */
  posted: WorkerMessage[];
  closed: boolean;
  /** Delivers a message to the worker as the page would (`worker.postMessage`). */
  send(message: Record<string, unknown>): void;
  start(code: string, extra?: Record<string, unknown>): void;
  /** Lets queued promise jobs run. */
  flush(): Promise<void>;
  /** Moves the fake clock forward, firing due timers in order. */
  advance(ms: number): Promise<void>;
  /** Waits (flushing) until a posted message matches. */
  waitFor(predicate: (m: WorkerMessage) => boolean, label?: string): Promise<WorkerMessage>;
  /** Waits for the run to end (`script-finished` or `script-error`). */
  waitForEnd(): Promise<WorkerMessage>;
  logs(): Array<{ level: string; message: string }>;
  requests(): WorkerMessage[];
  respond(requestId: string, ok: boolean, resultOrError: unknown): void;
}

let sourceCache: string | null = null;

export async function bootSandbox(): Promise<SandboxWorker> {
  if (sourceCache === null) sourceCache = (await captureWorkerSource()).source;
  const source = sourceCache;

  const posted: WorkerMessage[] = [];
  const listeners: Record<string, Array<(event: unknown) => void>> = {};
  const timers: Timer[] = [];
  let now = 0;
  let nextTimerId = 1;
  const state = { closed: false };

  const bridge = {
    post(message: unknown) {
      posted.push(JSON.parse(JSON.stringify(message ?? null)) as WorkerMessage);
    },
    close() {
      state.closed = true;
    },
    addListener(type: string, fn: (event: unknown) => void) {
      (listeners[type] ??= []).push(fn);
    },
    removeListener(type: string, fn: (event: unknown) => void) {
      listeners[type] = (listeners[type] || []).filter((entry) => entry !== fn);
    },
    setTimer(fn: () => void, ms: number, every: boolean): number {
      const id = nextTimerId++;
      const delay = Number.isFinite(ms) ? Math.max(0, ms) : 0;
      timers.push({ id, at: now + delay, fn, every: every ? Math.max(1, delay) : null });
      return id;
    },
    clearTimer(id: number) {
      const index = timers.findIndex((timer) => timer.id === id);
      if (index >= 0) timers.splice(index, 1);
    },
    now: () => now,
    utf8: (text: string) => Array.from(new TextEncoder().encode(text)),
    fromUtf8: (bytes: number[]) => new TextDecoder().decode(new Uint8Array(bytes)),
  };

  const context = vm.createContext({});
  const install = vm.runInContext(
    `(function (bridge) {
      const g = globalThis;
      g.self = g;
      g.postMessage = function postMessage(message) { bridge.post(message); };
      g.close = function close() { bridge.close(); };
      g.addEventListener = function addEventListener(type, fn) { bridge.addListener(String(type), fn); };
      g.removeEventListener = function removeEventListener(type, fn) { bridge.removeListener(String(type), fn); };
      g.setTimeout = function setTimeout(fn, ms, ...args) { return bridge.setTimer(() => fn(...args), Number(ms) || 0, false); };
      g.clearTimeout = function clearTimeout(id) { bridge.clearTimer(id); };
      g.setInterval = function setInterval(fn, ms, ...args) { return bridge.setTimer(() => fn(...args), Number(ms) || 0, true); };
      g.clearInterval = function clearInterval(id) { bridge.clearTimer(id); };
      g.queueMicrotask = function queueMicrotask(fn) { Promise.resolve().then(fn); };
      const realNow = Date.now;
      Date.now = function now() { return bridge.now(); };
      class TextEncoder {
        encode(text) { return new Uint8Array(bridge.utf8(String(text === undefined ? "" : text))); }
      }
      class TextDecoder {
        decode(bytes) { return bridge.fromUtf8(Array.from(bytes || [])); }
      }
      g.TextEncoder = TextEncoder;
      g.TextDecoder = TextDecoder;
      // Worker globals the sandbox must hide from scripts. Real values here, so
      // a test can tell "hidden" from "never existed".
      for (const name of ["fetch", "WebSocket", "XMLHttpRequest", "importScripts", "indexedDB", "caches",
        "localStorage", "sessionStorage", "Worker", "SharedWorker", "BroadcastChannel", "EventSource",
        "WebTransport", "RTCPeerConnection", "navigator", "location"]) {
        g[name] = function present() { return "reachable"; };
      }
      void realNow;
    })`,
    context
  ) as (bridge: unknown) => void;
  install(bridge);
  vm.runInContext(source, context);

  const ctx = context as { onmessage?: ((event: unknown) => unknown) | null };

  async function flush() {
    for (let i = 0; i < 20; i += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  function send(message: Record<string, unknown>) {
    const event = { data: message };
    if (typeof ctx.onmessage === "function") ctx.onmessage(event);
    for (const fn of listeners.message || []) fn(event);
  }

  async function advance(ms: number) {
    const target = now + ms;
    for (;;) {
      await flush();
      const due = timers.filter((timer) => timer.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      now = Math.max(now, due.at);
      if (due.every !== null) {
        due.at = now + due.every;
      } else {
        timers.splice(timers.indexOf(due), 1);
      }
      due.fn();
    }
    now = target;
    await flush();
  }

  async function waitFor(predicate: (m: WorkerMessage) => boolean, label = "message") {
    for (let i = 0; i < 200; i += 1) {
      const found = posted.find(predicate);
      if (found) return found;
      await flush();
    }
    throw new Error(`worker never posted ${label}; posted: ${JSON.stringify(posted).slice(0, 2000)}`);
  }

  return {
    posted,
    get closed() {
      return state.closed;
    },
    send,
    start(code, extra = {}) {
      send({ type: "start", code, metadata: { id: "s1", name: "Probe" }, ...extra });
    },
    flush,
    advance,
    waitFor,
    waitForEnd: () => waitFor((m) => m.type === "script-finished" || m.type === "script-error", "the end of the run"),
    logs: () =>
      posted
        .filter((m) => m.type === "host-log")
        .map((m) => ({ level: String(m.level), message: String(m.message) })),
    requests: () => posted.filter((m) => m.type === "host-request"),
    respond(requestId, ok, resultOrError) {
      send(
        ok
          ? { type: "host-response", requestId, ok: true, result: resultOrError }
          : { type: "host-response", requestId, ok: false, error: resultOrError }
      );
    },
  };
}
