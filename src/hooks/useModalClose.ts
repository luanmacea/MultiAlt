import { useCallback, useEffect, useRef, useState } from "react";
import { useEscapeStack } from "./useEscapeStack";

type Phase = "hidden" | "shown" | "leaving";

/** O que `useModalClose` devolve. */
export interface ModalCloseState {
  visible: boolean;
  closing: boolean;
  handleClose: () => void;
}

/**
 * Estado de abrir/fechar de um diálogo com animação de saída.
 *
 * - `open` true → aparece na hora (e cancela uma saída que estava tocando);
 * - `open` false depois de aparecer → `closing` por `duration` ms, e some;
 * - `handleClose` chama o `onClose` mais recente, só enquanto estiver aberto;
 * - Escape (pela pilha global, só o diálogo de cima) chama `onEscape` ou fecha.
 */
export function useModalClose(open: boolean, onClose: () => void, duration = 100, onEscape?: () => void): ModalCloseState {
  const [phase, setPhase] = useState<Phase>(open ? "shown" : "hidden");
  const [seenOpen, setSeenOpen] = useState(open);

  // Ajuste durante o render: quem lê o resultado já vê o estado novo no mesmo
  // ciclo em que `open` mudou.
  if (seenOpen !== open) {
    setSeenOpen(open);
    setPhase(open ? "shown" : phase === "hidden" ? "hidden" : "leaving");
  }

  useEffect(() => {
    if (phase !== "leaving") return;
    const timer = window.setTimeout(() => setPhase("hidden"), duration);
    return () => window.clearTimeout(timer);
  }, [phase, duration]);

  const latest = useRef({ open, onClose, onEscape });
  latest.current = { open, onClose, onEscape };

  const handleClose = useCallback(() => {
    if (latest.current.open) latest.current.onClose();
  }, []);

  useEscapeStack(open, () => {
    const escape = latest.current.onEscape;
    if (escape) escape();
    else handleClose();
  });

  return { visible: phase !== "hidden", closing: phase === "leaving", handleClose };
}
