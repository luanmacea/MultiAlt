// Abre o exe do MultiAlt para um teste SEM atrapalhar quem está no PC: janela minimizada e sem roubar o foco.
// Regra do dono (10/12/2026): todo driver que inicia o exe passa por aqui, para sempre.
//
// Como: CreateProcessW com STARTUPINFO { dwFlags = STARTF_USESHOWWINDOW, wShowWindow = SW_SHOWMINNOACTIVE }, feito por
// um PowerShell (Add-Type chamando o kernel32). O processo nasce solto do pai (DETACHED_PROCESS), herda o `env` e o
// `cwd` do driver (o PowerShell recebe os dois e o CreateProcessW repassa o ambiente dele) e devolve o PID.
// Só isso não basta: o Windows só aplica o `wShowWindow` na primeira ShowWindow do app com SW_SHOWNORMAL/DEFAULT, e o
// app pode mostrar a janela de outro jeito. Por isso o env também leva MULTIALT_TEST_MINIMIZED=1, que o app
// (create_main_window, src-tauri/src/lib.rs) só lê com a pasta de dados forçada: janela sem foco e minimizada.
//
// Fora do Windows, ou se o CreateProcess falhar (CI sem sessão interativa), cai para o `spawn` de sempre.
// Só builtins do Node (`node:`). Sem efeitos ao importar.
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";

export const MINIMIZED_ENV = "MULTIALT_TEST_MINIMIZED";
export const STARTF_USESHOWWINDOW = 0x1;
export const SW_SHOWMINNOACTIVE = 7;
const DETACHED_PROCESS = 0x00000008;
const CREATE_NEW_PROCESS_GROUP = 0x00000200;

/** Texto entre aspas simples do PowerShell. */
export function psQuote(text) {
  return `'${String(text).replace(/'/g, "''")}'`;
}

/** O ambiente do exe: o do driver mais a variável do modo de teste. Puro. */
export function minimizedEnv(base) {
  return { ...base, [MINIMIZED_ENV]: "1" };
}

/** O script do PowerShell que abre o exe e imprime `PID=<n>`. Puro (testado em spawn-minimized.test.mjs). */
export function buildLaunchScript({ exe, cwd }) {
  const cs = `
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class MultiAltMinimizedLaunch {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct STARTUPINFO {
    public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public int dwX; public int dwY; public int dwXSize; public int dwYSize; public int dwXCountChars; public int dwYCountChars;
    public int dwFillAttribute; public int dwFlags; public short wShowWindow; public short cbReserved2;
    public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION { public IntPtr hProcess; public IntPtr hThread; public int dwProcessId; public int dwThreadId; }
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  public static int Start(string exe, string cwd) {
    STARTUPINFO si = new STARTUPINFO();
    si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
    si.dwFlags = ${STARTF_USESHOWWINDOW};
    si.wShowWindow = ${SW_SHOWMINNOACTIVE};
    PROCESS_INFORMATION pi;
    StringBuilder cmd = new StringBuilder("\\"" + exe + "\\"");
    if (!CreateProcessW(null, cmd, IntPtr.Zero, IntPtr.Zero, false, ${DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP}, IntPtr.Zero, String.IsNullOrEmpty(cwd) ? null : cwd, ref si, out pi))
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    CloseHandle(pi.hProcess); CloseHandle(pi.hThread);
    return pi.dwProcessId;
  }
}`;
  return [
    `$ErrorActionPreference = 'Stop'`,
    `Add-Type -TypeDefinition @'${cs}\n'@`,
    `$procId = [MultiAltMinimizedLaunch]::Start(${psQuote(exe)}, ${psQuote(cwd ?? "")})`,
    `Write-Output ("PID=" + $procId)`,
  ].join("\n");
}

/** Argumentos do powershell.exe para um script (em base64 UTF-16LE: sem problema de aspas). Puro. */
export function powershellArgs(script) {
  return ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
}

/** Lê o `PID=<n>` da saída do script. Puro. */
export function parseLaunchPid(stdout) {
  const m = /^PID=(\d+)\s*$/m.exec(String(stdout ?? ""));
  return m ? Number(m[1]) : undefined;
}

/**
 * Parece um ChildProcess para quem já usava o `spawn` (pid, exitCode, signalCode, on("exit"), kill): o processo não é
 * filho deste Node, então o fim dele é visto por sondagem do PID.
 */
export function adoptedProcess(pid, { pollMs = 1000, alive = (p) => { try { process.kill(p, 0); return true; } catch (e) { return e?.code === "EPERM"; } } } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.exitCode = null;
  child.signalCode = null;
  child.unref = () => {};
  child.kill = () => spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).status === 0;
  const timer = setInterval(() => {
    if (alive(pid)) return;
    clearInterval(timer);
    child.exitCode = 0;
    child.emit("exit", 0, null);
  }, pollMs);
  timer.unref?.();
  return child;
}

