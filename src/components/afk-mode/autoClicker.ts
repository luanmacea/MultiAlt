import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

/**
 * Regras puras do auto clicker (onda 10, docs/features/auto-clicker.md): o
 * espelho dos limites do backend (`commands/auto_clicker.rs`), o intervalo em
 * h/m/s/ms e a frase de cada motivo de parada.
 */

/** Piso do intervalo, como o backend. */
export const AUTO_CLICKER_MIN_INTERVAL_MS = 20;
/** Padrão do intervalo. */
export const AUTO_CLICKER_DEFAULT_INTERVAL_MS = 100;
/** Abaixo disto o Roblox pode perder cliques: a tela avisa. */
export const AUTO_CLICKER_WARN_BELOW_MS = 50;
export const AUTO_CLICKER_MAX_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const AUTO_CLICKER_MAX_POINTS = 20;
export const AUTO_CLICKER_DEFAULT_CLICKS_PER_ACCOUNT = 10;

export interface IntervalParts {
  hours: number;
  minutes: number;
  seconds: number;
  ms: number;
}

/** Campo vazio, negativo ou que não é número vale 0. */
function whole(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** As quatro partes em ms, já no piso e no teto do backend. */
export function intervalMs(parts: IntervalParts): number {
  const total =
    whole(parts.hours) * 3_600_000 + whole(parts.minutes) * 60_000 + whole(parts.seconds) * 1_000 + whole(parts.ms);
  return Math.min(AUTO_CLICKER_MAX_INTERVAL_MS, Math.max(AUTO_CLICKER_MIN_INTERVAL_MS, total));
}

export function splitInterval(totalMs: number): IntervalParts {
  const ms = Math.max(0, Math.floor(totalMs));
  return {
    hours: Math.floor(ms / 3_600_000),
    minutes: Math.floor((ms % 3_600_000) / 60_000),
    seconds: Math.floor((ms % 60_000) / 1_000),
    ms: ms % 1_000,
  };
}

export interface AutoClickerPoint {
  xPct: number;
  yPct: number;
}

export interface AutoClickerRequest {
  userIds: number[];
  points: AutoClickerPoint[];
  rightButton: boolean;
  doubleClick: boolean;
  intervalMs: number;
  rotate: boolean;
  clicksPerAccount: number;
}

export interface AutoClickerStatus {
  running: boolean;
  userIds: number[];
  currentUserId: number | null;
  clicks: number;
  startedAtMs: number | null;
  stopReason: string | null;
}

/** O que a configuração pede que é PRO: mais de uma posição e o revezamento. */
export function needsPro(points: number, rotate: boolean): boolean {
  return points > 1 || rotate;
}

/** A frase de cada motivo de parada (em inglês: chave do i18n). */
export function stopReasonText(reason: string | null | undefined): string | null {
  switch (reason) {
    case null:
    case undefined:
    case "stopped":
      return null;
    case "mouseMoved":
      return "Stopped: you moved the mouse.";
    case "focusLost":
      return "Stopped: another window came to the front.";
    case "focusDenied":
      return "Stopped: Windows didn't let the account's window come to the front.";
    case "noWindow":
      return "Stopped: the account's client is not open.";
    case "pointCovered":
      return "Stopped: another window covers the click point.";
    case "clickRefused":
      return "Stopped: Windows refused the click.";
    default:
      return "Stopped.";
  }
}

function isStatus(value: unknown): value is AutoClickerStatus {
  const v = value as AutoClickerStatus | null | undefined;
  return !!v && typeof v.running === "boolean" && Array.isArray(v.userIds);
}

/** O estado do auto clicker, lido ao montar e a cada `auto-clicker-status`. */
export function useAutoClickerStatus(): AutoClickerStatus | null {
  const [status, setStatus] = useState<AutoClickerStatus | null>(null);
  useEffect(() => {
    let alive = true;
    void invoke<AutoClickerStatus>("get_auto_clicker_status")
      .then((s) => {
        if (alive && isStatus(s)) setStatus(s);
      })
      .catch(() => {});
    const off = listen<AutoClickerStatus>("auto-clicker-status", (e) => {
      if (alive && isStatus(e.payload)) setStatus(e.payload);
    });
    return () => {
      alive = false;
      void off.then((f) => f()).catch(() => {});
    };
  }, []);
  return status;
}

export const startAutoClicker = (request: AutoClickerRequest) =>
  invoke<AutoClickerStatus>("start_auto_clicker", { request });
export const stopAutoClicker = () => invoke<boolean>("stop_auto_clicker");
