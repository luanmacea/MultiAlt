import { describe, expect, it } from "vitest";
import {
  BROKEN_TEXT,
  FIRST_RUN_TEXT,
  SEED_SETTINGS,
  SHELL_SELECTOR,
  SNAPSHOT_EXPRESSION,
  bootEnv,
  bootVerdict,
  describeCdpEvent,
  diagnosticsScript,
  livenessVerdict,
  WEBVIEW2_CLIENT_KEY,
  parseArgs,
  pickMainPage,
  shouldOpenMinimized,
} from "./boot-check.mjs";

// Release da 3.0.1 (29/11/2026): no runner do GitHub o app abriu e nenhuma página apareceu em 120 s, sem nenhuma pista
// no log. A falha agora diz o que o Windows vê: o processo, o título da janela (uma caixa de erro aparece aqui), os
// processos do WebView2 e a versão do runtime instalada.
describe("boot-check failure diagnostics", () => {
  it("asks Windows about the app process, its window, the WebView2 processes and the runtime version", () => {
    const script = diagnosticsScript(4242);
    expect(script).toContain("Get-Process -Id 4242");
    expect(script).toContain("MainWindowTitle");
    expect(script).toContain("msedgewebview2");
    expect(script).toContain(WEBVIEW2_CLIENT_KEY);
    expect(WEBVIEW2_CLIENT_KEY).toContain("{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}");
  });

  // Segunda rodada (29/11/2026): no runner o app abriu, o WebView2 rodava e a porta não respondeu. O diagnóstico
  // responde se o WebView2 recebeu a porta, se ela escuta e se há política do Edge no registro.
  it("tells whether WebView2 got the debugging port, whether the port listens and which Edge policies apply", () => {
    const script = diagnosticsScript(4242, 9333);
    expect(script).toContain("Win32_Process");
    expect(script).toContain("remote-debugging-port");
    expect(script).toContain("Get-NetTCPConnection -LocalPort 9333 -State Listen");
    expect(script).toContain("Policies\\Microsoft\\Edge");
  });

  // Terceira rodada (29/11/2026): o primeiro processo principal do WebView2 da máquina pode ser de outro programa.
  // Só os filhos do app contam, com os argumentos que receberam (o --disable-features= do app prova que a variável chegou).
  it("looks only at the WebView2 processes the app started and prints the flags they got", () => {
    const script = diagnosticsScript(4242, 9333);
    expect(script).toContain("ParentProcessId=4242");
    expect(script).toMatch(/app WebView2 flags/);
  });

  // Quarta rodada (29/11/2026): no runner do GitHub o WebView2 ignora todo argumento vindo de fora (variável de
  // ambiente, a que o próprio app define, registro): a porta nunca abre. Lá, e só lá, vale a prova de app vivo: a
  // janela aparece e o processo fica de pé. A prova da tela inteira continua sendo a deste PC.
  it("app alive: the window shows up and the process stays up for the whole window; anything else fails", () => {
    const up = (t) => ({ at: t, alive: true, title: "MultiAlt" });
    expect(livenessVerdict([up(0), up(10), up(20), up(30)], 30)).toEqual({ ok: true, reason: "window up for 30s" });
    expect(livenessVerdict([up(0), up(10), { at: 20, alive: false, title: "" }], 30).ok).toBe(false);
    expect(livenessVerdict([up(0), up(10), up(20)], 30).ok).toBe(false);
    expect(livenessVerdict([{ at: 0, alive: true, title: "" }, { at: 30, alive: true, title: "" }], 30).ok).toBe(false);
  });
});

describe("boot-check arguments", () => {
  it("needs the exe and has defaults for the rest", () => {
    expect(() => parseArgs([])).toThrow(/--exe/);
    expect(parseArgs(["--exe", "a.exe"])).toEqual({ exe: "a.exe", port: 9333, timeoutMs: 120000, settleMs: 8000 });
    expect(parseArgs(["--exe", "a.exe", "--port", "9444", "--timeout", "30", "--settle", "2"])).toEqual({
      exe: "a.exe",
      port: 9444,
      timeoutMs: 30000,
      settleMs: 2000,
    });
    expect(() => parseArgs(["--exe", "a.exe", "--port", "x"])).toThrow(/--port/);
  });
});

