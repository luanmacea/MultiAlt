import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

/**
 * O script do modo escuro/claro que o backend injeta no roblox.com da aba
 * Webview (src-tauri/src/commands/roblox_web_theme.js). Roda aqui de verdade,
 * com o mesmo preenchimento do `theme_script` do Rust, num ambiente de mentira
 * (localStorage, location, document.body).
 */
const TEMPLATE = readFileSync(
  path.resolve(__dirname, "../../../src-tauri/src/commands/roblox_web_theme.js"),
  "utf8"
);

function script(userId: number, dark: boolean, live: boolean): string {
  return TEMPLATE.split("__USER_ID__").join(String(userId))
    .split("__DARK__").join(String(dark))
    .split("__LIVE__").join(String(live));
}

function makeSite(options: { host?: string; theme?: string | null; bodyClass?: string; api?: Record<string, unknown> } = {}) {
  const store = new Map<string, string>();
  if (options.theme != null) store.set("theme", options.theme);
  const localStorage = {
    getItem: (k: string) => (store.has(k) ? (store.get(k) as string) : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
  };
  const classes = new Set((options.bodyClass ?? "").split(" ").filter(Boolean));
  const observers: Array<() => void> = [];
  const classList = {
    contains: (c: string) => classes.has(c),
    add: (c: string) => void classes.add(c),
    remove: (c: string) => void classes.delete(c),
  };
  const document = { body: { classList }, documentElement: {}, cookie: "" };
  const reload = vi.fn();
  const location = { hostname: options.host ?? "www.roblox.com", reload };
  const window: { Roblox?: Record<string, Record<string, unknown>> } = options.api
    ? { Roblox: { "core-scripts": { "color-mode": options.api } } }
    : {};
  const timers: Array<() => void> = [];
  const setTimeout = (fn: () => void) => void timers.push(fn);
  // Só o que o script usa: chama `keep` quando a classe do <body> muda.
  class MutationObserver {
    constructor(private readonly callback: () => void) {}
    observe() {
      observers.push(this.callback);
    }
    disconnect() {}
  }
  const run = (code: string) =>
    new Function("window", "location", "localStorage", "document", "setTimeout", "MutationObserver", code)(
      window,
      location,
      localStorage,
      document,
      setTimeout,
      MutationObserver
    );
  /** O site troca as classes do <body> (como a Home faz) e os vigias acordam. */
  const siteSetsBody = (value: string) => {
    classes.clear();
    value.split(" ").filter(Boolean).forEach((c) => classes.add(c));
    observers.forEach((fn) => fn());
  };
  /** O Theme.js publica a API como o site faz: `Roblox["core-scripts"]["color-mode"] = api`. */
  const publishApi = (api: Record<string, unknown>) => {
    const roblox = (window.Roblox ??= {});
    const scripts = (roblox["core-scripts"] ??= {});
    scripts["color-mode"] = api;
  };
  return { store, classes, reload, run, document, publishApi, siteSetsBody, flush: () => timers.splice(0).forEach((fn) => fn()) };
}

function savedTheme(store: Map<string, string>) {
  return JSON.parse(store.get("theme") ?? "null");
}

describe("roblox.com theme script (Webview)", () => {
  it("writes the signed-in account's mode in the site's own format before the page runs", () => {
    const site = makeSite();
    site.run(script(4242, true, false));
    expect(savedTheme(site.store)).toEqual({ version: 0, data: [[4242, 1]] });
    const light = makeSite();
    light.run(script(4242, false, false));
    expect(savedTheme(light.store)).toEqual({ version: 0, data: [[4242, 0]] });
    // O script de inicialização nunca recarrega nem grava a escolha.
    expect(site.reload).not.toHaveBeenCalled();
    expect(site.store.has("multialt.webview.colorMode")).toBe(false);
  });

  it("replaces this account's entry and keeps the others", () => {
    const site = makeSite({ theme: JSON.stringify({ version: 0, data: [[1, 2, true], [4242, 0], "junk"] }) });
    site.run(script(4242, true, false));
    expect(savedTheme(site.store)).toEqual({ version: 0, data: [[1, 2, true], [4242, 1]] });
    const broken = makeSite({ theme: "{not json" });
    broken.run(script(9, true, false));
    expect(savedTheme(broken.store)).toEqual({ version: 0, data: [[9, 1]] });
  });

  it("only touches roblox.com pages", () => {
    for (const host of ["example.com", "evilroblox.com", "roblox.com.evil.example", ""]) {
      const site = makeSite({ host });
      site.run(script(1, true, false));
      expect(site.store.has("theme")).toBe(false);
    }
    const sub = makeSite({ host: "create.roblox.com" });
    sub.run(script(1, true, false));
    expect(savedTheme(sub.store)).toEqual({ version: 0, data: [[1, 1]] });
  });

  it("the click wins over the mode the session started with, on the next pages too", () => {
    const site = makeSite({ bodyClass: "light-theme" });
    site.run(script(5, false, true)); // clicou em claro... e depois em escuro:
    site.run(script(5, true, true));
    expect(site.store.get("multialt.webview.colorMode")).toBe("dark");
    // Próxima página: o script de inicialização foi criado com "claro".
    site.run(script(5, false, false));
    expect(savedTheme(site.store)).toEqual({ version: 0, data: [[5, 1]] });
  });

  // Medido no exe em 13/11/2026: trocar o modo com a página aberta muda o
  // <body>, mas os componentes do site já montaram com o modo antigo.
  it("the click saves the choice and reloads, so the page mounts in the new mode", () => {
    const setColorModeOverride = vi.fn();
    const site = makeSite({ bodyClass: "light-theme", api: { setColorModeOverride } });
    site.run(script(5, true, true));
    expect(site.store.get("multialt.webview.colorMode")).toBe("dark");
    expect(site.reload).toHaveBeenCalledTimes(1);
  });

  // Logado, o servidor manda o <body> com a classe do modo e o Theme.js a
  // respeita antes do localStorage: o modo entra no instante em que ele
  // publica a API, antes de ler a classe.
  it("applies the mode the moment the site publishes its color-mode API", () => {
    const site = makeSite({ bodyClass: "light-theme color-mode-light" });
    site.run(script(7, true, false));
    const setColorModeOverride = vi.fn();
    site.publishApi({ setColorModeOverride, setColorMode: vi.fn() });
    expect(setColorModeOverride).toHaveBeenCalledWith("dark");
    site.flush();
    expect(setColorModeOverride).toHaveBeenCalledTimes(1);
    expect(site.reload).not.toHaveBeenCalled();
  });

  it("falls back to waiting for the API when the page replaces window.Roblox", () => {
    const site = makeSite();
    site.run(script(7, false, false));
    const setColorMode = vi.fn();
    // Outro script troca o objeto inteiro: a armadilha some, a espera acha.
    site.run("window.Roblox = {};");
    site.publishApi({ setColorMode });
    expect(setColorMode).not.toHaveBeenCalled();
    site.flush();
    expect(setColorMode).toHaveBeenCalledWith("light");
  });

  // Medido no exe: na Home, um script do site tira as classes de modo do
  // <body> alguns segundos depois de carregar, e a página voltava ao branco.
  it("puts the mode classes back when the site strips them", () => {
    const site = makeSite({ bodyClass: "rbx-body light-theme color-mode-light" });
    site.run(script(7, true, false));
    expect(site.classes.has("dark-theme")).toBe(true);
    expect(site.classes.has("light-theme")).toBe(false);
    site.siteSetsBody("rbx-body builder-font");
    expect(site.classes.has("dark-theme")).toBe(true);
    expect(site.classes.has("color-mode-dark")).toBe(true);
    expect(site.classes.has("rbx-body")).toBe(true);
  });

  it("also leaves the site's own override cookie, read before localStorage", () => {
    const site = makeSite();
    site.run(script(7, true, false));
    expect(site.document.cookie).toContain("RBXThemeOverride=dark");
    expect(site.document.cookie).toContain("domain=.roblox.com");
    const light = makeSite();
    light.run(script(7, false, false));
    expect(light.document.cookie).toContain("RBXThemeOverride=light");
  });
});

/**
 * As mesmas páginas num DOM de verdade (happy-dom), com o MutationObserver de
 * verdade: o vigia olha o documento inteiro, não só o <body>.
 *
 * Relato do dono (14/11/2026, Home em claro): cabeçalho, barra da esquerda e
 * fundo escuros com texto claro; cartões, busca e títulos claros. O CSS do site
 * tem `.rbx-header.dark-theme` e `.rbx-left-col.dark-theme`: a classe de modo
 * também vem **nesses elementos**, e o vigia antigo só cuidava do <body>.
 */
describe("roblox.com theme script on a real page (Webview)", () => {
  type Page = { doc: Document; reload: ReturnType<typeof vi.fn>; settle: () => Promise<void> };
  const SERVER_DARK =
    '<div id="header" class="navbar-fixed-top rbx-header dark-theme"><input class="input-field"></div>' +
    '<div id="navigation" class="rbx-left-col dark-theme"></div>' +
    '<div class="content"><h2 class="section-title">Continue</h2></div>';
  const SERVER_LIGHT = SERVER_DARK.split("dark-theme").join("light-theme");

  /** Uma navegação: documento novo, o mesmo localStorage (a sessão da aba). */
  function openPage(store: Map<string, string>, bodyClass: string, inner: string, code: string): Page {
    const doc = document.implementation.createHTMLDocument("roblox");
    doc.body.className = bodyClass;
    doc.body.innerHTML = inner;
    const localStorage = {
      getItem: (k: string) => (store.has(k) ? (store.get(k) as string) : null),
      setItem: (k: string, v: string) => void store.set(k, String(v)),
    };
    const reload = vi.fn();
    new Function("window", "location", "localStorage", "document", "setTimeout", "MutationObserver", code)(
      {},
      { hostname: "www.roblox.com", reload },
      localStorage,
      doc,
      () => undefined,
      MutationObserver
    );
    const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    return { doc, reload, settle };
  }

  /** Toda classe de modo da página (html, body e o resto). */
  function modeClasses(doc: Document) {
    const all = [doc.documentElement, ...Array.from(doc.querySelectorAll("*"))];
    const has = (c: string) => all.filter((el) => el.classList.contains(c)).length;
    return { dark: has("dark-theme") + has("color-mode-dark"), light: has("light-theme") + has("color-mode-light") };
  }

  function expectAllLight(doc: Document) {
    expect(modeClasses(doc).dark).toBe(0);
    for (const el of [doc.documentElement, doc.body]) {
      expect(el.classList.contains("light-theme")).toBe(true);
      expect(el.classList.contains("color-mode-light")).toBe(true);
    }
    expect(doc.querySelector(".rbx-header")?.classList.contains("light-theme")).toBe(true);
    expect(doc.querySelector(".rbx-left-col")?.classList.contains("light-theme")).toBe(true);
  }

  function expectAllDark(doc: Document) {
    expect(modeClasses(doc).light).toBe(0);
    for (const el of [doc.documentElement, doc.body]) {
      expect(el.classList.contains("dark-theme")).toBe(true);
      expect(el.classList.contains("color-mode-dark")).toBe(true);
    }
    expect(doc.querySelector(".rbx-header")?.classList.contains("dark-theme")).toBe(true);
    expect(doc.querySelector(".rbx-left-col")?.classList.contains("dark-theme")).toBe(true);
  }

  it("light mode turns the header and the left nav light too, not only the body", async () => {
    const page = openPage(new Map(), "rbx-body color-mode-light light-theme builder-font", SERVER_DARK, script(7, false, false));
    await page.settle();
    expectAllLight(page.doc);
    // O resto das classes fica.
    expect(page.doc.querySelector("#header")?.className).toContain("navbar-fixed-top rbx-header");
    expect(page.doc.body.classList.contains("builder-font")).toBe(true);
  });

  it("dark mode does the same the other way round", async () => {
    const page = openPage(new Map(), "rbx-body color-mode-light light-theme", SERVER_LIGHT, script(7, true, false));
    await page.settle();
    expectAllDark(page.doc);
  });

  // `:root` do CSS do site segue `prefers-color-scheme`; a classe no <html>
  // vence (vem depois no CSS), mesmo se a preferência do WebView2 falhar.
  it("marks the <html> element too, so the page canvas follows the chosen mode", async () => {
    const page = openPage(new Map(), "rbx-body", "", script(7, false, false));
    await page.settle();
    expect(page.doc.documentElement.classList.contains("color-mode-light")).toBe(true);
    expect(page.doc.documentElement.classList.contains("light-theme")).toBe(true);
  });

  it("parts the site mounts later (React) are switched as they arrive", async () => {
    const page = openPage(new Map(), "rbx-body", "", script(7, false, false));
    await page.settle();
    const later = page.doc.createElement("div");
    later.className = "featured-game-container dark-theme";
    later.innerHTML = '<div class="popover color-mode-dark"></div>';
    page.doc.body.appendChild(later);
    await page.settle();
    expect(later.classList.contains("light-theme")).toBe(true);
    expect(later.classList.contains("dark-theme")).toBe(false);
    expect(later.firstElementChild?.classList.contains("color-mode-light")).toBe(true);
    // E quando um componente troca a classe de novo.
    page.doc.querySelector(".rbx-body")?.classList.add("dark-theme");
    later.classList.add("dark-theme");
    await page.settle();
    expect(modeClasses(page.doc).dark).toBe(0);
  });

  // O Theme.js força escuro quando o <body> tem o tema de Halloween, e o CSS
  // desse tema põe uma imagem escura de fundo na Home.
  it("drops the seasonal dark theme only in light mode", async () => {
    const light = openPage(new Map(), "rbx-body theme-halloween-2026", "", script(7, false, false));
    await light.settle();
    expect(light.doc.body.classList.contains("theme-halloween-2026")).toBe(false);
    const dark = openPage(new Map(), "rbx-body theme-halloween-2026", "", script(7, true, false));
    await dark.settle();
    expect(dark.doc.body.classList.contains("theme-halloween-2026")).toBe(true);
  });

  it("switching dark → light → dark gives a whole page in each mode, on every next page", async () => {
    // A sessão começou em escuro (o script de inicialização nasce com `true`).
    const store = new Map<string, string>();
    const init = script(42, true, false);
    let page = openPage(store, "rbx-body color-mode-light light-theme", SERVER_DARK, init);
    await page.settle();
    expectAllDark(page.doc);

    // Clique em claro: grava e recarrega.
    const toLight = openPage(store, "rbx-body", "", script(42, false, true));
    expect(toLight.reload).toHaveBeenCalledTimes(1);
    for (const next of [SERVER_DARK, SERVER_LIGHT]) {
      page = openPage(store, "rbx-body color-mode-dark dark-theme", next, init);
      await page.settle();
      expectAllLight(page.doc);
      expect(savedTheme(store)).toEqual({ version: 0, data: [[42, 0]] });
    }

    // Clique em escuro de novo.
    openPage(store, "rbx-body", "", script(42, true, true));
    page = openPage(store, "rbx-body color-mode-light light-theme", SERVER_LIGHT, init);
    await page.settle();
    expectAllDark(page.doc);
    expect(savedTheme(store)).toEqual({ version: 0, data: [[42, 1]] });
  });

  it("a page change fixes only what changed, without re-scanning the whole document", async () => {
    const page = openPage(new Map(), "rbx-body", SERVER_DARK, script(7, false, false));
    await page.settle();
    expectAllLight(page.doc);
    const scan = vi.spyOn(page.doc, "querySelectorAll");
    const card = page.doc.createElement("div");
    card.innerHTML = '<span class="popover dark-theme"></span>';
    card.className = "featured-game-container dark-theme";
    page.doc.body.appendChild(card);
    page.doc.querySelector(".rbx-left-col")!.className = "rbx-left-col dark-theme";
    await page.settle();
    expect(scan).not.toHaveBeenCalled();
    scan.mockRestore();
    expectAllLight(page.doc);
    expect(card.classList.contains("light-theme")).toBe(true);
    expect(card.querySelector(".popover")?.classList.contains("light-theme")).toBe(true);
  });

  it("never loops: once the page is in the mode, nothing more is written", async () => {
    const page = openPage(new Map(), "rbx-body", SERVER_DARK, script(7, false, false));
    await page.settle();
    const records: MutationRecord[] = [];
    const spy = new MutationObserver((list) => records.push(...list));
    spy.observe(page.doc, { subtree: true, attributes: true, attributeFilter: ["class"] });
    await page.settle();
    await page.settle();
    expect(records).toHaveLength(0);
    spy.disconnect();
  });
});
