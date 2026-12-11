// Trava de quem abre o exe do MultiAlt para testar (boot check da release,
// driver E2E, scripts de reprodução): só abre com uma pasta de dados isolada.
//
// Origem (04/12/2026): um teste abriu o exe sem RAM_DATA_DIR e ele usou a
// pasta de dados do perfil. De dentro do app do Claude (pacote MSIX) essa
// pasta é uma cópia virtualizada em
// `%LOCALAPPDATA%\Packages\Claude_*\LocalCache\Local\Roblox Account Manager`,
// e de fora é a pasta real do dono. Nenhuma das duas pode ser aberta por teste.
//
// Regras: a pasta é obrigatória, não pode ser vazia, e não pode ser (nem
// ficar dentro de) a pasta de dados do perfil, real ou virtualizada.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Nome da pasta de dados do app no perfil (formato de dado, não muda). */
export const APP_DIR_NAME = "Roblox Account Manager";

function norm(p) {
  return path.win32.resolve(String(p)).replace(/[\\/]+$/, "").toLowerCase();
}

function isInside(child, parent) {
  return child === parent || child.startsWith(parent + "\\");
}

/**
 * As pastas que um teste nunca pode usar: a do perfil e qualquer cópia
 * virtualizada dela num pacote MSIX (`...\Packages\<pacote>\LocalCache\Local\...`).
 */
export function forbiddenDataDirs(env = process.env) {
  const out = [];
  if (env.LOCALAPPDATA) out.push(norm(path.win32.join(env.LOCALAPPDATA, APP_DIR_NAME)));
  return out;
}

/** A pasta é a do perfil, real ou dentro de um pacote MSIX? */
export function isProfileDataDir(dir, env = process.env) {
  const d = norm(dir);
  if (forbiddenDataDirs(env).some((f) => isInside(d, f))) return true;
  // Cópia virtualizada de qualquer pacote: ...\Packages\<x>\LocalCache\Local\Roblox Account Manager
  const virt = /\\packages\\[^\\]+\\localcache\\local\\roblox account manager(\\|$)/;
  return virt.test(d + "\\");
}

/**
 * Devolve a pasta (absoluta) ou lança erro. Chame antes de abrir o exe e passe
 * o resultado em `RAM_DATA_DIR`.
 */
export function assertIsolatedDataDir(dir, env = process.env) {
  if (typeof dir !== "string" || dir.trim() === "") {
    throw new Error("refusing to open MultiAlt: an isolated data folder (RAM_DATA_DIR) is required");
  }
  // Junção ou link simbólico apontando para a pasta do perfil também conta: confere o caminho real quando existe.
  let real = dir;
  try {
    real = fs.realpathSync.native(dir);
  } catch {
    // ainda não existe: vale o caminho escrito
  }
  if (isProfileDataDir(dir, env) || isProfileDataDir(real, env)) {
    throw new Error(`refusing to open MultiAlt on the profile data folder (${dir}): use an isolated test folder`);
  }
  return path.win32.resolve(dir);
}

// Modo jogo (04/12/2026): o dono joga no mesmo PC. Enquanto o arquivo-bandeira
// existe, nada que abre o exe do MultiAlt ou o Roblox pode rodar: um teste abriu
// o app na tela dele durante uma partida, contra a combinação. A trava é o
// arquivo, não uma lembrança de quem roda o teste (falha fechada).

/** Onde mora a bandeira: `MULTIALT_GAME_MODE_FLAG`, ou `~/mwt/GAME_MODE`. */
export function gameModeFlagPath(env = process.env, home = os.homedir()) {
  return env.MULTIALT_GAME_MODE_FLAG || path.join(home, "mwt", "GAME_MODE");
}

/** Lança erro se o modo jogo está ligado. `exists` troca a leitura do disco nos testes. */
export function assertNotGameMode(env = process.env, exists = fs.existsSync) {
  const flag = gameModeFlagPath(env);
  if (exists(flag)) {
    throw new Error(
      `refusing to open MultiAlt or Roblox: game mode is on (${flag} exists). The owner is playing; delete the flag when he is done.`,
    );
  }
}

/** As duas travas de quem abre o exe para testar. Devolve a pasta (absoluta). */
export function assertMayOpenApp(dir, env = process.env, exists = fs.existsSync) {
  assertNotGameMode(env, exists);
  return assertIsolatedDataDir(dir, env);
}
