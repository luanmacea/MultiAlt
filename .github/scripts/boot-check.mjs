// Abre o exe compilado com uma pasta de dados vazia e confere que a interface
// carrega, antes de a release sair do rascunho.
//
//   node .github/scripts/boot-check.mjs --exe <caminho do exe> [--port 9333] [--timeout 120] [--settle 8]
//
// Origem (27/11/2026): uma release quebrou ao abrir ("TypeError: ... is
// not a function") e nada no caminho da release abria o app. O script:
// 1. cria uma pasta de dados temporária (RAM_DATA_DIR) com um RAMSettings.ini que
//    desliga a busca de atualização e o Multi Roblox — nunca toca na pasta real;
// 2. abre o exe com o WebView2 em modo de depuração remota
//    (WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<porta>);
// 3. espera a página da janela principal no CDP (`/json`) e lê
//    `document.body.innerText` até ver a tela da primeira abertura ("Protect your
//    accounts") ou a casca do app, e continua lendo por `--settle` segundos;
// 4. falha se aparecer "Something broke in the interface" (a tela de erro da
//    interface), se o app fechar sozinho ou se nada carregar no tempo;
// 5. fecha só o processo que abriu (com os filhos dele) e apaga a pasta temporária.
//
// Sem dependências: Node 22 (fetch e WebSocket nativos).
import { assertIsolatedDataDir, assertNotGameMode } from "./data-dir-guard.mjs";
import { spawnMinimized } from "./spawn-minimized.mjs";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

export const FIRST_RUN_TEXT = "Protect your accounts";
export const BROKEN_TEXT = "Something broke in the interface";
/** Elemento que só existe com a casca do app montada (barra lateral). */
export const SHELL_SELECTOR = '[data-testid="nav-footer-actions"]';

/** Configuração da pasta de dados descartável: nada sai para a rede nem mexe no Roblox. */
export const SEED_SETTINGS = ["[General]", "CheckForUpdates=false", "EnableMultiRbx=false", "AskEnableMultiRbx=false", ""].join("\r\n");

export function parseArgs(argv) {
  const get = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const exe = get("--exe");
  if (!exe) throw new Error("--exe <path> is required");
  const num = (flag, fallback) => {
    const raw = get(flag);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${flag} must be a positive number (got ${raw})`);
    return n;
  };
  return { exe, port: num("--port", 9333), timeoutMs: num("--timeout", 120) * 1000, settleMs: num("--settle", 8) * 1000 };
}

/** Ambiente do exe: pasta de dados isolada e porta de depuração do WebView2. */
export function bootEnv(base, { dataDir, port }) {
  const env = { ...base };
  env.RAM_DATA_DIR = assertIsolatedDataDir(dataDir, base);
  env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = `--remote-debugging-port=${port}`;
  return env;
}

/**
 * Prova de app vivo (29/11/2026), só para o runner do GitHub: lá o WebView2 ignora todo argumento vindo de fora e a
 * porta de depuração nunca abre. Passa quando a janela aparece e o processo continua de pé com ela por `seconds`.
 * `samples`: { at (s), alive, title }, em ordem.
 */
export function livenessVerdict(samples, seconds) {
  const up = (x) => x.alive && typeof x.title === "string" && x.title.trim() !== "";
  const first = samples.findIndex(up);
  if (first < 0) return { ok: false, reason: "the window never showed up" };
  const rest = samples.slice(first);
  const broken = rest.find((x) => !up(x));
  if (broken) return { ok: false, reason: broken.alive ? "the window went away" : "the app exited" };
  const span = rest[rest.length - 1].at - rest[0].at;
  if (span < seconds) return { ok: false, reason: `the window was up only ${span}s` };
  return { ok: true, reason: `window up for ${seconds}s` };
}

/** A janela principal entre os alvos do CDP (as outras janelas têm `?view=`). */
export function pickMainPage(targets) {
  if (!Array.isArray(targets)) return undefined;
  const pages = targets.filter((t) => t && t.type === "page" && typeof t.webSocketDebuggerUrl === "string");
  return pages.find((p) => !String(p.url ?? "").includes("view=")) ?? pages[0];
}

/**
 * O que a tela diz: `broken` (tela de erro), `ok` (primeira abertura ou casca do
 * app) ou `pending` (ainda carregando).
 */
export function bootVerdict(snapshot) {
  const text = typeof snapshot?.text === "string" ? snapshot.text : "";
  if (text.includes(BROKEN_TEXT)) return { status: "broken", reason: `the interface error screen is showing ("${BROKEN_TEXT}")` };
  if (text.includes(FIRST_RUN_TEXT)) return { status: "ok", reason: `first-run screen ("${FIRST_RUN_TEXT}")` };
  if (snapshot?.shell === true) return { status: "ok", reason: "app shell (navigation sidebar)" };
  return { status: "pending", reason: "nothing recognisable yet" };
}

/** Expressão avaliada na página: texto visível e se a casca está montada. */
export const SNAPSHOT_EXPRESSION = `(() => ({ text: document.body ? document.body.innerText : "", shell: !!document.querySelector(${JSON.stringify(SHELL_SELECTOR)}) }))()`;

/** Junta as exceções e erros de console que o CDP manda (para o relatório da falha). */
export function describeCdpEvent(msg) {
  if (msg?.method === "Runtime.exceptionThrown") {
    const d = msg.params?.exceptionDetails;
    return `exception: ${d?.exception?.description ?? d?.text ?? "unknown"}`;
  }
  if (msg?.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
    const args = (msg.params.args ?? []).map((a) => a.value ?? a.description ?? "").join(" ");
    return `console.error: ${args}`;
  }
  return undefined;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForPage(port, deadline, exited) {
  while (Date.now() < deadline) {
    if (exited()) return undefined;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json`);
      const page = pickMainPage(await r.json());
      if (page) return page;
    } catch {
      // porta ainda fechada
    }
    await sleep(500);
  }
  return undefined;
}

