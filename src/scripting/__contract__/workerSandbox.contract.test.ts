/**
 * B07 contract: the script sandbox worker, seen only through its message
 * protocol (docs/gpl-rewrite/specs/B07-scripts.md, "Sandbox worker").
 * Must keep passing when src/scripting/workerSource.ts is rewritten.
 */
import { describe, expect, it } from "vitest";
import { bootSandbox, captureWorkerSource, type SandboxWorker } from "./workerHarness";

async function run(code: string, extra?: Record<string, unknown>): Promise<SandboxWorker> {
  const worker = await bootSandbox();
  worker.start(code, extra);
  return worker;
}

/** Runs a script that logs one JSON value and returns that value. */
async function probe(expression: string): Promise<unknown> {
  const worker = await run(`ram.info(JSON.stringify(${expression}));`);
  const end = await worker.waitForEnd();
  expect(end, JSON.stringify(worker.posted)).toMatchObject({ type: "script-finished" });
  return JSON.parse(worker.logs()[0].message);
}

async function endError(code: string, extra?: Record<string, unknown>): Promise<string> {
  const worker = await run(code, extra);
  const end = await worker.waitForEnd();
  expect(end.type, JSON.stringify(worker.posted)).toBe("script-error");
  return String(end.error);
}

describe("worker construction", () => {
  it("is a named classic worker built from one JavaScript Blob", async () => {
    const { name, blobType, source } = await captureWorkerSource();
    expect(name).toBe("ram-script-worker");
    expect(blobType).toBe("text/javascript");
    expect(source.length).toBeGreaterThan(0);
  });
});

describe("run lifecycle", () => {
  it("posts script-finished when the top-level code completes", async () => {
    const worker = await run("const a = 1 + 1;");
    await expect(worker.waitForEnd()).resolves.toEqual({ type: "script-finished" });
  });

  it("supports top-level await and finishes only after the awaited work", async () => {
    const worker = await run("await ram.sleep(1000); ram.info('after');");
    await worker.flush();
    expect(worker.posted.some((m) => m.type === "script-finished")).toBe(false);
    await worker.advance(1000);
    await worker.waitForEnd();
    expect(worker.logs().map((l) => l.message)).toEqual(["after"]);
  });

  it("reports a thrown error as script-error with the runtime prefix", async () => {
    const error = await endError("throw new Error('boom');");
    expect(error).toMatch(/Script runtime failed: /);
    expect(error).toContain("boom");
  });

  it("runs the script in strict mode", async () => {
    const error = await endError("undeclaredName = 1;");
    expect(error).toMatch(/Script runtime failed: /);
    expect(error).toMatch(/ReferenceError|not defined/);
  });

  it("reports a syntax error with the compile prefix", async () => {
    const error = await endError("function (");
    expect(error).toMatch(/Script compile failed: /);
  });

  it("rejects source over 262144 UTF-8 bytes before compiling", async () => {
    const error = await endError(`const s = "${"a".repeat(262_144)}";`);
    expect(error).toMatch(/Script compile failed: /);
    expect(error).toContain("262144");
  });

  it("closes itself on a stop message", async () => {
    const worker = await run("await ram.invoke('get_theme');");
    await worker.waitFor((m) => m.type === "host-request");
    worker.send({ type: "stop" });
    await worker.flush();
    expect(worker.closed).toBe(true);
  });
});

