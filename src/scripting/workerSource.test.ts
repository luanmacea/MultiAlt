import { afterEach, describe, expect, it, vi } from "vitest";
import { SCRIPT_SANDBOX_GLOBALS, SCRIPT_SANDBOX_HIDDEN_NAMES, createScriptWorker } from "./workerSource";
import { bootSandbox } from "./__contract__/workerHarness";

// Details of the worker that the protocol contract (__contract__/) does not pin.

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubWorkerGlobals() {
  const made: Array<{ url: string; options: unknown }> = [];
  const blobs: Blob[] = [];
  const revoke = vi.fn();
  let counter = 0;
  vi.stubGlobal(
    "Worker",
    class {
      constructor(url: string, options: unknown) {
        made.push({ url, options });
      }
    }
  );
  vi.stubGlobal("URL", {
    createObjectURL: (blob: Blob) => {
      blobs.push(blob);
      counter += 1;
      return `blob:sandbox-${counter}`;
    },
    revokeObjectURL: revoke,
  });
  return { made, blobs, revoke };
}

describe("createScriptWorker", () => {
  it("revokes the blob URL once the worker exists", () => {
    const { made, revoke } = stubWorkerGlobals();
    createScriptWorker();
    expect(made).toEqual([{ url: "blob:sandbox-1", options: { name: "ram-script-worker" } }]);
    expect(revoke).toHaveBeenCalledWith("blob:sandbox-1");
  });

  it("builds a separate worker for every call", () => {
    const { made, blobs, revoke } = stubWorkerGlobals();
    createScriptWorker();
    createScriptWorker();
    expect(made.map((w) => w.url)).toEqual(["blob:sandbox-1", "blob:sandbox-2"]);
    expect(blobs).toHaveLength(2);
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it("never shows a name as both available and hidden", () => {
    const overlap = SCRIPT_SANDBOX_GLOBALS.filter((name) => SCRIPT_SANDBOX_HIDDEN_NAMES.includes(name));
    expect(overlap).toEqual([]);
  });
});

describe("scripts after lib/ files", () => {
  it("keep top-level await and return", async () => {
    const worker = await bootSandbox();
    worker.start("const v = await later(5); ram.info(v + 1); return v;", {
      libs: [{ path: "lib/a.js", code: "async function later(v) { return v; }" }],
    });
    await expect(worker.waitForEnd()).resolves.toEqual({ type: "script-finished" });
    expect(worker.logs().map((l) => l.message)).toEqual(["6"]);
  });

  it("run nothing when a lib file is refused", async () => {
    const worker = await bootSandbox();
    worker.start("ram.info('script ran');", {
      libs: [{ path: "lib/net.js", code: "ram.info('lib ran'); importScripts('x.js');" }],
    });
    const end = await worker.waitForEnd();
    expect(String(end.error)).toContain("lib/net.js: importScripts() is blocked in scripts.");
    expect(worker.logs()).toEqual([]);
  });
});

describe("after stop", () => {
  it("posts nothing more, even when pending calls are rejected", async () => {
    const worker = await bootSandbox();
    worker.start("try { await ram.window.snapshot(); } catch (e) { ram.warn(e.message); }");
    await worker.waitFor((m) => m.type === "host-request");
    const before = worker.posted.length;
    worker.send({ type: "stop" });
    await worker.flush();
    expect(worker.closed).toBe(true);
    expect(worker.posted.length).toBe(before);
  });
});
