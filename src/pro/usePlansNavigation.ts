import { useEffect, useRef } from "react";
import { closeOverlaysForNavigation } from "../hooks/useEscapeStack";
import { takePlansNavigation, usePlansRequest } from "./upgradeDialogState";

/**
 * Leva à página Plans a cada `openUpgradeDialog(code)` (montado no App.tsx).
 * Antes, fecha o que estiver aberto por cima da tela como o Escape fecharia
 * (diálogo, popover, menu), senão a página abriria escondida atrás dele.
 * Desligado (`enabled: false`: tela de senha, criptografia), o pedido espera.
 */
export function usePlansNavigation(enabled: boolean, goToPlans: () => void) {
  const request = usePlansRequest();
  const goRef = useRef(goToPlans);
  goRef.current = goToPlans;

  useEffect(() => {
    if (!enabled) return;
    if (!takePlansNavigation()) return;
    closeOverlaysForNavigation();
    goRef.current();
  }, [enabled, request?.seq]);
}