/**
 * Abre o exe minimizado e sem foco. Devolve algo com `pid` (e `on`, `kill`, `unref`); `launched` diz o caminho:
 * "createprocess" (minimizado) ou "fallback" (o spawn de antes, com o aviso do motivo em `fallbackReason`).
 * `fallbackSpawn` troca o spawn do fallback (testes). `detached` só vale no fallback.
 */
export function spawnMinimized(exe, { env = process.env, cwd, detached = false, stdio = "ignore", windowsHide = true, fallbackSpawn = spawn, platform = process.platform, run = spawnSync } = {}) {
  const childEnv = minimizedEnv(env);
  const fallback = (reason) => {
    const child = fallbackSpawn(exe, [], { env: childEnv, cwd, detached, stdio, windowsHide });
    child.launched = "fallback";
    child.fallbackReason = reason;
    return child;
  };
  if (platform !== "win32") return fallback("not windows");
  try {
    const r = run("powershell", powershellArgs(buildLaunchScript({ exe, cwd })), { env: childEnv, cwd, encoding: "utf8", windowsHide: true, timeout: 60000 });
    const pid = parseLaunchPid(r.stdout);
    if (pid === undefined) return fallback(`CreateProcess failed: ${String(r.stderr ?? r.error ?? "no PID").trim().slice(0, 300)}`);
    const child = adoptedProcess(pid);
    child.launched = "createprocess";
    return child;
  } catch (e) {
    return fallback(`CreateProcess failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// --- Conferência: a janela ficou minimizada e fora do primeiro plano? ---

/** Script do PowerShell (só leitura): o estado da janela principal do PID. Imprime `KEY=valor`. Puro. */
export function windowStateScript(pid) {
  const cs = `
using System;
using System.Runtime.InteropServices;
public static class MultiAltWinState {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
}`;
  return [
    `Add-Type -TypeDefinition @'${cs}\n'@`,
    `$p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue`,
    `if (-not $p) { Write-Output "ALIVE=0"; exit 0 }`,
    `Write-Output "ALIVE=1"`,
    `$h = $p.MainWindowHandle`,
    `Write-Output ("HWND=" + $h.ToInt64())`,
    `Write-Output ("ICONIC=" + $(if ($h -ne [IntPtr]::Zero -and [MultiAltWinState]::IsIconic($h)) { 1 } else { 0 }))`,
    `$fg = [MultiAltWinState]::GetForegroundWindow()`,
    `$fgPid = [uint32]0; [void][MultiAltWinState]::GetWindowThreadProcessId($fg, [ref]$fgPid)`,
    `Write-Output ("FOREGROUND_IS_APP=" + $(if ($fgPid -eq ${Number(pid)}) { 1 } else { 0 }))`,
  ].join("\n");
}

/** Interpreta a saída de [windowStateScript]. Puro. `ok` = existe janela, está minimizada e não está em primeiro plano. */
export function parseWindowState(stdout) {
  const kv = Object.fromEntries(
    String(stdout ?? "")
      .split(/\r?\n/)
      .map((l) => /^([A-Z_]+)=(.*)$/.exec(l.trim()))
      .filter(Boolean)
      .map((m) => [m[1], m[2]]),
  );
  const alive = kv.ALIVE === "1";
  const hasWindow = alive && Number(kv.HWND) !== 0 && kv.HWND !== undefined;
  const minimized = kv.ICONIC === "1";
  const foreground = kv.FOREGROUND_IS_APP === "1";
  return { alive, hasWindow, minimized, foreground, ok: alive && hasWindow && minimized && !foreground };
}

/** Confere por Win32 (user32) a janela do PID: minimizada (`IsIconic`) e não em primeiro plano. Só leitura. */
export function checkWindowByWin32(pid, { run = spawnSync } = {}) {
  const r = run("powershell", powershellArgs(windowStateScript(pid)), { encoding: "utf8", windowsHide: true, timeout: 30000 });
  return parseWindowState(r.stdout);
}

/**
 * Versão por CDP: `send(method, params)` é o `send` do driver (devolve a mensagem `{ result }` ou o resultado direto).
 * Usa `Browser.getWindowForTarget` + a janela do navegador (`windowState`: "minimized"). Só leitura.
 */
export async function checkWindowByCdp(send) {
  const unwrap = (m) => m?.result ?? m;
  const w = unwrap(await send("Browser.getWindowForTarget", {}));
  const bounds = w?.bounds ?? unwrap(await send("Browser.getWindowBounds", { windowId: w?.windowId }))?.bounds;
  const windowState = bounds?.windowState;
  return { windowState, minimized: windowState === "minimized" };
}