function connect(wsUrl, onEvent) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
      if (m.id && pending.has(m.id)) {
        pending.get(m.id)(m);
        pending.delete(m.id);
      } else onEvent(m);
    };
    ws.onerror = () => reject(new Error(`could not open the CDP socket ${wsUrl}`));
    ws.onopen = () => {
      // Página que caiu ou recarregou não responde: cada pedido tem teto de 15 s.
      const send = (method, params = {}) =>
        new Promise((res) => {
          const id = ++seq;
          const timer = setTimeout(() => {
            pending.delete(id);
            res({ error: { message: `CDP ${method} timed out` } });
          }, 15000);
          pending.set(id, (m) => {
            clearTimeout(timer);
            res(m);
          });
          ws.send(JSON.stringify({ id, method, params }));
        });
      resolve({ send, close: () => ws.close() });
    };
  });
}

function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    // Só a árvore do PID que este script abriu (o exe e os processos do WebView2 dele).
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  } else {
    child.kill("SIGKILL");
  }
}

/** Abre o exe com a pasta de dados isolada e a porta do CDP. */
/** A chave do registro com a versão do WebView2 Runtime instalada (`pv`). */
export const WEBVIEW2_CLIENT_KEY = "SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";

/**
 * O que o Windows vê quando nenhuma página aparece (release da 3.0.1, 29/11/2026: 120 s sem página e sem pista): o
 * processo do app e o título da janela dele (uma caixa de erro aparece aqui), os processos do WebView2 e a versão do
 * runtime. Só leitura.
 */
