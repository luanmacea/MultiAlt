// Atalhos de tradução usados pelas telas. A chave é o texto em inglês; se
// nenhum catálogo a tiver, o próprio texto (já interpolado) é o resultado.
import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import type { TOptions } from "i18next";
import { useTranslation } from "react-i18next";

import i18n from "./index";

type Translate = (text: string, options?: TOptions) => string;

function translateWith(lookup: typeof i18n.t, text: string, options?: TOptions): string {
  const merged: TOptions = { defaultValue: text, ...(options ?? {}) };
  return String(lookup(text, merged));
}

/** Tradução fora de componente, pelo idioma ativo. */
export function tr(text: string, options?: TOptions): string {
  return translateWith(i18n.t.bind(i18n), text, options);
}

/** Igual a `tr`, mas o componente redesenha quando o idioma muda. */
export function useTr(): Translate {
  const { t } = useTranslation();
  return (text, options) => translateWith(t as unknown as typeof i18n.t, text, options);
}

/**
 * Traduz as strings de uma árvore React (rótulo com selo, por exemplo).
 * Elementos sem filhos voltam como estão.
 */
export function trNode(node: ReactNode, t: (text: string) => string): ReactNode {
  if (typeof node === "string") return t(node);
  if (node === null || node === undefined || typeof node === "boolean" || typeof node === "number") {
    return node;
  }
  if (Array.isArray(node)) return node.map((item) => trNode(item as ReactNode, t));
  if (isValidElement(node)) {
    const element = node as ReactElement<{ children?: ReactNode }>;
    const kids = element.props.children;
    if (kids === undefined || kids === null) return element;
    if (Array.isArray(kids)) {
      return cloneElement(element, undefined, ...Children.toArray(kids).map((kid) => trNode(kid, t)));
    }
    return cloneElement(element, undefined, trNode(kids, t));
  }
  return node;
}
