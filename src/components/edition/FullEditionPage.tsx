import { FullEditionLocked, type FullEditionFeature } from "./FullEditionLocked";

/**
 * Página Nexus ou Web Server da edição padrão (App.tsx): só a explicação e a troca para a versão completa
 * (`FullEditionLocked`). Como o `ProPage`, só monta quando é a página aberta.
 */
export function FullEditionPage({ feature, active }: { feature: FullEditionFeature; active: boolean; onLeave: () => void }) {
  if (!active) return null;
  return (
    <section className="page-enter theme-modal-scope theme-panel flex flex-1 min-w-0 min-h-0 flex-col">
      <FullEditionLocked feature={feature} />
    </section>
  );
}