export function diagnosticsScript(pid, port = 9333) {
  return [
    `$p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue`,
    `if ($p) { Write-Output ("app process alive; window title: '" + $p.MainWindowTitle + "'") } else { Write-Output "app process gone" }`,
    `Write-Output ("msedgewebview2 processes: " + @(Get-Process -Name msedgewebview2 -ErrorAction SilentlyContinue).Count)`,
    `$pv = (Get-ItemProperty -Path "HKLM:\\${WEBVIEW2_CLIENT_KEY}" -Name pv -ErrorAction SilentlyContinue).pv`,
    `Write-Output ("WebView2 runtime: " + $(if ($pv) { $pv } else { "not installed" }))`,
    // O processo principal do WebView2 (sem --type=) recebeu a porta de depuração? Ela escuta? Há política do Edge?
    `$kids = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=${Number(pid)}" | Where-Object { $_.Name -eq 'msedgewebview2.exe' })`,
    `Write-Output ("WebView2 processes started by the app: " + $kids.Count)`,
    `if ($kids.Count) { $flags = (($kids[0].CommandLine -split ' ') | Where-Object { $_ -like '--*' -and $_ -notlike '--user-data-dir*' }) -join ' '; Write-Output ("app WebView2 flags: " + $flags.Substring(0, [Math]::Min(700, $flags.Length))) }`,
    `$b = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -notmatch '--type=' } | Select-Object -First 1`,
    `if ($b) { Write-Output ("WebView2 browser process has remote-debugging-port: " + ($b.CommandLine -match 'remote-debugging-port')) } else { Write-Output "no WebView2 browser process" }`,
    `Write-Output ("port ${Number(port)} listening: " + [bool](Get-NetTCPConnection -LocalPort ${Number(port)} -State Listen -ErrorAction SilentlyContinue))`,
    `foreach ($k in "HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge", "HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2", "HKCU:\\SOFTWARE\\Policies\\Microsoft\\Edge") { if (Test-Path $k) { Write-Output ("policy " + $k + ": " + (Get-ItemProperty $k | Select-Object * -ExcludeProperty PS* | ConvertTo-Json -Compress)) } }`,
  ].join("; ");
}

function printDiagnostics(pid, port) {
  const r = spawnSync("powershell", ["-NoProfile", "-Command", diagnosticsScript(pid, port)], { encoding: "utf8", windowsHide: true });
  for (const line of `${r.stdout ?? ""}`.split(/\r?\n/).filter(Boolean)) console.error(`boot-check: ${line}`);
}

/** Minimizado só no PC de uma pessoa: o runner do GitHub não tem ninguém para atrapalhar, e lá a janela minimizada nunca
 * mostrou título (release 3.2.0). */
export function shouldOpenMinimized(env) {
  return env.GITHUB_ACTIONS !== "true";
}

export function spawnApp({ exe, port, dataDir }) {
  assertNotGameMode();
  if (!shouldOpenMinimized(process.env)) {
    return spawn(exe, [], { env: bootEnv(process.env, { dataDir, port }), stdio: "ignore", windowsHide: false });
  }
  // Sempre minimizado e sem foco (regra do dono, 10/12/2026): spawn-minimized.mjs cai para o spawn de antes fora do
  // Windows ou se o CreateProcess falhar.
  return spawnMinimized(exe, { env: bootEnv(process.env, { dataDir, port }), stdio: "ignore", windowsHide: true });
}

/** `start` troca quem é aberto (os testes locais usam um navegador sem janela no lugar do app). */
export async function bootCheck({ exe, port, timeoutMs, settleMs }, { log = console.log, start = spawnApp } = {}) {
  const dataDir = mkdtempSync(path.join(tmpdir(), "multialt-boot-"));
  writeFileSync(path.join(dataDir, "RAMSettings.ini"), SEED_SETTINGS);
  const child = start({ exe, port, dataDir });
  let exitInfo;
  child.on("exit", (code, signal) => (exitInfo = { code, signal }));
  child.on("error", (e) => (exitInfo = { code: null, signal: String(e.message) }));
  const events = [];
  let cdp;
  let lastText = "";
  const fail = (reason) => {
    console.error(`boot-check: FAILED: ${reason}`);
    if (lastText) console.error(`boot-check: visible text:\n${lastText.slice(0, 2000)}`);
    for (const e of events.slice(0, 20)) console.error(`boot-check: ${e}`);
    return 1;
  };
  try {
    log(`boot-check: started ${exe} (pid ${child.pid}), data dir ${dataDir}, CDP port ${port}`);
    const deadline = Date.now() + timeoutMs;
    const page = await waitForPage(port, deadline, () => exitInfo !== undefined);
    if (exitInfo) return fail(`the app exited (code ${exitInfo.code}, ${exitInfo.signal ?? "no signal"}) before the WebView2 page came up (another instance already running?)`);
    if (!page) {
      printDiagnostics(child.pid, port);
      fail(`no WebView2 page on port ${port} after ${timeoutMs / 1000}s`);
      return 2;
    }
    log(`boot-check: CDP page ${page.url}`);
    cdp = await connect(page.webSocketDebuggerUrl, (m) => {
      const d = describeCdpEvent(m);
      if (d) events.push(d);
    });
    await cdp.send("Runtime.enable");
    let okSince;
    let last = { status: "pending", reason: "no snapshot yet" };
    while (Date.now() < deadline) {
      if (exitInfo) return fail(`the app exited (code ${exitInfo.code}) while loading the interface`);
      const m = await cdp.send("Runtime.evaluate", { expression: SNAPSHOT_EXPRESSION, returnByValue: true });
      const snapshot = m.result?.result?.value;
      lastText = typeof snapshot?.text === "string" ? snapshot.text : lastText;
      last = bootVerdict(snapshot);
      if (last.status === "broken") return fail(last.reason);
      if (last.status === "ok") {
        okSince ??= Date.now();
        if (Date.now() - okSince >= settleMs) {
          log(`boot-check: OK: ${last.reason}, still fine after ${settleMs / 1000}s`);
          return 0;
        }
      } else okSince = undefined;
      await sleep(500);
    }
    return fail(`the interface did not load in ${timeoutMs / 1000}s (${last.reason})`);
  } finally {
    cdp?.close();
    killTree(child);
    // O WebView2 solta a pasta de dados um pouco depois de o processo cair.
    for (let i = 0; i < 10; i++) {
      try {
        rmSync(dataDir, { recursive: true, force: true });
        break;
      } catch {
        await sleep(500);
      }
    }
  }
}