describe("logging", () => {
  it("maps ram.* and console.* log functions to levels", async () => {
    const worker = await run(`
      ram.log("a"); ram.info("b"); ram.debug("c"); ram.warn("d"); ram.error("e");
      console.log("f"); console.info("g"); console.debug("h"); console.warn("i"); console.error("j");
    `);
    await worker.waitForEnd();
    expect(worker.logs()).toEqual([
      { level: "info", message: "a" },
      { level: "info", message: "b" },
      { level: "debug", message: "c" },
      { level: "warn", message: "d" },
      { level: "error", message: "e" },
      { level: "info", message: "f" },
      { level: "info", message: "g" },
      { level: "debug", message: "h" },
      { level: "warn", message: "i" },
      { level: "error", message: "j" },
    ]);
  });

  it("joins arguments with spaces and JSON-encodes non-strings", async () => {
    const worker = await run(`ram.info("count", 3, { a: [1, "x"] }, null, true);`);
    await worker.waitForEnd();
    expect(worker.logs()[0].message).toBe('count 3 {"a":[1,"x"]} null true');
  });

  it("logs an Error by its message (or stack)", async () => {
    const worker = await run(`ram.error(new Error("broken thing"));`);
    await worker.waitForEnd();
    expect(worker.logs()[0]).toMatchObject({ level: "error" });
    expect(worker.logs()[0].message).toContain("broken thing");
  });

  it("cuts a log line at 4000 characters and marks it", async () => {
    const worker = await run(`ram.info("x".repeat(5000));`);
    await worker.waitForEnd();
    expect(worker.logs()[0].message).toBe("x".repeat(4000) + "... [truncated]");
  });
});

describe("what the script can reach", () => {
  it("hides network, storage, worker and code-loading globals", async () => {
    const names = [
      "fetch", "WebSocket", "XMLHttpRequest", "importScripts", "indexedDB", "caches", "localStorage",
      "sessionStorage", "Worker", "SharedWorker", "BroadcastChannel", "EventSource", "WebTransport",
      "RTCPeerConnection", "navigator", "location", "self", "globalThis", "window", "document",
      "postMessage", "close", "Function",
    ];
    const types = (await probe(`[${names.map((n) => `typeof ${n}`).join(", ")}]`)) as string[];
    expect(Object.fromEntries(names.map((n, i) => [n, types[i]]))).toEqual(
      Object.fromEntries(names.map((n) => [n, "undefined"]))
    );
  });

  it("gives every kind of function no reachable constructor", async () => {
    await expect(
      probe(`[
        typeof (function () {}).constructor,
        typeof (async function () {}).constructor,
        typeof (function* () {}).constructor,
        typeof (async function* () {}).constructor,
        typeof (() => 0).constructor,
        typeof ram.info.constructor,
      ]`)
    ).resolves.toEqual(["undefined", "undefined", "undefined", "undefined", "undefined", "undefined"]);
  });

  it("freezes the base prototypes so a script cannot poison them", async () => {
    await expect(
      probe(`[Object.isFrozen(Object.prototype), Object.isFrozen(Object.getPrototypeOf(function () {}))]`)
    ).resolves.toEqual([true, true]);
  });

  it("hands the script a frozen ram API, aliased as script, and frozen metadata", async () => {
    const worker = await run(
      `ram.info(JSON.stringify([
        Object.isFrozen(ram), Object.isFrozen(ram.http), Object.isFrozen(ram.ui),
        script === ram, metadata.id, metadata.name, metadata.trusted, Object.isFrozen(metadata),
      ]));`,
      { metadata: { id: "abc", name: "Named", trusted: true, permissions: {} } }
    );
    await worker.waitForEnd();
    expect(JSON.parse(worker.logs()[0].message)).toEqual([true, true, true, true, "abc", "Named", true, true]);
  });

  it("exposes exactly the documented ram surface", async () => {
    const shape = (await probe(`(() => {
      const out = {};
      for (const key of Object.keys(ram).sort()) {
        const value = ram[key];
        out[key] = typeof value === "function" ? "function" : Object.keys(value).sort();
      }
      return out;
    })()`)) as Record<string, unknown>;
    expect(shape).toEqual({
      debug: "function",
      error: "function",
      http: ["get", "post", "request"],
      info: "function",
      invoke: "function",
      log: "function",
      modal: ["alert", "confirm", "json", "prompt"],
      now: "function",
      on: "function",
      randomId: "function",
      settings: ["all", "get", "set"],
      sleep: "function",
      ui: ["clear", "on", "patch", "set"],
      warn: "function",
      window: ["accounts", "selected", "snapshot"],
      ws: ["close", "connect", "list", "on", "send"],
    });
  });

  it("offers timers and queueMicrotask that only take functions", async () => {
    await expect(
      probe(`[typeof setTimeout, typeof clearTimeout, typeof setInterval, typeof clearInterval, typeof queueMicrotask]`)
    ).resolves.toEqual(["function", "function", "function", "function", "function"]);
    expect(await endError(`setTimeout("ram.info(1)", 0);`)).toContain("setTimeout requires a function callback");
    expect(await endError(`setInterval("ram.info(1)", 0);`)).toContain("setInterval requires a function callback");
  });

  it("runs timers and ram.sleep on the worker clock", async () => {
    const worker = await run(`
      setTimeout(() => ram.info("timeout"), 500);
      let ticks = 0;
      const id = setInterval(() => { ticks += 1; if (ticks === 2) { clearInterval(id); ram.info("interval"); } }, 100);
      await ram.sleep(1000);
      ram.info("slept");
    `);
    await worker.advance(1000);
    await worker.waitForEnd();
    expect(worker.logs().map((l) => l.message)).toEqual(["interval", "timeout", "slept"]);
  });

  it("treats a negative or non-numeric sleep as zero", async () => {
    const worker = await run(`await ram.sleep(-5); await ram.sleep("soon"); ram.info("done");`);
    await worker.advance(0);
    await worker.waitForEnd();
    expect(worker.logs().map((l) => l.message)).toEqual(["done"]);
  });

  it("gives ram.now the clock and ram.randomId an id- prefixed unique string", async () => {
    const [nowType, a, b] = (await probe(`[typeof ram.now(), ram.randomId(), ram.randomId()]`)) as string[];
    expect(nowType).toBe("number");
    expect(a).toMatch(/^id-/);
    expect(a).not.toBe(b);
  });
});

