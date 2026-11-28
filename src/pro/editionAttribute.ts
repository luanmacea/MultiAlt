import { IS_PRO_BUILD } from "./edition";

/**
 * Marca a edição no `<html>` (`data-edition="pro"` ou `"free"`).
 *
 * É o interruptor visual entre as duas builds: o index.css tem um bloco
 * `:root[data-edition="free"]` que troca todo token de degradê pelo
 * equivalente chapado (PRODUCT.md, "One design for both builds"). Roda antes
 * do primeiro render, nas duas janelas (a principal e a `?view=live`), para
 * nenhum quadro sair com o desenho da outra edição.
 */
export function markEdition(root: HTMLElement = document.documentElement): "pro" | "free" {
  const edition = IS_PRO_BUILD ? "pro" : "free";
  root.dataset.edition = edition;
  return edition;
}
