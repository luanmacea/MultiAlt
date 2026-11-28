import type { ReactNode } from "react";
import type { ProFeatureCode } from "./catalog";
import { ProBadge } from "./ProBadge";

/**
 * O nome de uma função PRO com o selo ao lado, **na build que tem a função**.
 * Regra do dono (14/11/2026): o que é exclusivo do PRO mostra o selo nas duas
 * builds; a diferença é só que na PRO ele funciona. Na grátis o selo vem dos
 * `ProLocked*`; aqui é o mesmo desenho para a função liberada.
 *
 * `code` é o código do catálogo (`src/pro/catalog.ts`): o teste
 * `proSurfaces.test.ts` falha se um código do catálogo não tiver nenhum
 * `<ProLabel code="...">` (ou `ProBadge code`) numa tela.
 */
export function ProLabel({
  code,
  children,
  block = false,
  className = "",
}: {
  code: ProFeatureCode;
  children: ReactNode;
  /** Ocupa a linha toda (rótulo de uma linha de Settings); o padrão corre no texto. */
  block?: boolean;
  className?: string;
}) {
  return (
    <span data-pro-label={code} className={`${block ? "flex" : "inline-flex"} min-w-0 flex-wrap items-center gap-x-2 gap-y-1 ${className}`}>
      {children}
      <ProBadge feature={code} className="shrink-0" />
    </span>
  );
}