describe("blocked code loading (checked on the source before it runs)", () => {
  it.each([
    ["eval('1')", "eval() is blocked in scripts."],
    ["eval /* c */ ('1')", "eval() is blocked in scripts."],
    ["(0, eval)('1')", "eval() is blocked in scripts."],
    ["import('https://example.com/x.js')", "Dynamic import() is blocked in scripts."],
    ["importScripts('x.js')", "importScripts() is blocked in scripts."],
    ["new Function('return 1')", "Function constructor APIs are blocked in scripts."],
    ["Function('return 1')", "Function constructor APIs are blocked in scripts."],
    ["AsyncFunction('return 1')", "Function constructor APIs are blocked in scripts."],
    ["GeneratorFunction('')", "Function constructor APIs are blocked in scripts."],
  ])("refuses %s", async (code, message) => {
    const error = await endError(code);
    expect(error).toMatch(/Script compile failed: /);
    expect(error).toContain(message);
  });

  it("refuses an optional-call eval", async () => {
    const error = await endError("eval?.('1')");
    expect(error).toMatch(/Script compile failed: /);
    expect(error).toMatch(/eval\(\) is blocked in scripts\.|Indirect eval\(\) is blocked in scripts\./);
  });

  it("runs nothing of a refused script", async () => {
    const worker = await run("ram.info('ran'); eval('1');");
    await worker.waitForEnd();
    expect(worker.logs()).toEqual([]);
  });
});

describe("source normalization at run time", () => {
  it("accepts typographic quotes and dashes pasted from documents", async () => {
    const worker = await run("ram.info(“hi”, ‘there’, 5 – 2);");
    await worker.waitForEnd();
    expect(worker.logs()[0].message).toBe("hi there 3");
  });

  it("drops zero-width/bidi characters and turns NBSP and line separators into plain whitespace", async () => {
    const worker = await run("ram​.info( 'a'‮) ram.info('b')");
    await worker.waitForEnd();
    expect(worker.logs().map((l) => l.message)).toEqual(["a", "b"]);
  });

  it("keeps non-ASCII text inside string literals", async () => {
    const worker = await run("ram.info('ação 日本');");
    await worker.waitForEnd();
    expect(worker.logs()[0].message).toBe("ação 日本");
  });

  it("recovers from a stray non-ASCII character outside strings with a warning", async () => {
    const worker = await run("ram.info('ok'); §");
    const end = await worker.waitForEnd();
    expect(end.type).toBe("script-finished");
    const logs = worker.logs();
    expect(logs.some((l) => l.level === "warn" && /non-ASCII/i.test(l.message))).toBe(true);
    expect(logs.some((l) => l.message === "ok")).toBe(true);
  });
});

