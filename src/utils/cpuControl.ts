/**
 * Controle de CPU dos clientes que o app abriu (commands/cpu_control.rs, PRO).
 * Espelho do que o backend lê — nada aqui decide quando aplicar:
 *
 * - prioridade por peso: o padrão de todas as contas é `Optimization.CpuPriority`
 *   (`high` / `normal` / `low`; vazio = normal) e a conta pode ter a sua no
 *   campo `CpuPriority`, que vence o padrão;
 * - teto rígido em núcleos (`0.5`, `1`...): o padrão de todas é
 *   `Optimization.CpuCapCores` e a conta pode ter o dela no campo `CpuCapCores`
 *   (vence qualquer prioridade; a prioridade da conta, até Normal, tira a conta
 *   do teto padrão). Para alt parada (AFK): desacelera de
 *   verdade, e a conta que anda pode atrasar e teleportar para os outros.
 *
 * Vale na hora (a próxima passada do backend, 2 s), sem reabrir o cliente, e
 * nos próximos launches.
 */

export const CPU_PRIORITY_FIELD = "CpuPriority";
export const CPU_CAP_FIELD = "CpuCapCores";
/** `Optimization.CpuPriority`: o padrão de todas as contas. */
export const CPU_PRIORITY_SETTING = { section: "Optimization", key: "CpuPriority" } as const;
/** `Optimization.CpuCapCores`: o teto padrão de todas as contas, em núcleos (vazio/`0` = sem teto). */
export const CPU_CAP_SETTING = { section: "Optimization", key: "CpuCapCores" } as const;

export type CpuPriority = "high" | "normal" | "low";
export const CPU_PRIORITIES: readonly CpuPriority[] = ["high", "normal", "low"];

/** Os tetos da lista, em núcleos. */
export const CPU_CAP_PRESETS_CORES: readonly number[] = [0.25, 0.5, 1, 2];

const CAP_MIN = 0.25;
const CAP_MAX = 256;

/** `parse_cpu_priority`: `null` = vazio ou ilegível (segue o padrão). */
export function parseCpuPriority(raw: string | undefined | null): CpuPriority | null {
  const value = (raw ?? "").trim().toLowerCase();
  return (CPU_PRIORITIES as readonly string[]).includes(value) ? (value as CpuPriority) : null;
}

/** `parse_cpu_cap_cores`: núcleos, ou `null` = sem teto. */
export function parseCpuCapCores(raw: string | undefined | null): number | null {
  const value = (raw ?? "").trim();
  if (!value || value.toLowerCase() === "off") return null;
  if (!/^\d+(?:[.,]\d+)?$/.test(value)) return null;
  const cores = Number(value.replace(",", "."));
  if (!Number.isFinite(cores) || cores <= 0) return null;
  return Math.min(CAP_MAX, Math.max(CAP_MIN, cores));
}

export interface CpuControlChoice {
  /** A prioridade da conta: `null` segue o padrão. */
  ownPriority: CpuPriority | null;
  /** O padrão de todas as contas. */
  defaultPriority: CpuPriority;
  /** A prioridade que vale (sem teto). */
  priority: CpuPriority;
  /** O teto da conta, em núcleos (`null` = sem teto). Vence a prioridade. */
  capCores: number | null;
  /** O teto padrão de todas as contas (`null` = sem teto). */
  defaultCapCores: number | null;
  /**
   * O teto que vale de verdade: o da conta; senão o padrão, a não ser que a
   * conta tenha a prioridade dela (até Normal), que a tira do teto padrão.
   */
  effectiveCapCores: number | null;
}

export function cpuControlChoice(
  fields: Record<string, string> | undefined,
  defaultRaw: string | undefined,
  defaultCapRaw?: string | undefined
): CpuControlChoice {
  const ownPriority = parseCpuPriority(fields?.[CPU_PRIORITY_FIELD]);
  const defaultPriority = parseCpuPriority(defaultRaw) ?? "normal";
  const capCores = parseCpuCapCores(fields?.[CPU_CAP_FIELD]);
  const defaultCapCores = parseCpuCapCores(defaultCapRaw);
  return {
    ownPriority,
    defaultPriority,
    priority: ownPriority ?? defaultPriority,
    capCores,
    defaultCapCores,
    effectiveCapCores: capCores ?? (ownPriority === null ? defaultCapCores : null),
  };
}

/** O que a pessoa escolhe no menu de uma conta. */
export type CpuControlValue =
  | { kind: "default" }
  | { kind: "priority"; priority: CpuPriority }
  | { kind: "cap"; cores: number };

/**
 * Os campos com a escolha. Prioridade (ou padrão) tira o teto; teto mantém a
 * prioridade gravada (volta a valer quando o teto sai). Nenhum outro campo é
 * mexido.
 */
export function fieldsWithCpuControl(
  fields: Record<string, string> | undefined,
  value: CpuControlValue
): Record<string, string> {
  const next = { ...(fields ?? {}) };
  if (value.kind === "cap") {
    next[CPU_CAP_FIELD] = String(value.cores);
    return next;
  }
  delete next[CPU_CAP_FIELD];
  if (value.kind === "default") delete next[CPU_PRIORITY_FIELD];
  else next[CPU_PRIORITY_FIELD] = value.priority;
  return next;
}

