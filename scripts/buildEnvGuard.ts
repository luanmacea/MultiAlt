/**
 * O que nunca pode estar no ambiente de um `vite build` (auditoria de
 * 19/11/2026, C-05). Usado pelo vite.config.ts, que recusa a build.
 *
 * - `VITEST`: os testes rodam como PRO (`proBuild` no vite.config.ts liga com
 *   `VITEST=true`). Sobrando no ambiente — um terminal aberto por um teste, um
 *   script chamado de dentro do vitest —, a build **grátis** saía com as telas
 *   PRO dentro, sem aviso nenhum.
 * - `UI_HARNESS`: troca o lado Tauri por dublês (`bun run dev:ui`). Numa build,
 *   o app publicado falaria com os dublês em vez do backend.
 *
 * Só a build é recusada: o dev server (`vite`, `bun run dev:ui`) e o próprio
 * vitest continuam como sempre (`command` = "serve").
 */
export const FORBIDDEN_BUILD_ENV = ["VITEST", "UI_HARNESS"] as const;

const WHY: Record<(typeof FORBIDDEN_BUILD_ENV)[number], string> = {
  VITEST: "a build made now would ship the PRO screens inside the free app",
  UI_HARNESS: "a build made now would ship the browser test doubles instead of the real Tauri API",
};

/** A frase do erro, ou `null` quando a build pode sair. Puro. */
export function buildEnvProblem(command: string, env: Record<string, string | undefined>): string | null {
  if (command !== "build") return null;
  for (const name of FORBIDDEN_BUILD_ENV) {
    if ((env[name] ?? "").trim() !== "") {
      return `Refusing to build: ${name} is set in the environment (${WHY[name]}). Unset ${name} and build again.`;
    }
  }
  return null;
}