describe("host requests", () => {
  const CASES: Array<[string, string, unknown]> = [
    ["ram.invoke('get_theme')", "invoke", { command: "get_theme", args: {} }],
    ["ram.invoke('launch_roblox', { userId: 1 })", "invoke", { command: "launch_roblox", args: { userId: 1 } }],
    ["ram.window.snapshot()", "window.snapshot", {}],
    ["ram.window.accounts()", "window.accounts", {}],
    ["ram.window.selected()", "window.selected", {}],
    ["ram.http.request({ url: 'https://a.example/', method: 'PUT' })", "http.request", { url: "https://a.example/", method: "PUT" }],
    ["ram.http.get('https://a.example/', { timeoutMs: 5 })", "http.request", { timeoutMs: 5, method: "GET", url: "https://a.example/" }],
    ["ram.http.post('https://a.example/', { x: 1 }, { headers: { a: 'b' } })", "http.request", { headers: { a: "b" }, method: "POST", url: "https://a.example/", body: { x: 1 } }],
    ["ram.http.post('https://a.example/')", "http.request", { method: "POST", url: "https://a.example/", body: null }],
    ["ram.ws.connect({ url: 'wss://a.example/' })", "ws.connect", { url: "wss://a.example/" }],
    ["ram.ws.send('c1', { t: 1 })", "ws.send", { connectionId: "c1", data: { t: 1 } }],
    ["ram.ws.close('c1', { code: 1000, reason: 'bye' })", "ws.close", { connectionId: "c1", code: 1000, reason: "bye" }],
    ["ram.ws.close('c1')", "ws.close", { connectionId: "c1" }],
    ["ram.ws.list()", "ws.list", {}],
    ["ram.modal.alert({ title: 'T', message: 'M' })", "modal.alert", { title: "T", message: "M" }],
    ["ram.modal.confirm({ message: 'M' })", "modal.confirm", { message: "M" }],
    ["ram.modal.prompt({ message: 'M', defaultValue: 'd' })", "modal.prompt", { message: "M", defaultValue: "d" }],
    ["ram.modal.json({ title: 'T', data: [1] })", "modal.json", { title: "T", data: [1] }],
    ["ram.settings.get('k')", "settings.get", { key: "k", defaultValue: null }],
    ["ram.settings.get('k', 'dflt')", "settings.get", { key: "k", defaultValue: "dflt" }],
    ["ram.settings.set('k', 'v')", "settings.set", { key: "k", value: "v" }],
    ["ram.settings.all()", "settings.all", {}],
    ["ram.ui.set([{ id: 'a', type: 'button' }])", "ui.set", { elements: [{ id: "a", type: "button" }] }],
    ["ram.ui.patch('a', { text: 'x' })", "ui.patch", { id: "a", patch: { text: "x" } }],
    ["ram.ui.clear()", "ui.clear", {}],
  ];

  it.each(CASES)("%s posts action %s with its payload", async (call, action, payload) => {
    const worker = await run(`await ${call};`);
    const request = await worker.waitFor((m) => m.type === "host-request", "a host request");
    expect(request.action).toBe(action);
    expect(request.payload).toEqual(payload);
    expect(typeof request.requestId).toBe("string");
    expect(String(request.requestId).length).toBeGreaterThan(0);
  });

  it("gives every request its own id", async () => {
    const worker = await run(`await Promise.all([ram.window.snapshot(), ram.window.snapshot(), ram.ui.clear()]);`);
    await worker.flush();
    const ids = worker.requests().map((r) => r.requestId);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
  });

  it("resolves the call with the result of an ok response", async () => {
    const worker = await run(`const r = await ram.invoke("get_theme"); ram.info(JSON.stringify(r));`);
    const request = await worker.waitFor((m) => m.type === "host-request");
    worker.respond(String(request.requestId), true, { theme: "dark", n: 2 });
    await worker.waitForEnd();
    expect(JSON.parse(worker.logs()[0].message)).toEqual({ theme: "dark", n: 2 });
  });

  it("rejects the call with an Error carrying the host error text", async () => {
    const worker = await run(`
      try { await ram.invoke("get_theme"); } catch (e) { ram.warn(e instanceof Error ? "Error:" + e.message : "not an Error"); }
    `);
    const request = await worker.waitFor((m) => m.type === "host-request");
    worker.respond(String(request.requestId), false, "Permission denied for invoke");
    await worker.waitForEnd();
    expect(worker.logs()[0].message).toBe("Error:Permission denied for invoke");
  });

  it("fails the run when a rejected call is not caught", async () => {
    const worker = await run(`await ram.invoke("get_theme");`);
    const request = await worker.waitFor((m) => m.type === "host-request");
    worker.respond(String(request.requestId), false, "nope");
    const end = await worker.waitForEnd();
    expect(end.type).toBe("script-error");
    expect(String(end.error)).toContain("nope");
  });

  it("ignores responses for unknown request ids", async () => {
    const worker = await run(`const r = await ram.window.selected(); ram.info(JSON.stringify(r));`);
    const request = await worker.waitFor((m) => m.type === "host-request");
    worker.respond("req-does-not-exist", true, "wrong");
    worker.respond(String(request.requestId), true, [7]);
    await worker.waitForEnd();
    expect(worker.logs()[0].message).toBe("[7]");
  });

  it("times a request out after 20 seconds without an answer", async () => {
    const worker = await run(`
      try { await ram.window.snapshot(); } catch (e) { ram.warn(e.message); }
    `);
    await worker.waitFor((m) => m.type === "host-request");
    await worker.advance(19_999);
    expect(worker.logs()).toEqual([]);
    await worker.advance(1);
    await worker.waitForEnd();
    expect(worker.logs()[0].message).toBe("Host request timed out: window.snapshot");
  });

  it("allows at most 64 pending requests", async () => {
    const worker = await run(`
      for (let i = 0; i < 64; i += 1) ram.window.snapshot().catch(() => {});
      try { await ram.window.snapshot(); } catch (e) { ram.warn(e.message); }
    `);
    await worker.waitForEnd();
    expect(worker.requests()).toHaveLength(64);
    expect(worker.logs()[0].message).toBe("Too many pending host requests (max 64)");
  });
});

