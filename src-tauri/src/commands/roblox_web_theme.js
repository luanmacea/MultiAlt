// Modo escuro/claro do roblox.com na aba Webview (PRO). Desde 2026 o site
// guarda o modo **no navegador**, não mais na conta. Ver
// docs/features/roblox-webview.md, "Modo escuro".
//
// Medido no exe em 13/11/2026 (conta de teste, com diagnóstico na página):
// - logado, o servidor já manda o <body> com `color-mode-light light-theme`, e
//   o Theme.js do site respeita essa classe antes do cookie e do localStorage;
// - trocar a classe depois (pela API `color-mode` do site) muda o <body>, mas a
//   página continua clara: os componentes do site leem o modo ao montar.
// Por isso o modo é aplicado no instante em que o Theme.js publica a API
// (`window.Roblox["core-scripts"]["color-mode"] = ...`), antes de ele ler a
// classe do <body> e antes de qualquer componente montar. O clique grava a
// escolha e recarrega a página.
//
// Modelo preenchido em Rust (`theme_script`): __USER_ID__ (número), __DARK__ e
// __LIVE__ (true/false). Com __LIVE__ = false é o script de inicialização
// (roda antes da página, em toda navegação); com true, o clique no botão.
(function () {
  var USER = __USER_ID__;
  var DEFAULT_DARK = __DARK__;
  var LIVE = __LIVE__;
  // A escolha feita com a aba aberta vale para as próximas páginas desta
  // sessão (o script de inicialização foi criado com o valor de antes).
  var PREF = "multialt.webview.colorMode";
  try {
    if (!/(^|\.)roblox\.com$/i.test(location.hostname)) return;
    if (LIVE) localStorage.setItem(PREF, DEFAULT_DARK ? "dark" : "light");
    var pref = localStorage.getItem(PREF);
    var dark = pref === "dark" ? true : pref === "light" ? false : DEFAULT_DARK;
    var mode = dark ? "dark" : "light";

    // O formato do próprio site: `{"version":0,"data":[[userId, modo]]}`,
    // modo 0 = claro, 1 = escuro, 2 = sistema. As outras contas ficam.
    var data = [];
    try {
      var saved = JSON.parse(localStorage.getItem("theme") || "null");
      if (saved && Array.isArray(saved.data)) {
        data = saved.data.filter(function (entry) {
          return Array.isArray(entry) && entry[0] !== USER;
        });
      }
    } catch (ignored) {
      data = [];
    }
    data.push([USER, dark ? 1 : 0]);
    localStorage.setItem("theme", JSON.stringify({ version: 0, data: data }));
    // O cookie de sobreposição que o Theme.js lê antes do localStorage.
    try {
      document.cookie = "RBXThemeOverride=" + mode + "; domain=.roblox.com; path=/; max-age=31536000; SameSite=Lax";
    } catch (ignored) {
      // sem cookie: a API abaixo ainda vale
    }

    if (LIVE) {
      // Os componentes do site só leem o modo ao montar: recarrega, e o script
      // de inicialização aplica antes de eles montarem.
      location.reload();
      return;
    }

    var applied = false;
    var apply = function (api) {
      if (applied || !api) return applied;
      try {
        if (typeof api.setColorModeOverride === "function") api.setColorModeOverride(mode);
        else if (typeof api.setColorMode === "function") api.setColorMode(mode);
        else if (typeof api.setMode === "function") api.setMode(mode);
        else return false;
        applied = true;
      } catch (ignored) {
        applied = false;
      }
      return applied;
    };

    // Pega a API no instante em que o Theme.js a publica.
    try {
      var roblox = window.Roblox || (window.Roblox = {});
      var scripts = roblox["core-scripts"] || (roblox["core-scripts"] = {});
      var published = scripts["color-mode"];
      if (published) {
        apply(published);
      } else {
        Object.defineProperty(scripts, "color-mode", {
          configurable: true,
          enumerable: true,
          get: function () {
            return published;
          },
          set: function (api) {
            published = api;
            apply(api);
          },
        });
      }
    } catch (ignored) {
      // a espera abaixo cobre
    }

    // Um vigia põe a página inteira no modo escolhido e a mantém assim:
    // - <body> e <html>: medido no exe (13/11/2026), na Home um script do site
    //   **tira** as classes de modo do <body> alguns segundos depois de carregar
    //   (fica só `rbx-body builder-font`). No <html> porque o `:root` do CSS do
    //   site segue `prefers-color-scheme`, e `.color-mode-light/dark` vem
    //   depois no CSS e vence: o fundo da página não depende do WebView2;
    // - os outros elementos: relato do dono (14/11/2026, claro na Home) —
    //   cabeçalho, barra da esquerda e fundo escuros, cartões e busca claros. O
    //   CSS do site tem `.rbx-header.dark-theme`, `.rbx-left-col.dark-theme`,
    //   `.popover.dark-theme`...: a classe de modo vem também nesses elementos
    //   (do servidor, pelo tema antigo da conta, ou de componentes) e vence a
    //   do <body>. O vigia troca a classe oposta pela do modo;
    // - no claro, sai o tema de Halloween (`theme-halloween-*`): com ele o
    //   Theme.js força escuro e o CSS põe uma imagem escura no fundo da Home.
    // Só mexe quando há algo fora do lugar (`classList.remove` de uma classe
    // que nem está lá já dispara o observador), então não entra em laço.
    var want = dark ? ["dark-theme", "color-mode-dark"] : ["light-theme", "color-mode-light"];
    var drop = dark ? ["light-theme", "color-mode-light", "color-mode-system"] : ["dark-theme", "color-mode-dark", "color-mode-system"];
    var swap = dark
      ? [["light-theme", "dark-theme"], ["color-mode-light", "color-mode-dark"]]
      : [["dark-theme", "light-theme"], ["color-mode-dark", "color-mode-light"]];
    var opposite = "." + swap[0][0] + ", ." + swap[1][0];
    var seasonal = function (list) {
      var found = [];
      if (dark) return found;
      for (var i = 0; i < list.length; i++) {
        if (/^theme-halloween/.test(list[i])) found.push(list[i]);
      }
      return found;
    };
    var fixRoot = function (el) {
      if (!el || !el.classList) return;
      var list = el.classList;
      var missing = want.some(function (c) {
        return !list.contains(c);
      });
      var extra = drop.some(function (c) {
        return list.contains(c);
      });
      var season = seasonal(list);
      if (!missing && !extra && !season.length) return;
      drop.concat(season).forEach(function (c) {
        if (list.contains(c)) list.remove(c);
      });
      want.forEach(function (c) {
        if (!list.contains(c)) list.add(c);
      });
    };
    var fixEl = function (el) {
      if (!el || !el.classList || el === document.body || el === document.documentElement) return;
      swap.forEach(function (pair) {
        if (!el.classList.contains(pair[0])) return;
        el.classList.remove(pair[0]);
        if (!el.classList.contains(pair[1])) el.classList.add(pair[1]);
      });
    };
    var fixTree = function (node) {
      if (!node || node.nodeType !== 1) return;
      fixEl(node);
      if (typeof node.querySelectorAll !== "function") return;
      var found = node.querySelectorAll(opposite);
      for (var i = 0; i < found.length; i++) fixEl(found[i]);
    };
    var keep = function (records) {
      fixRoot(document.documentElement);
      fixRoot(document.body);
      // Sem a lista do vigia (primeira passada): o documento inteiro, uma vez.
      if (!records || !records.length) {
        fixTree(document.documentElement);
        return;
      }
      // Depois, só o que mudou: o elemento que trocou de classe e os que
      // entraram (com os filhos). Varrer o documento a cada lote pesava na
      // montagem da página (06/12/2026, comparação com outro gerenciador).
      for (var r = 0; r < records.length; r++) {
        var rec = records[r];
        if (rec.type === "attributes") fixEl(rec.target);
        else if (rec.addedNodes) for (var n = 0; n < rec.addedNodes.length; n++) fixTree(rec.addedNodes[n]);
      }
    };
    keep();
    // O documento inteiro (o script roda antes de existir <html>/<body>):
    // elementos novos e toda troca de classe.
    if (typeof MutationObserver === "function") {
      new MutationObserver(keep).observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class"],
      });
    }

    // Reserva: se algum script trocar o `window.Roblox` inteiro, procura a API
    // por até ~10 s.
    var tries = 0;
    var wait = function () {
      if (applied || ++tries > 100) return;
      var r = window.Roblox;
      if (apply(r && r["core-scripts"] && r["core-scripts"]["color-mode"])) return;
      setTimeout(wait, 100);
    };
    setTimeout(wait, 0);
  } catch (failed) {
    if (LIVE) location.reload();
  }
})();
