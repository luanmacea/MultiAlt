import { useCallback, useEffect, useRef, useState } from "react";
import { snapshotErrorCode, takeWindowSnapshot, type SnapshotErrorCode, type WindowSnapshot } from "../../../windowSnapshot";

export interface SnapshotState {
  /** `idle`: nada pedido (sem conta, ou a conta sem cliente aberto). */
  status: "idle" | "loading" | "ready" | "error";
  shot: WindowSnapshot | null;
  error: SnapshotErrorCode | null;
  takenAt: number | null;
}

const IDLE: SnapshotState = { status: "idle", shot: null, error: null, takenAt: null };

/**
 * A foto da janela da conta `userId`: tirada ao escolher a conta e quando a
 * pessoa pede (Refresh). Nunca sozinha de tempo em tempo: cada foto pede à
 * janela do jogo que se desenhe, e a pré-visualização é para conferir, não
 * para assistir. `userId = null` não pede nada.
 */
export function useWindowSnapshot(userId: number | null, maxWidth: number) {
  const [state, setState] = useState<SnapshotState>(IDLE);
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++seq.current;
    if (userId === null) {
      setState(IDLE);
      return;
    }
    // A foto anterior fica na tela enquanto a nova chega (sem piscar).
    setState((prev) => ({ ...prev, status: "loading", error: null }));
    try {
      const shot = await takeWindowSnapshot(userId, maxWidth);
      if (id !== seq.current) return;
      if (!shot || typeof shot.pngBase64 !== "string") throw new Error("captureFailed");
      setState({ status: "ready", shot, error: null, takenAt: Date.now() });
    } catch (e) {
      if (id !== seq.current) return;
      setState({ status: "error", shot: null, error: snapshotErrorCode(e), takenAt: null });
    }
  }, [userId, maxWidth]);

  useEffect(() => {
    void refresh();
    return () => {
      // Resposta que chega depois de trocar de conta (ou fechar) não vale.
      seq.current++;
    };
  }, [refresh]);

  return { ...state, refresh };
}

/** O relógio do "Updated Xs ago": anda de segundo em segundo enquanto `on`. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(tick);
  }, [on]);
  return now;
}
