/// <reference types="vitest/config" />
// Plugins do front: React (JSX/Fast Refresh) e Tailwind 4.
import { default as react } from "@vitejs/plugin-react";
import { default as tailwindcss } from "@tailwindcss/vite";
import * as vite from "vite";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import { buildEnvProblem } from "./scripts/buildEnvGuard";
import { testBuildLabel } from "./scripts/testBuildLabel";

// Endereço do dev server quando o Tauri roda em outro aparelho (`tauri dev` em celular/rede).
const devHost = process.env.TAURI_DEV_HOST;

/**
 * Modo harness (`bun run dev:ui`): roda o frontend de verdade no navegador com
 * o lado Tauri trocado por dublês, para validar a interface sem compilar o app.
 * Ver `docs/development.md#validando-a-ui-no-navegador`.
 */
const uiHarness = process.env.UI_HARNESS === "1";

/** Caminho absoluto de um dublê do harness (alias do Vite não aceita relativo). */
function harnessModule(name: string): string {
  return fileURLToPath(new URL(`./src/dev/harness/${name}.ts`, import.meta.url));
}

/** `git <args>` para o rótulo da build de teste (scripts/testBuildLabel.ts). */
const git = (args: string) =>
  execSync(`git ${args}`, { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();

/**
 * Build PRO? Anda junto com a feature `pro` do Cargo (o workflow liga os dois).
 * Na build grátis vira `false` em tempo de compilação e o Vite descarta as
 * telas PRO (src/pro/edition.ts). Os testes (vitest) rodam como PRO, porque
 * cobrem as funções pagas; os testes da build grátis trocam o módulo
 * `src/pro/edition` por mock.
 */
const proBuild = process.env.MULTIALT_PRO === "1";

export default vite.defineConfig(({ command }) => {
  // Uma build nunca sai com variável de teste sobrando no ambiente: `VITEST`
  // poria as telas PRO na grátis e `UI_HARNESS` trocaria o Tauri por dublês
  // (scripts/buildEnvGuard.ts). O dev server e o vitest não passam por aqui.
  const problem = buildEnvProblem(command, process.env);
  if (problem) throw new Error(problem);
  return {
  plugins: [react(), tailwindcss()],
  define: {
    // Só o `build:test` (MULTIALT_TEST_BUILD=1) leva "+ test <commit>"; publicada mostra só a versão.
    __TEST_BUILD_LABEL__: JSON.stringify(testBuildLabel(process.env, git)),
    __MULTIALT_PRO__: JSON.stringify(proBuild),
  },
  clearScreen: false, // deixa o log do Rust visível no mesmo terminal
  resolve: uiHarness
    ? {
        alias: {
          "@tauri-apps/api/core": harnessModule("core"),
          "@tauri-apps/api/event": harnessModule("event"),
          "@tauri-apps/api/window": harnessModule("window"),
          "@tauri-apps/api/webview": harnessModule("webview"),
          "@tauri-apps/api/app": harnessModule("app"),
        },
      }
    : undefined,
  // O alias troca um pacote por arquivo nosso, e o Vite pre-empacota pacote em
  // `node_modules/.vite/deps` — cache que NAO invalida quando o dublê muda. Sem
  // este `exclude` o navegador recebe um harness velho sem avisar ninguém.
  optimizeDeps: uiHarness
    ? { exclude: ["@tauri-apps/api/core", "@tauri-apps/api/event", "@tauri-apps/api/window", "@tauri-apps/api/webview", "@tauri-apps/api/app"] }
    : undefined,
  // Porta fixa: o `devUrl` do tauri.conf.json aponta para ela, então ocupada = erro.
  server: {
    port: 1420, strictPort: true,
    host: devHost || false,
    hmr: devHost ? { protocol: "ws", host: devHost, port: 1421 } : undefined,
    // O Rust compila em src-tauri; recarregar a página a cada build seria ruído.
    watch: { ignored: ["**/src-tauri/**"] },
  },
  test: {
    // Esperas de 5 s em vez de 1 s: o check paralelo inteiro deixava testes lentos (src/test-utils/asyncTimeout.setup.ts).
    setupFiles: ["src/test-utils/asyncTimeout.setup.ts"],
    // Teto de 15 s por teste (o padrão é 5): com o PC ocupado (jogo aberto, 549 arquivos em paralelo) os testes
    // do painel e do SHARE_GUARD, ~1 s sozinhos, passavam dos 5 s e caíam por tempo (29/11/2026). Teste travado
    // de verdade continua falhando, só 10 s depois.
    testTimeout: 15_000,
    // Testes leem o index.css por `?raw` (assim o `vitest related` enxerga a dependência); sem isto o CSS chega vazio.
    css: { include: [/index\.css/] },
    // Dois projetos (12/12/2026): `scripts/` e `.github/scripts` não usam DOM e rodam em node (montar o
    // happy-dom custava 23% do tempo e tentava baixar fontes da rede); `src/` e `server/` (páginas HTML) ficam no happy-dom.
    projects: [
      {
        extends: true,
        test: {
          name: "dom",
          environment: "happy-dom",
          // Sem rede nos testes: o happy-dom não baixa CSS/fontes externos (fonts.googleapis.com), só trata como carregado.
          environmentOptions: { happyDOM: { settings: { disableCSSFileLoading: true, handleDisabledFileLoadingAsSuccess: true } } },
          include: ["src/**/*.test.{ts,tsx}", "server/**/*.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          // Sem um contexto novo por arquivo: quase só funções puras, e é o que roda em todo commit (15 s → 8 s).
          // No happy-dom isso deixou testes de tela instáveis, então lá cada arquivo segue isolado.
          isolate: false,
          // Os scripts de release (.github/scripts) também têm testes: a regra do número da versão decide o que sai publicado.
          include: [".github/scripts/**/*.test.mjs", "scripts/**/*.test.ts"],
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: [
        "src/scripting/**",
        "src/components/server-list/types.ts",
        "src/components/dialogs/ScriptsDialog.tsx",
      ],
    },
  },
  };
});
