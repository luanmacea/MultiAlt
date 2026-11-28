import { AlertTriangle } from "lucide-react";
import { useTr } from "../../i18n/text";

/** Selo âmbar de aviso ao lado de um rótulo ("use at own risk"). */
export function WarningBadge({ children }: { children: string }) {
  const t = useTr();
  return (
    <span className="ui-chip ui-chip-warn ms-2 inline-flex items-center gap-1 align-middle">
      <AlertTriangle size={11} aria-hidden="true" />
      {t(children)}
    </span>
  );
}