/** Abre o app com pasta de dados vazia e amostra a janela a cada 2 s (até 60 s para aparecer, depois `seconds`). */
export async function livenessCheck({ exe, port }, seconds = 30) {
  const dataDir = mkdtempSync(path.join(tmpdir(), "multialt-alive-"));
  writeFileSync(path.join(dataDir, "RAMSettings.ini"), SEED_SETTINGS);
  const child = spawnApp({ exe, port, dataDir });
  const t0 = Date.now();
  const samples = [];
  try {
    let shownAt;
    while (Date.now() - t0 < (60 + seconds + 5) * 1000) {
      const r = spawnSync("powershell", ["-NoProfile", "-Command", `$p = Get-Process -Id ${Number(child.pid)} -ErrorAction SilentlyContinue; if ($p) { $p.MainWindowTitle } else { "<gone>" }`], { encoding: "utf8", windowsHide: true });
      const out = `${r.stdout ?? ""}`.trim();
      const sample = { at: Math.round((Date.now() - t0) / 1000), alive: out !== "<gone>", title: out === "<gone>" ? "" : out };
      samples.push(sample);
      if (!sample.alive) break;
      if (sample.title && shownAt === undefined) shownAt = sample.at;
      if (shownAt !== undefined && sample.at - shownAt >= seconds) break;
      if (shownAt === undefined && sample.at >= 60) break;
      await sleep(2000);
    }
    const v = livenessVerdict(samples, seconds);
    if (v.ok) console.log(`boot-check: OK (app alive, no page check on this runner): ${v.reason}`);
    else console.error(`boot-check: FAILED: ${v.reason}`);
    return v.ok ? 0 : 1;
  } finally {
    killTree(child);
    for (let i = 0; i < 10; i++) {
      try {
        rmSync(dataDir, { recursive: true, force: true });
        break;
      } catch {
        await sleep(500);
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const opts = parseArgs(process.argv.slice(2));
  bootCheck(opts)
    .then(async (code) => {
      // Sem página porque a porta não abriu: no runner do GitHub, e só lá, vale a prova de app vivo. No PC do dono a
      // prova é sempre a da tela inteira (CLAUDE.md: a grátis só sai depois de o exe abrir neste PC).
      if (code !== 2 || process.env.GITHUB_ACTIONS !== "true" || process.platform !== "win32") return code;
      console.error("boot-check: the debugging port never opens on this runner; checking that the app stays up instead");
      return livenessCheck(opts);
    })
    .then((code) => process.exit(code ? 1 : 0))
    .catch((e) => {
      console.error(`boot-check: FAILED: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    });
}
