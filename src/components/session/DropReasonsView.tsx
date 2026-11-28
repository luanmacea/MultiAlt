import { lazy, Suspense } from "react";
import { useTr } from "../../i18n/text";
import { IS_PRO_BUILD } from "../../pro/edition";
import { DropReportLocked } from "./DropReportLocked";

/** O relatório de verdade: só na PRO (o código nem vai para a build grátis). */
const DropReportPro = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.DropReportPro })))
  : null;

/**
 * Aba Drop report da página Session. O relatório é PRO (`drop_report`,
 * 14/11/2026): a build PRO carrega o relatório (DropReportPro, `React.lazy`);
 * a grátis mostra o mesmo desenho borrado, com dados de mentira e o caminho
 * do upgrade (DropReportLocked), sem pedir nada ao backend. As quedas
 * continuam sendo gravadas nas duas builds. Ver docs/features/history.md.
 */
export function DropReasonsView() {
  const t = useTr();
  if (DropReportPro === null) return <DropReportLocked />;
  return (
    <Suspense
      fallback={
        <div data-testid="drop-reasons" className="drop-report">
          <p className="drop-report-loading">{t("Loading...")}</p>
        </div>
      }
    >
      <DropReportPro />
    </Suspense>
  );
}
