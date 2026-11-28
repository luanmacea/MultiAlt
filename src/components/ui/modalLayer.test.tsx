import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { Dialog } from "./Dialog";

/**
 * A camada de diálogo e a pílula de janela.
 *
 * Com um diálogo aberto a barra de título fica coberta e os controles da janela
 * viram uma pílula fixa no alto à direita (`ModalWindowControls`). Na largura
 * mínima da janela (750) o diálogo ocupa a largura toda e a pílula ficava por
 * cima do X dele: não dava para fechar o diálogo pelo X. A correção mora num
 * lugar só — `.modal-layer` reserva a faixa da pílula em cima e
 * `--modal-max-h` limita a altura do painel ao que sobra — e estes testes
 * travam que todo diálogo passe por ela.
 */
const SRC = path.resolve(__dirname, "../..");
const CSS = readFileSync(path.join(SRC, "index.css"), "utf8");

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "dev") found.push(...sourceFiles(full));
      continue;
    }
    if (name.endsWith(".tsx") && !name.includes(".test.")) found.push(full);
  }
  return found;
}

/** O corpo de uma regra CSS (a primeira com esse seletor exato). */
function rule(selector: string): string {
  const at = CSS.search(new RegExp(`(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{`));
  expect(at, `regra ${selector} não encontrada`).toBeGreaterThanOrEqual(0);
  const open = CSS.indexOf("{", at);
  return CSS.slice(open + 1, CSS.indexOf("}", open));
}

function px(body: string, prop: string): number {
  const m = new RegExp(`(^|[;\\s])${prop}:\\s*([0-9.]+)px`).exec(body);
  expect(m, `${prop} em px não encontrado`).not.toBeNull();
  return Number(m![2]);
}

function token(name: string): string {
  const m = new RegExp(`${name}:\\s*([^;]+);`).exec(CSS);
  expect(m, `token ${name} não encontrado`).not.toBeNull();
  return m![1].trim();
}

afterEach(cleanup);

describe("camada de diálogo e pílula de janela", () => {
  it("a faixa reservada em cima cobre a pílula inteira", () => {
    // A pílula se posiciona e mede pelos mesmos tokens que a faixa soma.
    const pill = rule(".win-pill");
    expect(pill).toMatch(/top:\s*var\(--win-pill-top\)/);
    expect(pill).toMatch(/height:\s*var\(--win-pill-height\)/);
    expect(pill).toMatch(/box-sizing:\s*border-box/);
    expect(token("--modal-safe-top")).toMatch(/var\(--win-pill-top\)\s*\+\s*var\(--win-pill-height\)\s*\+\s*\d+px/);

    // E a altura declarada comporta o conteúdo: botão + respiro + borda.
    const content = px(rule(".win-pill-btn"), "height") + 2 * px(pill, "padding") + 2;
    expect(Number.parseFloat(token("--win-pill-height"))).toBeGreaterThanOrEqual(content);

    // O fundo do diálogo começa abaixo da faixa; o painel cabe no que sobra.
    expect(rule(".modal-layer")).toMatch(/padding:\s*var\(--modal-safe-top\)/);
    expect(token("--modal-max-h")).toMatch(/100vh\s*-\s*var\(--modal-safe-top\)/);
    expect(rule(".dlg-panel")).toMatch(/max-height:\s*var\(--modal-max-h\)/);
  });

  it("o Dialog monta o fundo na camada compartilhada", () => {
    render(
      <Dialog title="Add account" onClose={() => {}}>
        corpo
      </Dialog>,
    );
    const backdrop = screen.getByRole("dialog").parentElement as HTMLElement;
    expect(backdrop.className.split(/\s+/)).toContain("modal-layer");
    // O X continua lá, e é ele que a pílula não pode tampar.
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  const files = sourceFiles(SRC);

  it("nenhum diálogo monta o próprio fundo fora da camada", () => {
    const handMade: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      if (/fixed inset-0[^"`]*bg-black\/\d+/.test(source)) handMade.push(path.relative(SRC, file));
    }
    expect(handMade).toEqual([]);
  });

  it("nenhum painel de diálogo mede a altura pela janela inteira", () => {
    // `100vh` num diálogo ignora a faixa da pílula: o topo do painel subia
    // para baixo dela. O teto é sempre `--modal-max-h`.
    const users = files.filter((file) => /modal-layer|<Dialog\b/.test(readFileSync(file, "utf8")));
    expect(users.length).toBeGreaterThanOrEqual(10);
    const offenders: string[] = [];
    for (const file of users) {
      const source = readFileSync(file, "utf8");
      for (const [cls] of source.matchAll(/\b(?:max-)?h-\[[^\]]*100vh[^\]]*\]/g)) {
        offenders.push(`${path.relative(SRC, file)}: ${cls}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