describe("boot-check environment", () => {
  it("isolates the data folder and opens the WebView2 debugging port, keeping the rest", () => {
    const env = bootEnv({ PATH: "p", RAM_DATA_DIR: "C:/real" }, { dataDir: "C:/tmp/x", port: 9333 });
    expect(env.RAM_DATA_DIR).toBe(String.raw`C:\tmp\x`); // resolved by data-dir-guard
    expect(env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS).toBe("--remote-debugging-port=9333");
    expect(env.PATH).toBe("p");
  });

  it("the seeded settings turn off update checks and Multi Roblox", () => {
    expect(SEED_SETTINGS).toMatch(/^\[General\]/);
    for (const line of ["CheckForUpdates=false", "EnableMultiRbx=false", "AskEnableMultiRbx=false"]) expect(SEED_SETTINGS).toContain(line);
  });
});

describe("boot-check page and verdict", () => {
  it("picks the main window page, not the extra views or workers", () => {
    const ws = "ws://127.0.0.1/x";
    expect(pickMainPage(undefined)).toBeUndefined();
    expect(pickMainPage([{ type: "service_worker", url: "a", webSocketDebuggerUrl: ws }])).toBeUndefined();
    const main = { type: "page", url: "http://tauri.localhost/", webSocketDebuggerUrl: ws };
    const live = { type: "page", url: "http://tauri.localhost/?view=live", webSocketDebuggerUrl: ws };
    expect(pickMainPage([live, main])).toBe(main);
    expect(pickMainPage([live])).toBe(live);
  });

  it("the first-run screen or the app shell pass; the interface error screen fails; anything else waits", () => {
    expect(bootVerdict({ text: `MultiAlt\n${FIRST_RUN_TEXT}\nChoose a password`, shell: false }).status).toBe("ok");
    expect(bootVerdict({ text: "Accounts", shell: true }).status).toBe("ok");
    expect(bootVerdict({ text: `${BROKEN_TEXT}\nTypeError: BC is not a function`, shell: false }).status).toBe("broken");
    // A tela de erro vence mesmo com a casca montada atrás dela.
    expect(bootVerdict({ text: `${FIRST_RUN_TEXT}\n${BROKEN_TEXT}`, shell: true }).status).toBe("broken");
    expect(bootVerdict({ text: "", shell: false }).status).toBe("pending");
    expect(bootVerdict(undefined).status).toBe("pending");
  });

  it("the page expression reads the visible text and the shell marker", () => {
    expect(SNAPSHOT_EXPRESSION).toContain("document.body.innerText");
    expect(SNAPSHOT_EXPRESSION).toContain(JSON.stringify(SHELL_SELECTOR));
  });

  it("keeps exceptions and console errors for the failure report", () => {
    expect(describeCdpEvent({ method: "Runtime.exceptionThrown", params: { exceptionDetails: { exception: { description: "TypeError: x" } } } })).toBe(
      "exception: TypeError: x",
    );
    expect(describeCdpEvent({ method: "Runtime.consoleAPICalled", params: { type: "error", args: [{ value: "boom" }] } })).toBe("console.error: boom");
    expect(describeCdpEvent({ method: "Runtime.consoleAPICalled", params: { type: "log", args: [] } })).toBeUndefined();
  });
});

// Release da 3.2.0 (11/12/2026): no runner do GitHub (sem ninguém no PC) o exe aberto minimizado nunca mostrou janela
// com título e o boot-check reprovou; a versão 3.1.0, aberta normal, passava. O runner abre o exe normal.
describe("boot-check minimized launch", () => {
  it("opens minimized on a person's PC and normally on a GitHub runner", () => {
    expect(shouldOpenMinimized({})).toBe(true);
    expect(shouldOpenMinimized({ GITHUB_ACTIONS: "false" })).toBe(true);
    expect(shouldOpenMinimized({ GITHUB_ACTIONS: "true" })).toBe(false);
  });
});
