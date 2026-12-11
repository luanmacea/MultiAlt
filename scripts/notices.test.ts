import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { cargoLockPackages, generate, INVENTORY_FILE, inventoryJson, NOTICES_FILE, npmPackages, PRO_NOTICES_FILE, ROOT, type Inventory } from "./notices";

/**
 * Avisos de licença de terceiros (jurídico, 02/12/2026). MIT, Apache, BSD, ISC, MPL etc. pedem o aviso em toda cópia
 * distribuída, e o THIRD-PARTY-NOTICES.md vai dentro do exe (Settings › App › Open-source licenses). Estes testes
 * falham quando entra dependência nova (Cargo.lock ou package.json) sem o arquivo ser gerado de novo: `bun run notices`.
 */
const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const inventory = JSON.parse(read(INVENTORY_FILE)) as Inventory;
const notices = read(NOTICES_FILE);
const RUN = "run `bun run notices`";

const cargoOffline = spawnSync("cargo", ["metadata", "--format-version", "1", "--locked", "--offline", "--filter-platform", "x86_64-pc-windows-msvc"], {
  cwd: `${ROOT}/src-tauri`,
  stdio: "ignore",
  windowsHide: true,
}).status === 0;

describe("third-party notices", () => {
  it("every crate in Cargo.lock was looked at (included in the app or left out on purpose)", () => {
    const known = new Set([...inventory.rust.included, ...inventory.rust.excluded]);
    const missing = cargoLockPackages().filter((p) => !known.has(p));
    expect(missing, `crates without a notice, ${RUN}`).toEqual([]);
  });

  it("every npm package in the bundle has a notice", () => {
    const ids = npmPackages().map((p) => `${p.name}@${p.version}`);
    expect(ids.filter((p) => !inventory.npm.included.includes(p)), `npm packages without a notice, ${RUN}`).toEqual([]);
  });

  // Portão de 02/12/2026: no CI do Linux faltava `@esbuild/linux-x64`. Os binários de plataforma das ferramentas de
  // build (esbuild, rollup, lightningcss...) mudam de SO para SO e não vão no bundle: a lista tem de ser a mesma em
  // qualquer sistema.
  it("leaves out platform binaries of build tools, so the list is the same on every OS", () => {
    const platform = npmPackages().filter((p) => {
      const pj = JSON.parse(readFileSync(`${p.dir}/package.json`, "utf8"));
      return pj.os || pj.cpu;
    });
    expect(platform.map((p) => `${p.name}@${p.version}`)).toEqual([]);
    expect(inventory.npm.included.filter((p) => /^@(esbuild|rollup)\/|-(win32|linux|darwin)-/.test(p))).toEqual([]);
  });

  it("the notices file lists every included package and the hand-written sections", () => {
    for (const p of [...inventory.rust.included, ...inventory.npm.included]) {
      const at = p.lastIndexOf("@");
      expect(notices, `${p} is missing from THIRD-PARTY-NOTICES.md, ${RUN}`).toContain("- `" + p.slice(0, at) + "` " + p.slice(at + 1) + " — ");
    }
    for (const section of [
      "# Third-party notices",
      "## Microsoft Edge WebView2 loader (SDK ",
      "## Microsoft Edge WebView2 Runtime bootstrapper (installer)",
      "## Rust standard library",
      "## Tauri installer template (WiX)",
      "## Mozilla Public License 2.0 components",
      "option-ext",
      "## Rust crates",
      "## JavaScript packages",
      "## License texts",
    ]) {
      expect(notices).toContain(section);
    }
  });

  // O gerador inteiro: lê as licenças de dentro de cada pacote. Precisa do cache do cargo (offline). Fora do CI, sem
  // o cache, é pulado; no CI (`CI=true`) falha, para nunca passar calado (o workflow roda `cargo fetch --locked` antes).
  it.skipIf(!cargoOffline && process.env.CI !== "true")(
    "the committed files are exactly what the generator produces",
    () => {
      expect(cargoOffline, "the cargo registry cache is missing: run `cargo fetch --locked` in src-tauri before the tests").toBe(true);
      const { markdown, inventory: fresh, pro } = generate();
      expect(inventoryJson(fresh) === read(INVENTORY_FILE), `inventory.json is stale, ${RUN}`).toBe(true);
      expect(markdown === notices, `THIRD-PARTY-NOTICES.md is stale, ${RUN}`).toBe(true);
      // A PRO: o anexo com o que só ela compila (src-tauri/notices/pro.md), que só o exe PRO leva.
      if (pro) {
        expect(existsSync(PRO_NOTICES_FILE), `src-tauri/notices/pro.md is missing, ${RUN}`).toBe(true);
        expect(pro.markdown === read(PRO_NOTICES_FILE), `src-tauri/notices/pro.md is stale, ${RUN}`).toBe(true);
        for (const p of pro.included) expect(fresh.rust.included, `${p} is PRO-only and must stay out of the public file`).not.toContain(p);
      }
    },
    180_000,
  );
});
