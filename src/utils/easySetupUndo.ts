/**
 * Aplicar e desfazer do Easy setup (docs/features/easy-setup.md). Puro: decide
 * o que gravar e guarda o "antes" de tudo; quem grava é a tela, pelos mesmos
 * caminhos de sempre (`updateSetting`, `updateAccount`).
 *
 * - Só grava o que muda: setting que já está no valor não entra no "antes".
 * - Campo de conta (`Account.Fields`) só a build PRO escreve (a conta
 *   principal: exceções, prioridade de CPU, limite de memória). Credencial
 *   nunca passa por aqui: só as chaves listadas em `FieldWrite`.
 * - Desfazer devolve cada valor **só se ele ainda é o que o Easy setup
 *   gravou**. O que a pessoa mudou depois fica como ela deixou (`kept`).
 *
 * O "antes" mora no `localStorage` (exceção já listada em
 * docs/architecture.md): é preferência desta máquina, como os favoritos.
 */
import type { Account } from "../types";
import type { SettingWrite } from "./easySetup";

export const EASY_SETUP_UNDO_KEY = "ram_easy_setup_undo";

/** Um campo de uma conta: `value` `null` apaga a chave. */
export interface FieldWrite {
  userId: number;
  key: string;
  value: string | null;
}

export interface UndoSetting {
  section: string;
  key: string;
  /** `null` = a chave não existia. */
  previous: string | null;
  applied: string;
}

export interface UndoField {
  userId: number;
  key: string;
  previous: string | null;
  applied: string | null;
}

export interface EasySetupUndo {
  /** Quando aplicou (ms). */
  appliedAt: number;
  settings: UndoSetting[];
  fields: UndoField[];
}

type Settings = Record<string, Record<string, string>> | null | undefined;

/** As contas com os campos novos (só as que mudam). */
export interface AccountFieldsUpdate {
  userId: number;
  fields: Record<string, string>;
}

export interface ApplyPlan {
  settings: SettingWrite[];
  accounts: AccountFieldsUpdate[];
  undo: EasySetupUndo;
  /** Quantas mudanças de verdade (settings + campos). */
  changes: number;
}

function fieldsByAccount(
  accounts: readonly Account[],
  writes: readonly { userId: number; key: string; value: string | null }[]
): AccountFieldsUpdate[] {
  const updates = new Map<number, Record<string, string>>();
  for (const write of writes) {
    const account = accounts.find((a) => a.UserID === write.userId);
    if (!account) continue;
    const fields = updates.get(write.userId) ?? { ...(account.Fields ?? {}) };
    if (write.value === null) delete fields[write.key];
    else fields[write.key] = write.value;
    updates.set(write.userId, fields);
  }
  return [...updates.entries()].map(([userId, fields]) => ({ userId, fields }));
}

/** O que aplicar, e o "antes" de cada coisa que muda. */
export function planApply(
  settings: Settings,
  accounts: readonly Account[],
  settingWrites: readonly SettingWrite[],
  fieldWrites: readonly FieldWrite[] = [],
  now = Date.now()
): ApplyPlan {
  const changedSettings: SettingWrite[] = [];
  const undoSettings: UndoSetting[] = [];
  const seen = new Set<string>();
  for (const write of settingWrites) {
    const id = `${write.section}\u0000${write.key}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const previous = settings?.[write.section]?.[write.key];
    if (previous === write.value) continue;
    changedSettings.push(write);
    undoSettings.push({ section: write.section, key: write.key, previous: previous ?? null, applied: write.value });
  }

  const changedFields: FieldWrite[] = [];
  const undoFields: UndoField[] = [];
  for (const write of fieldWrites) {
    const account = accounts.find((a) => a.UserID === write.userId);
    if (!account) continue;
    const previous = account.Fields?.[write.key] ?? null;
    if (previous === write.value) continue;
    if (undoFields.some((f) => f.userId === write.userId && f.key === write.key)) continue;
    changedFields.push(write);
    undoFields.push({ userId: write.userId, key: write.key, previous, applied: write.value });
  }

  return {
    settings: changedSettings,
    accounts: fieldsByAccount(accounts, changedFields),
    undo: { appliedAt: now, settings: undoSettings, fields: undoFields },
    changes: changedSettings.length + changedFields.length,
  };
}

export interface UndoPlan {
  settings: SettingWrite[];
  accounts: AccountFieldsUpdate[];
  /** Mudanças que a pessoa fez depois e que ficam como estão. */
  kept: number;
}

/** O que gravar para voltar ao "antes". */
export function planUndo(undo: EasySetupUndo, settings: Settings, accounts: readonly Account[]): UndoPlan {
  let kept = 0;
  const writes: SettingWrite[] = [];
  for (const entry of undo.settings) {
    const current = settings?.[entry.section]?.[entry.key];
    if (current !== entry.applied) {
      kept += 1;
      continue;
    }
    // Chave que não existia volta vazia: para as do Easy setup, vazio é o padrão.
    writes.push({ section: entry.section, key: entry.key, value: entry.previous ?? "" });
  }
  const fieldWrites: FieldWrite[] = [];
  for (const entry of undo.fields) {
    const account = accounts.find((a) => a.UserID === entry.userId);
    if (!account) continue;
    const current = account.Fields?.[entry.key] ?? null;
    if (current !== entry.applied) {
      kept += 1;
      continue;
    }
    fieldWrites.push({ userId: entry.userId, key: entry.key, value: entry.previous });
  }
  return { settings: writes, accounts: fieldsByAccount(accounts, fieldWrites), kept };
}

function isUndo(value: unknown): value is EasySetupUndo {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<EasySetupUndo>;
  return typeof v.appliedAt === "number" && Array.isArray(v.settings) && Array.isArray(v.fields);
}

export function loadEasySetupUndo(): EasySetupUndo | null {
  try {
    const raw = localStorage.getItem(EASY_SETUP_UNDO_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isUndo(parsed) && parsed.settings.length + parsed.fields.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function saveEasySetupUndo(undo: EasySetupUndo | null) {
  try {
    if (!undo || undo.settings.length + undo.fields.length === 0) localStorage.removeItem(EASY_SETUP_UNDO_KEY);
    else localStorage.setItem(EASY_SETUP_UNDO_KEY, JSON.stringify(undo));
  } catch {
    // Armazenamento bloqueado: o Desfazer vale até fechar a página.
  }
}

/**
 * Junta um "antes" novo ao que já havia: aplicar duas vezes e desfazer volta
 * ao estado de antes da **primeira** vez (o "antes" mais velho de cada chave
 * fica; o "aplicado" é o mais novo).
 */
export function mergeUndo(older: EasySetupUndo | null, newer: EasySetupUndo): EasySetupUndo {
  if (!older) return newer;
  const settings = [...older.settings];
  for (const entry of newer.settings) {
    const index = settings.findIndex((s) => s.section === entry.section && s.key === entry.key);
    if (index >= 0) settings[index] = { ...settings[index], applied: entry.applied };
    else settings.push(entry);
  }
  const fields = [...older.fields];
  for (const entry of newer.fields) {
    const index = fields.findIndex((f) => f.userId === entry.userId && f.key === entry.key);
    if (index >= 0) fields[index] = { ...fields[index], applied: entry.applied };
    else fields.push(entry);
  }
  return { appliedAt: newer.appliedAt, settings, fields };
}