/** "¼", "½", "1", "1.5" (vírgula em pt/es/de). */
export function formatCores(cores: number, language?: string): string {
  if (cores === 0.25) return "¼";
  if (cores === 0.5) return "½";
  if (cores === 0.75) return "¾";
  const text = Number.isInteger(cores) ? String(cores) : String(Math.round(cores * 100) / 100);
  return /^(pt|es|de)(-|_|$)/i.test(language ?? "") ? text.replace(".", ",") : text;
}

/**
 * Quantos núcleos são `percent`% da máquina inteira (o limite de CPU do Job de
 * Settings › Optimization › Experimental é desta forma: 25% de 28 threads = 7).
 */
export function coresOfMachinePercent(percent: number, logicalThreads: number): number {
  const threads = Math.max(1, Math.round(logicalThreads));
  return (percent / 100) * threads;
}

/**
 * Quanto da máquina inteira um teto em núcleos é: o `CpuRate` do Job é fração
 * de todas as threads lógicas ("½ núcleo" num PC de 28 threads ≈ 1,8%).
 */
export function capShareOfMachine(cores: number, logicalThreads: number): number {
  const threads = Math.max(1, Math.round(logicalThreads));
  return Math.min(100, (cores / threads) * 100);
}

/*
 * Modo de eficiência (EcoQoS), núcleos e "só no fundo" (pedido do dono de
 * 05/12/2026; commands/cpu_control.rs, `effective_cpu_options`). Mesmo nome no
 * campo da conta e na chave do padrão em `[Optimization]`. Vazio = segue o
 * padrão; padrão vazio = desligado.
 */
export const CPU_ECO_FIELD = "CpuEcoMode";
export const CPU_CORES_FIELD = "CpuCores";
export const CPU_BACKGROUND_ONLY_FIELD = "CpuBackgroundOnly";
export const CPU_ECO_SETTING = { section: "Optimization", key: CPU_ECO_FIELD } as const;
export const CPU_CORES_SETTING = { section: "Optimization", key: CPU_CORES_FIELD } as const;
export const CPU_BACKGROUND_ONLY_SETTING = { section: "Optimization", key: CPU_BACKGROUND_ONLY_FIELD } as const;

export type CoreChoice = "all" | "efficiency" | "performance";
export const CORE_CHOICES: readonly CoreChoice[] = ["all", "efficiency", "performance"];

/** `parse_cpu_toggle`: `null` = vazio ou ilegível (segue o padrão). */
export function parseCpuToggle(raw: string | undefined | null): boolean | null {
  const value = (raw ?? "").trim().toLowerCase();
  if (["on", "true", "1", "yes"].includes(value)) return true;
  if (["off", "false", "0", "no"].includes(value)) return false;
  return null;
}

/** `parse_core_choice`: `null` = vazio ou ilegível. */
export function parseCoreChoice(raw: string | undefined | null): CoreChoice | null {
  const value = (raw ?? "").trim().toLowerCase();
  return (CORE_CHOICES as readonly string[]).includes(value) ? (value as CoreChoice) : null;
}

export interface CpuOptionsChoice {
  /** O que vale (conta, senão padrão, senão desligado). */
  eco: boolean;
  cores: CoreChoice;
  backgroundOnly: boolean;
  /** A escolha da própria conta (`null` = segue o padrão). */
  ownEco: boolean | null;
  ownCores: CoreChoice | null;
  ownBackgroundOnly: boolean | null;
  /** O padrão de todas as contas. */
  defaultEco: boolean;
  defaultCores: CoreChoice;
  defaultBackgroundOnly: boolean;
}

/** `effective_cpu_options`: `optimization` é a seção `[Optimization]` das settings. */
export function cpuOptionsChoice(
  fields: Record<string, string> | undefined,
  optimization: Record<string, string> | undefined
): CpuOptionsChoice {
  const ownEco = parseCpuToggle(fields?.[CPU_ECO_FIELD]);
  const ownCores = parseCoreChoice(fields?.[CPU_CORES_FIELD]);
  const ownBackgroundOnly = parseCpuToggle(fields?.[CPU_BACKGROUND_ONLY_FIELD]);
  const defaultEco = parseCpuToggle(optimization?.[CPU_ECO_FIELD]) ?? false;
  const defaultCores = parseCoreChoice(optimization?.[CPU_CORES_FIELD]) ?? "all";
  const defaultBackgroundOnly = parseCpuToggle(optimization?.[CPU_BACKGROUND_ONLY_FIELD]) ?? false;
  return {
    eco: ownEco ?? defaultEco,
    cores: ownCores ?? defaultCores,
    backgroundOnly: ownBackgroundOnly ?? defaultBackgroundOnly,
    ownEco,
    ownCores,
    ownBackgroundOnly,
    defaultEco,
    defaultCores,
    defaultBackgroundOnly,
  };
}

/** Grava uma escolha (`null` = volta ao padrão: o campo sai). Nenhum outro campo é mexido. */
export function fieldsWithCpuOption(
  fields: Record<string, string> | undefined,
  field: typeof CPU_ECO_FIELD | typeof CPU_CORES_FIELD | typeof CPU_BACKGROUND_ONLY_FIELD,
  value: string | null
): Record<string, string> {
  const next = { ...(fields ?? {}) };
  if (value === null) delete next[field];
  else next[field] = value;
  return next;
}
