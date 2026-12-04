/**
 * `--remap-path-prefix` das builds: sem isto o exe leva
 * o caminho de quem compilou (`C:\Users\<nome>\.cargo\registry\…`, nos locais
 * de panic e de erro das dependências). O `trim-paths` do Cargo ainda não é
 * estável (1.96), então o wrapper do `bun run tauri` ([tauri-cli.ts]) acrescenta
 * os prefixos ao RUSTFLAGS na hora do `tauri build`, calculados do ambiente —
 * nenhum caminho de pessoa fica escrito no repositório.
 *
 * Muda o binário: build nova com isto passa pelo scan do antivírus.
 */
import { posix, win32 } from "node:path";

/** Junta no estilo do próprio caminho (o do Windows com contrabarra), não no do sistema que roda: o teste roda no CI do Linux. */
const joinLike = (base: string, ...rest: string[]) => (/^[A-Za-z]:[\\/]|\\/.test(base) ? win32 : posix).join(base, ...rest);

/** Por que nome neutro cada prefixo é trocado dentro do exe. */
export const REMAP_TARGETS = { home: "~", repo: "multialt", cargo: "cargo" } as const;

type Env = Record<string, string | undefined>;
const set = (v: string | undefined): v is string => v !== undefined && v.trim() !== "";

/**
 * Os pares `[de, para]` na ordem em que vão para o rustc: o mais geral
 * primeiro, porque, quando dois casam, vale o **último**.
 */
export function remapPrefixes(env: Env, repoRoot: string): Array<[string, string]> {
  const home = set(env.USERPROFILE) ? env.USERPROFILE : set(env.HOME) ? env.HOME : undefined;
  const cargoHome = set(env.CARGO_HOME) ? env.CARGO_HOME : home ? joinLike(home, ".cargo") : undefined;
  const pairs: Array<[string, string]> = [];
  if (home) pairs.push([home, REMAP_TARGETS.home]);
  pairs.push([repoRoot, REMAP_TARGETS.repo]);
  if (cargoHome) pairs.push([cargoHome, REMAP_TARGETS.cargo]);
  return pairs;
}

/**
 * As variáveis que levam os prefixos, **somadas** às flags que já existem:
 * `CARGO_ENCODED_RUSTFLAGS` (quando definido, o Cargo ignora o RUSTFLAGS) ou
 * o RUSTFLAGS. Caminho com espaço só cabe na forma codificada.
 */
export function remappedRustflagsEnv(env: Env, pairs: Array<[string, string]>): Record<string, string> {
  const flags = pairs.map(([from, to]) => `--remap-path-prefix=${from}=${to}`);
  if (env.CARGO_ENCODED_RUSTFLAGS !== undefined) {
    const existing = env.CARGO_ENCODED_RUSTFLAGS === "" ? [] : [env.CARGO_ENCODED_RUSTFLAGS];
    return { CARGO_ENCODED_RUSTFLAGS: [...existing, ...flags].join("\x1f") };
  }
  const existing = (env.RUSTFLAGS ?? "").split(/\s+/).filter(Boolean);
  if (flags.some((flag) => /\s/.test(flag))) {
    return { CARGO_ENCODED_RUSTFLAGS: [...existing, ...flags].join("\x1f") };
  }
  return { RUSTFLAGS: [...existing, ...flags].join(" ") };
}

/** O ambiente a mais de um `tauri <args>`: só o `build` é remapeado. */
export function tauriEnvFor(args: string[], env: Env, repoRoot: string): Record<string, string> {
  if (args[0] !== "build") return {};
  return remappedRustflagsEnv(env, remapPrefixes(env, repoRoot));
}
