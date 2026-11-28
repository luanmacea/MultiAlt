import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * `<html data-edition>` segue IS_PRO_BUILD: é o que liga o bloco
 * `:root[data-edition="free"]` do index.css (o mesmo desenho, sem degradê).
 */
afterEach(() => {
  vi.doUnmock("./edition");
  vi.resetModules();
  delete document.documentElement.dataset.edition;
});

async function markWith(isPro: boolean) {
  vi.resetModules();
  vi.doMock("./edition", () => ({ IS_PRO_BUILD: isPro }));
  return (await import("./editionAttribute")).markEdition;
}

describe("data-edition no <html>", () => {
  it("build grátis marca free", async () => {
    const markEdition = await markWith(false);
    expect(markEdition()).toBe("free");
    expect(document.documentElement.dataset.edition).toBe("free");
    expect(document.documentElement.matches(':root[data-edition="free"]')).toBe(true);
  });

  it("build PRO marca pro", async () => {
    const markEdition = await markWith(true);
    expect(markEdition()).toBe("pro");
    expect(document.documentElement.dataset.edition).toBe("pro");
    expect(document.documentElement.matches(':root[data-edition="free"]')).toBe(false);
  });

  it("main.tsx marca a edição antes do primeiro render, nas duas janelas", () => {
    const main = readFileSync(path.resolve(__dirname, "../main.tsx"), "utf8");
    const mark = main.indexOf("markEdition();");
    const render = main.indexOf("createRoot(");
    expect(mark).toBeGreaterThan(-1);
    expect(render).toBeGreaterThan(mark);
    // Fora de qualquer `if`: a janela Live (`?view=live`) também passa por aqui.
    const before = main.slice(0, mark);
    expect(before.lastIndexOf("if (")).toBeLessThan(before.lastIndexOf("const isLiveWindow"));
  });
});
