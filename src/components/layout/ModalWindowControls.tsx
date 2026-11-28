import type { MouseEvent, ReactNode } from "react";
import { Copy, GripVertical, Minus, Square, X } from "lucide-react";
import { useTr } from "../../i18n/text";
import { useWindowFrameState } from "./TitleBar";

function PillButton({
  label,
  onClick,
  extraClass = "",
  children,
}: {
  label: string;
  onClick: () => void;
  extraClass?: string;
  children: ReactNode;
}) {
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick} className={`win-pill-btn ${extraClass}`}>
      {children}
    </button>
  );
}

/**
 * Controles da janela para quando a TitleBar está coberta (telas do cofre,
 * fundo de diálogo). Os dois elementos ficam sempre montados; quem mostra ou
 * esconde é o CSS, pelas marcas `data-visible` e `data-auto`.
 */
export function ModalWindowControls({
  visible,
  readTraySetting = true,
  showOverModals = false,
}: {
  visible: boolean;
  readTraySetting?: boolean;
  showOverModals?: boolean;
}) {
  const t = useTr();
  const active = visible || showOverModals;
  const { maximized, toTray, actions, dragWindow } = useWindowFrameState(active, readTraySetting);
  const flags = {
    "data-visible": visible ? "true" : "false",
    "data-auto": showOverModals ? "true" : undefined,
  };

  const startMove = (event: MouseEvent) => {
    event.preventDefault();
    dragWindow(event);
  };

  return (
    <>
      <div
        data-testid="window-drag-band"
        aria-hidden="true"
        data-tauri-drag-region=""
        data-window-drag=""
        className="win-drag-band"
        {...flags}
      />
      {/* Como a barra de título: ordem e lado do Windows também no árabe. */}
      <div dir="ltr" className="win-pill" {...flags}>
        <span
          role="button"
          tabIndex={-1}
          title={t("Move window")}
          aria-label={t("Move window")}
          onMouseDown={startMove}
          className="win-pill-btn win-pill-grip"
        >
          <GripVertical size={14} aria-hidden="true" />
        </span>
        <PillButton label={t("Minimize")} onClick={actions.minimize}>
          <Minus size={15} aria-hidden="true" />
        </PillButton>
        <PillButton label={maximized ? t("Restore") : t("Maximize")} onClick={actions.toggleMaximize}>
          {maximized ? (
            <Copy size={12} className="-scale-x-100" aria-hidden="true" />
          ) : (
            <Square size={11} aria-hidden="true" />
          )}
        </PillButton>
        <PillButton
          label={toTray ? t("Minimize to tray") : t("Close")}
          onClick={actions.close}
          extraClass="win-pill-close"
        >
          <X size={15} aria-hidden="true" />
        </PillButton>
      </div>
    </>
  );
}