describe("events from the host", () => {
  it("delivers window:update, ws and ui events to their subscribers", async () => {
    const worker = await run(`
      ram.on("window:update", (s) => ram.info("window", s.ts));
      ram.ws.on((e) => ram.info("ws", e.event));
      ram.ui.on((e) => ram.info("ui", e.id, e.action));
      ram.on("ui", (e) => ram.info("ui2", e.id));
      await ram.sleep(10);
    `);
    await worker.flush();
    worker.send({ type: "host-event", event: "window:update", payload: { ts: 5 } });
    worker.send({ type: "host-event", event: "ws", payload: { event: "open" } });
    worker.send({ type: "host-event", event: "ui", payload: { id: "b", action: "click" } });
    worker.send({ type: "host-event", event: "other", payload: {} });
    await worker.flush();
    expect(worker.logs().map((l) => l.message)).toEqual(["window 5", "ws open", "ui b click", "ui2 b"]);
  });

  it("refuses subscriptions to unknown events", async () => {
    const error = await endError(`ram.on("tick", () => {});`);
    expect(error).toContain("Unsupported event subscription: tick");
  });

  it("returns an unsubscribe function", async () => {
    const worker = await run(`
      const off = ram.on("ui", () => ram.info("got"));
      off();
      ram.ui.on(() => ram.info("still"));
      await ram.sleep(10);
    `);
    await worker.flush();
    worker.send({ type: "host-event", event: "ui", payload: {} });
    await worker.flush();
    expect(worker.logs().map((l) => l.message)).toEqual(["still"]);
  });

  it("logs a failing handler as an error without ending the run", async () => {
    const worker = await run(`
      ram.ui.on(() => { throw new Error("sync bad"); });
      ram.ui.on(async () => { throw new Error("async bad"); });
      await ram.sleep(10);
      ram.info("alive");
    `);
    await worker.flush();
    worker.send({ type: "host-event", event: "ui", payload: {} });
    await worker.flush();
    const errors = worker.logs().filter((l) => l.level === "error").map((l) => l.message);
    expect(errors.some((m) => m.includes("sync bad"))).toBe(true);
    expect(errors.some((m) => m.includes("async bad"))).toBe(true);
    await worker.advance(10);
    await worker.waitForEnd();
    expect(worker.posted.some((m) => m.type === "script-finished")).toBe(true);
  });

  it("caps handlers at 32 per event and 96 in total", async () => {
    const perEvent = await endError(`for (let i = 0; i < 33; i += 1) ram.ui.on(() => {});`);
    expect(perEvent).toContain("Too many handlers for event: ui");
    const total = await endError(`
      for (let i = 0; i < 32; i += 1) { ram.ui.on(() => {}); ram.ws.on(() => {}); ram.on("window:update", () => {}); }
      ram.ui.on(() => {});
    `);
    expect(total).toMatch(/Too many (total event handlers|handlers)/);
  });
});

