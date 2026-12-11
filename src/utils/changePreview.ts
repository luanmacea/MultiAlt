/**
 * A prévia do que uma otimização vai mudar, antes de aplicar (dono, 05/12/2026):
 * cada mudança como valor antigo → valor novo, para a pessoa confirmar ou
 * cancelar. Puro: recebe o estado de agora e o que se gravaria, e devolve só o
 * que muda de verdade (valor igual não entra). Quem mostra é o
 * `ConfirmChangesDialog`; nada é gravado antes do "Apply".
 *
 * Usado pelo "Apply optimizations" do Easy setup (as duas builds) e pelo "+"
 * dos padrões prontos de FastFlags (Settings › Optimization). O JSON de
 * FastFlags de um perfil vira uma linha por chave, para a pessoa ver cada flag.
 */
import type { Account } from "../types";
import type { SettingWrite } from "./easySetup";
import { planApply, type FieldWrite } from "./easySetupUndo";
import { parseFastFlagsObject } from "./fastFlagPresets";

type Settings = Record<string, Record<string, string>> | null | undefined;

export interface PreviewChange {
  /** Único na lista (a chave do React). */
  id: string;
  /** `setting`: uma configuração do app; `account`: um campo de uma conta; `fastFlag`: uma chave do JSON de FastFlags. */
  scope: "setting" | "account" | "fastFlag";
  /** O nome da tela (em inglês, traduzido por quem mostra); sem nome conhecido, a chave. */
  label: string;
  /** A chave de verdade (`Section › Key`, o campo ou a FastFlag), para o tooltip. */
  key: string;
  /** Nome da conta, nas mudanças de uma conta só. */
  account?: string;
  /** `null` = sem valor (não estava gravado / será apagado); `""` = gravado vazio. */
  before: string | null;
  after: string | null;
}

/**
 * O nome que a tela usa para cada configuração que o Easy setup e os padrões
 * de FastFlags gravam (auditoria de 05/12/2026: a prévia mostrava a chave do
 * INI). Todos já estão nos catálogos de tradução.
 */
const SETTING_LABELS: Record<string, string> = {
  "General.OverrideClientWindowSize": "Choose the window size",
  "General.ClientWindowWidth": "Window width",
  "General.ClientWindowHeight": "Window height",
  "General.AutoArrangeGrid": "Arrange new windows in a grid",
  "General.GridAllowSmallWindows": "Allow smaller windows in the grid",
  "General.EnableMultiRbx": "Multi Roblox",
  "General.UnlockFPS": "Unlock FPS",
  "General.MaxFPSValue": "Max FPS",
  "General.OverrideClientGraphics": "Set the graphics level",
  "General.ClientGraphicsLevel": "Graphics Level",
  "Optimization.MemoryLimit": "Memory limit per client",
  "Optimization.FollowFocus": "Free memory from the windows you're not using",
  "Optimization.CpuPriority": "CPU priority for every client",
};
const FIELD_LABELS: Record<string, string> = {
  ClientOverridesEnabled: "Use exceptions for this account",
  ClientOverrideMaxFPS: "FPS",
  ClientOverrideGraphics: "Graphics",
  ClientOverrideWindowWidth: "Window width",
  ClientOverrideWindowHeight: "Window height",
  ClientOverrideFastFlagsMode: "FastFlags",
  CpuPriority: "CPU priority",
  MemoryLimit: "Memory limit",
};

export function settingLabel(section: string, key: string): string {
  if (section === "Optimization" && key.endsWith("EnableFastFlags")) return "Use allowed FastFlags";
  return SETTING_LABELS[`${section}.${key}`] ?? `${section} › ${key}`;
}

/** O JSON de FastFlags de um perfil (`Optimization.<Perfil>FastFlagsJson`). */
function isFastFlagsJsonKey(section: string, key: string): boolean {
  return section === "Optimization" && key.endsWith("FastFlagsJson");
}

function flagValue(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Uma linha por FastFlag que muda entre os dois JSON (JSON quebrado conta como vazio). */
export function previewFastFlagJson(beforeJson: string | null, afterJson: string | null, idPrefix = "fastFlag"): PreviewChange[] {
  const before = parseFastFlagsObject((beforeJson ?? "").trim()) ?? {};
  const after = parseFastFlagsObject((afterJson ?? "").trim()) ?? {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const out: PreviewChange[] = [];
  for (const key of keys) {
    const old = flagValue(before[key]);
    const next = flagValue(after[key]);
    if (old === next) continue;
    out.push({ id: `${idPrefix}:${key}`, scope: "fastFlag", label: key, key, before: old, after: next });
  }
  return out;
}

/**
 * O que gravar estas configurações e estes campos de conta mudaria. Sai do
 * próprio `planApply` (o que o "Apply" grava), então a prévia e o aplicar
 * nunca discordam — repetidos, vazio × sem valor, conta que não existe. O
 * JSON de FastFlags vira uma linha por chave.
 */
export function previewChanges(
  settings: Settings,
  accounts: readonly Account[],
  settingWrites: readonly SettingWrite[],
  fieldWrites: readonly FieldWrite[] = []
): PreviewChange[] {
  const plan = planApply(settings, accounts, settingWrites, fieldWrites, 0);
  const out: PreviewChange[] = [];
  for (const change of plan.undo.settings) {
    const key = `${change.section} › ${change.key}`;
    if (isFastFlagsJsonKey(change.section, change.key)) {
      const rows = previewFastFlagJson(change.previous, change.applied, `${change.section}.${change.key}`);
      // JSON reescrito sem mudar nenhuma flag (só espaços): ainda é uma escrita; mostra a chave.
      out.push(...(rows.length > 0 ? rows : [{ id: `setting:${key}`, scope: "setting" as const, label: settingLabel(change.section, change.key), key, before: change.previous, after: change.applied }]));
      continue;
    }
    out.push({ id: `setting:${key}`, scope: "setting", label: settingLabel(change.section, change.key), key, before: change.previous, after: change.applied });
  }
  for (const change of plan.undo.fields) {
    const account = accounts.find((a) => a.UserID === change.userId);
    out.push({
      id: `account:${change.userId}\u0000${change.key}`,
      scope: "account",
      label: FIELD_LABELS[change.key] ?? change.key,
      key: change.key,
      account: account ? account.Alias?.trim() || account.Username : undefined,
      before: change.previous,
      after: change.applied,
    });
  }
  return out;
}
