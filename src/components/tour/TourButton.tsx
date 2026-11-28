import { CircleHelp } from "lucide-react";
import { useTr } from "../../i18n/text";
import { startTour, useTourSeen } from "./tourState";
import type { TourId } from "./tours";

/**
 * Botão "Tutorial" do cabeçalho de cada tela. Discreto de propósito (botão
 * fantasma): o tutorial é opcional e nunca abre sozinho. O pontinho de
 * destaque só aparece enquanto a pessoa nunca abriu o tutorial daquela tela.
 */
export function TourButton({
  tour,
  className = "",
  labelClassName,
}: {
  tour: TourId;
  className?: string;
  /** Classes do texto "Tutorial" (a barra de contas o esconde quando falta largura). */
  labelClassName?: string;
}) {
  const t = useTr();
  const seen = useTourSeen(tour);
  const label = t("Tutorial");
  const hint = t("A short guide to this screen");

  return (
    <button
      type="button"
      onClick={() => startTour(tour)}
      title={hint}
      aria-label={seen ? label : `${label} (${t("new")})`}
      data-tour="tour-button"
      className={`ui-btn ui-btn-ghost shrink-0 ${className}`}
    >
      <CircleHelp size={16} strokeWidth={1.8} aria-hidden="true" />
      <span className={labelClassName}>{label}</span>
      {!seen ? (
        <span
          data-testid="tour-new-dot"
          aria-hidden="true"
          className="absolute top-1 end-1 size-2 rounded-full [background:var(--brand-gradient)] shadow-[0_0_0_2px_var(--surface-ground)]"
        />
      ) : null}
    </button>
  );
}