describe("global functions (lib/ files in the start message)", () => {
  it("makes lib declarations callable from the script", async () => {
    const worker = await run(`ram.info(double(21), greet("bob"));`, {
      libs: [
        { path: "lib/math.js", code: "function double(x) { return x * 2; }" },
        { path: "lib/text.js", code: "const greet = (n) => 'hi ' + n;" },
      ],
    });
    await worker.waitForEnd();
    expect(worker.logs()[0].message).toBe("42 hi bob");
  });

  it("lets the script redeclare a lib name without an error", async () => {
    const worker = await run(`const value = 2; ram.info(value, pick());`, {
      libs: [{ path: "lib/a.js", code: "const value = 1; function pick() { return value; }" }],
    });
    await worker.waitForEnd();
    expect(worker.logs()[0].message).toBe("2 1");
  });

  it("applies the same blocks to lib code and names the file", async () => {
    const error = await endError("ram.info(1);", { libs: [{ path: "lib/bad.js", code: "eval('1')" }] });
    expect(error).toMatch(/Script compile failed: /);
    expect(error).toContain("lib/bad.js");
    expect(error).toContain("eval() is blocked in scripts.");
  });

  it("names the lib file with a syntax error", async () => {
    const error = await endError("ram.info(1);", { libs: [{ path: "lib/broken.js", code: "function (" }] });
    expect(error).toMatch(/Script compile failed: .*lib\/broken\.js/);
  });

  it("refuses two lib files declaring the same name", async () => {
    const error = await endError("ram.info(1);", {
      libs: [
        { path: "lib/a.js", code: "const shared = 1;" },
        { path: "lib/b.js", code: "const shared = 2;" },
      ],
    });
    expect(error).toMatch(/Script compile failed: /);
  });

  it("refuses more than 64 lib files or more than 524288 bytes of lib code", async () => {
    const many = Array.from({ length: 65 }, (_, i) => ({ path: `lib/f${i}.js`, code: `const v${i} = ${i};` }));
    expect(await endError("ram.info(1);", { libs: many })).toMatch(/Script compile failed: .*64/);
    const big = "x".repeat(300 * 1024);
    const heavy = [
      { path: "lib/a.js", code: `const a = "${big}";` },
      { path: "lib/b.js", code: `const b = "${big}";` },
    ];
    expect(await endError("ram.info(1);", { libs: heavy })).toMatch(/Script compile failed: .*524288/);
  });

  it("hides the same globals from lib code", async () => {
    const worker = await run(`ram.info(JSON.stringify(probe()));`, {
      libs: [{ path: "lib/p.js", code: "function probe() { return [typeof fetch, typeof WebSocket, typeof self]; }" }],
    });
    await worker.waitForEnd();
    expect(JSON.parse(worker.logs()[0].message)).toEqual(["undefined", "undefined", "undefined"]);
  });
});
