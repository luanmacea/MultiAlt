import { RotateCw } from "lucide-react";
import { useTr } from "../../i18n/text";

/** Selo de destaque: a opção só vale depois de reiniciar o app. */
export function RestartBadge() {
  const t = useTr();
  return (
    <span className="ui-chip ui-chip-accent ms-2 inline-flex items-center gap-1">
      <RotateCw size={11} aria-hidden="true" />
      {t("restart required")}
    </span>
  );
}
