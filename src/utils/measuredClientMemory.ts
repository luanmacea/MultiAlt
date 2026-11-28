/**
 * A memória que as janelas do Roblox usam **neste PC**, para o Easy setup
 * trocar a estimativa de um cliente típico pela medida real
 * (docs/features/easy-setup.md). A leitura é a da Session (`clientMemory`, só
 * na build PRO, onde o teto de memória lê cada cliente).
 *
 * Fica guardada uma média móvel no `localStorage` (preferência desta máquina),
 * gravada no máximo uma vez por minuto. Janelas que o app acabou de mandar
 * liberar memória ficam de fora (a leitura cai e voltaria a subir), e as que
 * ainda estão abrindo também (menos de 300 MB).
 */
import type { ClientMemory } from "../types";

export const MEASURED_CLIENT_MEMORY_KEY = "ram_easy_setup_measured";
const MIN_READING_MB = 300;
/** Leituras antes de a média valer. */
const MIN_SAMPLES = 3;
const WEIGHT = 0.25;
const WRITE_EVERY_MS = 60_000;

interface Stored {
  avgMb: number;
  samples: number;
  at: number;
}

let lastWriteAt = 0;

/** A média das janelas abertas agora (só leituras confiáveis). */
export function averageClientMemory(memory: ReadonlyMap<number, ClientMemory>): { avgMb: number; count: number } | null {
  const readings: number[] = [];
  for (const entry of memory.values()) {
    if (entry.trimmedAtMs !== null) continue;
    if (typeof entry.memoryMb !== "number" || !Number.isFinite(entry.memoryMb) || entry.memoryMb < MIN_READING_MB) continue;
    readings.push(entry.memoryMb);
  }
  if (readings.length === 0) return null;
  return { avgMb: readings.reduce((a, b) => a + b, 0) / readings.length, count: readings.length };
}

function readStored(): Stored | null {
  try {
    const raw = localStorage.getItem(MEASURED_CLIENT_MEMORY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Stored>;
    if (typeof parsed.avgMb !== "number" || !Number.isFinite(parsed.avgMb) || typeof parsed.samples !== "number") return null;
    return { avgMb: parsed.avgMb, samples: parsed.samples, at: typeof parsed.at === "number" ? parsed.at : 0 };
  } catch {
    return null;
  }
}

/** Anota as leituras de agora na média guardada (no máximo uma vez por minuto). */
export function rememberClientMemory(memory: ReadonlyMap<number, ClientMemory>, now = Date.now()): void {
  if (now - lastWriteAt < WRITE_EVERY_MS) return;
  const current = averageClientMemory(memory);
  if (!current) return;
  lastWriteAt = now;
  const stored = readStored();
  const next: Stored = stored
    ? { avgMb: stored.avgMb * (1 - WEIGHT) + current.avgMb * WEIGHT, samples: stored.samples + current.count, at: now }
    : { avgMb: current.avgMb, samples: current.count, at: now };
  try {
    localStorage.setItem(MEASURED_CLIENT_MEMORY_KEY, JSON.stringify(next));
  } catch {
    // Armazenamento bloqueado: o Easy setup usa a estimativa típica.
  }
}

/** A média medida neste PC, em MB; `null` = ainda não mediu o bastante. */
export function readMeasuredClientMb(): number | null {
  const stored = readStored();
  if (!stored || stored.samples < MIN_SAMPLES) return null;
  return Math.round(stored.avgMb);
}

/** Só para os testes: esquece quando gravou pela última vez. */
export function resetMeasuredClientMemoryThrottle() {
  lastWriteAt = 0;
}
