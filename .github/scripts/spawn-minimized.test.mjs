import { describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import {
  MINIMIZED_ENV,
  SW_SHOWMINNOACTIVE,
  STARTF_USESHOWWINDOW,
  buildLaunchScript,
  checkWindowByCdp,
  minimizedEnv,
  parseLaunchPid,
  parseWindowState,
  powershellArgs,
  psQuote,
  spawnMinimized,
  windowStateScript,
} from "./spawn-minimized.mjs";

// Regra do dono (10/12/2026): todo driver que abre o exe abre minimizado e sem roubar o foco.
describe("spawn-minimized: the launch script", () => {
  it("asks CreateProcessW for SW_SHOWMINNOACTIVE through STARTUPINFO and detaches the child", () => {
    expect(STARTF_USESHOWWINDOW).toBe(1);
    expect(SW_SHOWMINNOACTIVE).toBe(7);
    const s = buildLaunchScript({ exe: "C:/t/app.exe", cwd: "C:/t" });
    expect(s).toContain("CreateProcessW");
    expect(s).toContain("si.dwFlags = 1;");
    expect(s).toContain("si.wShowWindow = 7;");
    expect(s).toContain(", false, 520, IntPtr.Zero,"); // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP, no inherited handles, env of the parent
    expect(s).toContain("'C:/t/app.exe'");
    expect(s).toContain("Write-Output (\"PID=\"");
  });

  it("quotes paths with single quotes and encodes the script for -EncodedCommand", () => {
    expect(psQuote("C:/it's/app.exe")).toBe("'C:/it''s/app.exe'");
    const args = powershellArgs("Write-Output 1");
    expect(args.at(-2)).toBe("-EncodedCommand");
    expect(Buffer.from(args.at(-1), "base64").toString("utf16le")).toBe("Write-Output 1");
  });

  it("reads the PID and adds the test variable to the environment without touching the rest", () => {
    expect(parseLaunchPid("PID=4321\r\n")).toBe(4321);
    expect(parseLaunchPid("")).toBeUndefined();
    expect(parseLaunchPid("PID=abc")).toBeUndefined();
    expect(minimizedEnv({ A: "1" })).toEqual({ A: "1", [MINIMIZED_ENV]: "1" });
    expect(MINIMIZED_ENV).toBe("MULTIALT_TEST_MINIMIZED");
  });
});

describe("spawn-minimized: launching", () => {
  const fake = () => {
    const calls = [];
    const fallbackSpawn = (exe, args, opts) => {
      calls.push({ exe, args, opts });
      return Object.assign(new EventEmitter(), { pid: 77, exitCode: null, signalCode: null, unref() {} });
    };
    return { calls, fallbackSpawn };
  };

  it("falls back to the plain spawn outside Windows, still with the test variable", () => {
    const { calls, fallbackSpawn } = fake();
    const c = spawnMinimized("/x/app", { env: { K: "v" }, cwd: "/x", detached: true, platform: "linux", fallbackSpawn });
    expect(c.launched).toBe("fallback");
    expect(calls[0].opts).toMatchObject({ env: { K: "v", MULTIALT_TEST_MINIMIZED: "1" }, cwd: "/x", detached: true, stdio: "ignore" });
  });

  it("falls back when CreateProcess gives no PID", () => {
    const { calls, fallbackSpawn } = fake();
    const c = spawnMinimized("C:/a.exe", { platform: "win32", fallbackSpawn, run: () => ({ stdout: "", stderr: "boom" }) });
    expect(c.launched).toBe("fallback");
    expect(c.fallbackReason).toContain("boom");
    expect(calls).toHaveLength(1);
  });

  it("uses the PID CreateProcess printed and hands the powershell the driver environment", () => {
    const { calls, fallbackSpawn } = fake();
    let seen;
    const c = spawnMinimized("C:/a.exe", {
      env: { E: "1" },
      cwd: "C:/work",
      platform: "win32",
      fallbackSpawn,
      run: (cmd, args, opts) => ((seen = { cmd, args, opts }), { stdout: "PID=999\r\n" }),
    });
    expect(c.pid).toBe(999);
    expect(c.launched).toBe("createprocess");
    expect(calls).toHaveLength(0);
    expect(seen.cmd).toBe("powershell");
    expect(seen.opts.env).toMatchObject({ E: "1", MULTIALT_TEST_MINIMIZED: "1" });
    expect(seen.opts.cwd).toBe("C:/work");
    c.unref();
  });
});

describe("spawn-minimized: checks", () => {
  it("accepts only a minimized window that is not in the foreground", () => {
    expect(parseWindowState("ALIVE=1\nHWND=1234\nICONIC=1\nFOREGROUND_IS_APP=0\n").ok).toBe(true);
    expect(parseWindowState("ALIVE=1\nHWND=1234\nICONIC=0\nFOREGROUND_IS_APP=0\n")).toMatchObject({ ok: false, minimized: false });
    expect(parseWindowState("ALIVE=1\nHWND=1234\nICONIC=1\nFOREGROUND_IS_APP=1\n")).toMatchObject({ ok: false, foreground: true });
    expect(parseWindowState("ALIVE=1\nHWND=0\nICONIC=0\nFOREGROUND_IS_APP=0\n")).toMatchObject({ ok: false, hasWindow: false });
    expect(parseWindowState("ALIVE=0\n").alive).toBe(false);
    expect(parseWindowState(undefined).ok).toBe(false);
  });

  it("the Win32 script only reads: it asks IsIconic and the foreground window of the PID", () => {
    const s = windowStateScript(42);
    expect(s).toContain("IsIconic");
    expect(s).toContain("GetForegroundWindow");
    expect(s).toContain("-Id 42");
    expect(s).not.toMatch(/SetForegroundWindow|ShowWindow|Stop-Process/);
  });

  it("the CDP check reads windowState from the browser window", async () => {
    const send = async (method) => (method === "Browser.getWindowForTarget" ? { result: { windowId: 1, bounds: { windowState: "minimized" } } } : {});
    expect(await checkWindowByCdp(send)).toEqual({ windowState: "minimized", minimized: true });
    const normal = async (method) => (method === "Browser.getWindowForTarget" ? { windowId: 1 } : { bounds: { windowState: "normal" } });
    expect(await checkWindowByCdp(normal)).toMatchObject({ minimized: false });
  });
});
