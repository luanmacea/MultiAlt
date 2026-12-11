import { lazy, Suspense } from "react";
import { IS_PRO_BUILD } from "../../pro/edition";
import { AccountsOverTimeLocked } from "./AccountsOverTimeLocked";

/** O gráfico de verdade é só da PRO: o código nem vai para a build grátis (lazy atrás do IS_PRO_BUILD). */
const Chart = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.AccountsOverTimeChart })))
  : null;

/**
 * Contas em jogo ao longo do tempo, no topo da aba History (`session_history`, PRO). Na grátis
 * aparece travado, com o selo PRO e o desenho borrado: função PRO nunca some da tela.
 */
export function AccountsOverTime() {
  if (!Chart) return <AccountsOverTimeLocked />;
  return (
    <Suspense fallback={null}>
      <Chart />
    </Suspense>
  );
}
