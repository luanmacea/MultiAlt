// Confere que o `rustc` ativo é o do rust-toolchain.toml (a versão fixa do PC, do runner da PRO e do GitHub).
// Roda depois de `rustup toolchain install`; sai com erro se a versão for outra.
//   node .github/scripts/check-rustc.mjs
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

export function channelOf(toml) {
  const m = /^channel\s*=\s*"([^"]+)"/m.exec(toml);
  if (!m || !/^\d+\.\d+\.\d+$/.test(m[1])) throw new Error("rust-toolchain.toml needs a fixed channel in the form X.Y.Z");
  return m[1];
}

export function rustcMatches(output, channel) {
  return new RegExp(`^rustc ${channel.replace(/\./g, "\\.")}\\s`).test(output.trim());
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const channel = channelOf(readFileSync("rust-toolchain.toml", "utf8"));
  const r = spawnSync("rustc", ["--version"], { encoding: "utf8" });
  const out = `${r.stdout ?? ""}`.trim();
  console.log(out);
  if (!rustcMatches(out, channel)) {
    console.error(`rustc is not ${channel} (the version in rust-toolchain.toml)`);
    process.exit(1);
  }
}
