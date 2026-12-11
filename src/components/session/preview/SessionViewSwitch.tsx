// Troca de modo da Sessão (06/12/2026, frente A): Simplificada (as listas de
// sempre), Detalhada (as telas dos jogos) e Compacta (telas pequenas). Grava
// `Session.View`. Só no Windows (o preview é do DWM).
import { LayoutGrid, LayoutList, Rows3 } from "lucide-react";
import type { ReactNode } from "react";
import { useTr } from "../../../i18n/text";
import type { SessionView } from "./previewLayout";

const VIEWS: readonly SessionView[] = ["simplified", "detailed", "compact"];

export function SessionViewSwitch({ view, onChange }: { view: SessionView; onChange: (view: SessionView) => void }) {
  const t = useTr();
  const labels: Record<SessionView, string> = {
    simplified: t("Simplified"),
    detailed: t("Detailed"),
    compact: t("Compact"),
  };
  const icons: Record<SessionView, ReactNode> = {
    simplified: <LayoutList size={13} strokeWidth={1.75} />,
    detailed: <Rows3 size={13} strokeWidth={1.75} />,
    compact: <LayoutGrid size={13} strokeWidth={1.75} />,
  };
  return (
    <div
      role="group"
      aria-label={t("Session view")}
      data-testid="session-view-switch"
      data-view={view}
      className="ui-seg sp-switch"
    >
      {VIEWS.map((id) => (
        <button
          key={id}
          type="button"
          aria-pressed={view === id}
          data-testid={`session-view-${id}`}
          onClick={() => onChange(id)}
          className="ui-seg-item sp-switch-item"
        >
          <span aria-hidden="true" className="inline-flex">
            {icons[id]}
          </span>
          {labels[id]}
        </button>
      ))}
    </div>
  );
}
