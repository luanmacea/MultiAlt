import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Na janela padrão (1100x700) a aba Editor do script aberto aparecia vazia: o
 * cabeçalho da página, o seletor de modo, o cartão do JavaScript workspace, o
 * cabeçalho do script, as abas e o rodapé comiam a altura, e a área da aba
 * (.scr-pane, que rola por dentro) ficava com quase 0 px — o editor existia,
 * mas fora da vista. A aba agora tem um piso e a coluna do script rola.
 *
 * O happy-dom não calcula layout, então o teste confere as regras do CSS que
 * garantem isso.
 */
const CSS = readFileSync(path.resolve(__dirname, "../../index.css"), "utf8");

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = CSS.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`no rule for ${selector}`);
  return match[1];
}

function px(body: string, property: string): number {
  const match = body.match(new RegExp(`(?:^|[;\\s])${property}:\\s*(\\d+)px`));
  return match ? Number(match[1]) : 0;
}

describe("the open script fits a short window", () => {
  it("lets the script column scroll", () => {
    expect(rule(".scr-detail")).toMatch(/overflow-y:\s*auto/);
  });

  it("gives the tab panel a floor that holds the code editor and the logs", () => {
    const pane = rule(".scr-pane");
    const floor = px(pane, "min-height");
    // Padding of the panel: 16px top, 20px bottom.
    const usable = floor - 36;
    expect(usable).toBeGreaterThanOrEqual(px(rule(".scr-js-shell"), "min-height"));
    expect(usable).toBeGreaterThanOrEqual(px(rule(".scr-code"), "min-height"));
    // Logs: the search bar (about 40px) above the log well.
    expect(usable).toBeGreaterThanOrEqual(px(rule(".scr-log-wrap"), "min-height") + 40);
    expect(pane).toMatch(/overflow-y:\s*auto/);
  });

  it("never lets the header, tabs or footer squeeze the panel back to zero", () => {
    expect(rule(".scr-foot")).toMatch(/flex:\s*none/);
    expect(rule(".scr-pane")).not.toMatch(/min-height:\s*0[;\s]/);
  });
});
