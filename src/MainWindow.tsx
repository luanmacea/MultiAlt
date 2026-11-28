import { lazy, Suspense } from "react";
import App from "./App";
import { PRO_COMPILED } from "./pro/compiledEdition";
type TitledScreen = any; const TitledScreen: any = undefined;

/**
 * A janela principal. Na build PRO, o app só monta depois do portão da licença
 * (src/pro/gate/LicenseGate.tsx): trancado (hoje só a atualização pedida; sem
 * passe valendo o app abre no modo grátis desde 25/11/2026), nada do app —
 * contas, páginas, degradê — chega a montar nem a pedir nada ao backend (que,
 * de todo jeito, recusa os comandos: src-tauri/src/license/gate.rs).
 *
 * Na build grátis a constante é `false` em tempo de compilação: o `import()`
 * some do pacote e a janela é o `App` de sempre. Segue o exe instalado
 * (`PRO_COMPILED`), não o `IS_PRO_BUILD`: no modo grátis da build PRO o portão
 * continua de pé (é ele que volta ao PRO quando a key é conferida).
 */
const LicenseGate = PRO_COMPILED
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.LicenseGate })))
  : null;

export function MainWindow() {
  if (!LicenseGate) return <App />;
  return (
    <Suspense
      fallback={
        <TitledScreen locked>
          <div className="vault-screen" data-testid="license-gate-loading" />
        </TitledScreen>
      }
    >
      <LicenseGate>
        <App />
      </LicenseGate>
    </Suspense>
  );
}
