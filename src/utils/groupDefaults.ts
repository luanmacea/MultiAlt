/**
 * Padrões por grupo (05/12/2026, grátis nas duas edições): espelho do
 * `src-tauri/src/data/accounts/group_defaults.rs`. `General.GroupDefaults` é um
 * JSON `{"<grupo>": {"<campo da conta>": "<valor>"}}` com o nome do grupo como
 * chave (o desenho de `General.GroupColors`).
 *
 * Ordem: valor da conta > padrão do grupo > configuração global. Valor que o
 * leitor do backend não aceitaria não conta. As chaves de campo estão escritas
 * aqui de propósito (as constantes de `cpuControl.ts` e das exceções de launch
 * moram em arquivos só do PRO, que um arquivo público não pode importar).
 *
 * Nada aqui grava conta: a edição do grupo é uma escrita só no INI, e "usar o
 * valor do grupo" numa conta tira o campo dela por `updateAccount`, que mantém
 * cookie e senha do que está guardado (`keep_credentials_from`).
 */

export const GROUP_DEFAULTS_KEY = "GroupDefaults";

export const GD_FIELDS = {
  enabled: "ClientOverridesEnabled",
  maxFps: "ClientOverrideMaxFPS",
  graphics: "ClientOverrideGraphics",
  fastFlagsMode: "ClientOverrideFastFlagsMode",
  fastFlags: "ClientOverrideFastFlags",
  memoryLimit: "MemoryLimit",
  cpuPriority: "CpuPriority",
  cpuCap: "CpuCapCores",
  autoReconnect: "AutoReconnect",
} as const;

/** Os campos que um grupo pode ter (o resto do JSON é ignorado). */
export const GROUP_DEFAULT_FIELDS: readonly string[] = [
  GD_FIELDS.maxFps,
  GD_FIELDS.graphics,
  GD_FIELDS.fastFlagsMode,
  GD_FIELDS.fastFlags,
  GD_FIELDS.memoryLimit,
  GD_FIELDS.cpuPriority,
  GD_FIELDS.cpuCap,
  GD_FIELDS.autoReconnect,
];

export type GroupDefaultValues = Record<string, string>;
export type GroupDefaultsMap = Record<string, GroupDefaultValues>;

/** As configurações como a tela as agrupa (FastFlags e CPU são pares). */
export type GroupSetting = "fps" | "graphics" | "fastFlags" | "memory" | "cpu" | "reconnect";
export const GROUP_SETTINGS: readonly GroupSetting[] = ["fps", "graphics", "fastFlags", "memory", "cpu", "reconnect"];

export type SettingSource = "account" | "group" | "global";

const SETTING_FIELDS: Record<GroupSetting, readonly string[]> = {
  fps: [GD_FIELDS.maxFps],
  graphics: [GD_FIELDS.graphics],
  fastFlags: [GD_FIELDS.fastFlagsMode, GD_FIELDS.fastFlags],
  memory: [GD_FIELDS.memoryLimit],
  cpu: [GD_FIELDS.cpuPriority, GD_FIELDS.cpuCap],
  reconnect: [GD_FIELDS.autoReconnect],
};

const CLIENT_SETTINGS: ReadonlySet<GroupSetting> = new Set(["fps", "graphics", "fastFlags"]);

/** `group_defaults_key`: vazio e `Default` são o grupo implícito. */
export function groupDefaultsKey(group: string | undefined | null): string {
  const name = (group ?? "").trim();
  return !name || name === "Default" ? "Default" : name;
}

function field(fields: Record<string, string> | undefined, key: string): string | null {
  const value = (fields?.[key] ?? "").trim();
  return value ? value : null;
}

/** `gd_value_is_set`: o leitor do backend aceitaria este valor? */
function valueIsSet(key: string, fields: Record<string, string> | undefined): boolean {
  const raw = field(fields, key);
  if (raw === null) return false;
  switch (key) {
    case GD_FIELDS.maxFps:
      return /^\d+$/.test(raw) && Number(raw) > 0 && Number(raw) <= 4294967295;
    case GD_FIELDS.graphics: {
      const lower = raw.toLowerCase();
      return lower === "auto" || lower === "automatic" || (/^\d+$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 10);
    }
    case GD_FIELDS.memoryLimit:
      return raw.toLowerCase() === "off" || /^\d+$/.test(raw);
    case GD_FIELDS.autoReconnect:
      return raw === "true" || raw === "false";
    case GD_FIELDS.cpuPriority:
      return ["high", "normal", "low"].includes(raw.toLowerCase());
    case GD_FIELDS.cpuCap: {
      const cores = Number(raw.replace(",", "."));
      return /^[+]?(\d+([.,]\d*)?|[.,]\d+)$/.test(raw) && Number.isFinite(cores) && cores > 0;
    }
    default:
      return false;
  }
}

/** `gd_fast_flags_set`: `off`, ou `custom` com um objeto JSON não vazio. */
function fastFlagsSet(fields: Record<string, string> | undefined): boolean {
  const mode = field(fields, GD_FIELDS.fastFlagsMode)?.toLowerCase();
  if (mode === "off") return true;
  if (mode !== "custom") return false;
  const raw = field(fields, GD_FIELDS.fastFlags);
  if (!raw) return false;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && Object.keys(parsed).length > 0;
  } catch {
    return false;
  }
}

function ownClient(fields: Record<string, string> | undefined): boolean {
  const v = field(fields, GD_FIELDS.enabled)?.toLowerCase();
  return v === "true" || v === "1";
}

/** O valor deste ajuste conta como valor (na conta ou no grupo)? */
function settingSet(setting: GroupSetting, fields: Record<string, string> | undefined): boolean {
  switch (setting) {
    case "fastFlags":
      return fastFlagsSet(fields);
    case "cpu":
      return valueIsSet(GD_FIELDS.cpuPriority, fields) || valueIsSet(GD_FIELDS.cpuCap, fields);
    default:
      return valueIsSet(SETTING_FIELDS[setting][0], fields);
  }
}

/** A conta tem valor próprio neste ajuste (as exceções de launch só com o interruptor ligado)? */
export function accountHasOwn(setting: GroupSetting, fields: Record<string, string> | undefined): boolean {
  if (CLIENT_SETTINGS.has(setting) && !ownClient(fields)) return false;
  return settingSet(setting, fields);
}

/** O grupo tem padrão útil neste ajuste? */
export function groupHas(setting: GroupSetting, defaults: GroupDefaultValues | undefined): boolean {
  return settingSet(setting, defaults);
}

/** De onde vem cada ajuste da conta. */
export function settingSource(
  setting: GroupSetting,
  fields: Record<string, string> | undefined,
  defaults: GroupDefaultValues | undefined
): SettingSource {
  if (accountHasOwn(setting, fields)) return "account";
  if (groupHas(setting, defaults)) return "group";
  return "global";
}

/** `GroupDefaults::parse`: estragado ou vazio = `{}`; só campos conhecidos. */
export function parseGroupDefaults(raw: string | undefined | null): GroupDefaultsMap {
  const text = (raw ?? "").trim();
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  const out: GroupDefaultsMap = {};
  for (const [group, values] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof values !== "object" || values === null || Array.isArray(values)) continue;
    const kept: GroupDefaultValues = {};
    for (const key of GROUP_DEFAULT_FIELDS) {
      const value = (values as Record<string, unknown>)[key];
      if (typeof value === "string" && value.trim()) kept[key] = value.trim();
    }
    if (Object.keys(kept).length > 0) out[groupDefaultsKey(group)] = kept;
  }
  return out;
}

/** Os padrões de um grupo. */
export function defaultsForGroup(raw: string | undefined | null, group: string | undefined | null): GroupDefaultValues {
  return parseGroupDefaults(raw)[groupDefaultsKey(group)] ?? {};
}

/** O JSON novo com os padrões de `group` trocados (`{}` ou `null` tira o grupo). */
export function withGroupDefaults(
  raw: string | undefined | null,
  group: string,
  values: GroupDefaultValues | null
): string {
  const map = parseGroupDefaults(raw);
  const key = groupDefaultsKey(group);
  const kept: GroupDefaultValues = {};
  for (const name of GROUP_DEFAULT_FIELDS) {
    const value = (values?.[name] ?? "").trim();
    if (value) kept[name] = value;
  }
  if (Object.keys(kept).length > 0) map[key] = kept;
  else delete map[key];
  return JSON.stringify(map);
}

/** `resolve_group_fields`: os campos da conta por cima dos padrões do grupo. */
export function resolveGroupFields(
  fields: Record<string, string> | undefined,
  defaults: GroupDefaultValues | undefined
): Record<string, string> {
  const out: Record<string, string> = { ...(fields ?? {}) };
  if (!defaults || Object.keys(defaults).length === 0) return out;
  const own = ownClient(fields);
  if (!own) {
    for (const key of Object.keys(out)) {
      if (key !== GD_FIELDS.enabled && key.startsWith("ClientOverride")) delete out[key];
    }
  }
  let clientFromGroup = false;
  for (const setting of GROUP_SETTINGS) {
    if (accountHasOwn(setting, fields)) continue;
    for (const key of SETTING_FIELDS[setting]) delete out[key];
    if (!groupHas(setting, defaults)) continue;
    for (const key of SETTING_FIELDS[setting]) {
      const value = defaults[key];
      if (value === undefined) continue;
      // As FastFlags entram em par (modo + JSON); nos outros, só o campo legível.
      if (setting !== "fastFlags" && !valueIsSet(key, defaults)) continue;
      out[key] = value;
    }
    if (CLIENT_SETTINGS.has(setting)) clientFromGroup = true;
  }
  if (clientFromGroup) out[GD_FIELDS.enabled] = "true";
  return out;
}

/**
 * Os campos da conta sem o valor próprio deste ajuste: volta a valer o do
 * grupo (ou o global). Só os campos daquele ajuste saem; o resto, incluindo o
 * interruptor das exceções, fica.
 */
export function fieldsWithoutOwn(fields: Record<string, string> | undefined, setting: GroupSetting): Record<string, string> {
  const next = { ...(fields ?? {}) };
  for (const key of SETTING_FIELDS[setting]) delete next[key];
  return next;
}

/** `rename_group_in_defaults`: os padrões vão com o grupo; numa junção, os do destino ficam. */
export function renameGroupInDefaults(raw: string | undefined | null, from: string, to: string): string | null {
  const map = parseGroupDefaults(raw);
  const fromKey = groupDefaultsKey(from);
  const values = map[fromKey];
  if (!values) return null;
  delete map[fromKey];
  const toKey = groupDefaultsKey(to);
  if (!map[toKey]) map[toKey] = values;
  return JSON.stringify(map);
}

// ── O "padrão" que o Painel de Sessão mostra para cada conta ────────────────
// Os chips de memória, CPU e reconexão chamam de "padrão" o que vale quando a
// conta não tem escolha própria. Com padrões por grupo, esse padrão é o do
// grupo dela (se tiver) e só então o global — o mesmo que o backend resolve.

export interface GroupedDefault {
  raw: string | undefined;
  fromGroup: boolean;
}

/** O padrão de teto de memória da conta: o do grupo, senão `globalRaw`. */
export function memoryDefaultFor(raw: string | undefined | null, group: string | undefined | null, globalRaw: string | undefined): GroupedDefault {
  const defaults = defaultsForGroup(raw, group);
  return valueIsSet(GD_FIELDS.memoryLimit, defaults)
    ? { raw: defaults[GD_FIELDS.memoryLimit], fromGroup: true }
    : { raw: globalRaw, fromGroup: false };
}

/** O padrão de reconexão da conta: o do grupo, senão `globalDefault`. */
export function reconnectDefaultFor(
  raw: string | undefined | null,
  group: string | undefined | null,
  globalDefault: boolean
): { value: boolean; fromGroup: boolean } {
  const defaults = defaultsForGroup(raw, group);
  return valueIsSet(GD_FIELDS.autoReconnect, defaults)
    ? { value: defaults[GD_FIELDS.autoReconnect] === "true", fromGroup: true }
    : { value: globalDefault, fromGroup: false };
}

/**
 * O padrão de CPU da conta. Prioridade e teto andam em par: com o par do grupo,
 * o teto global não entra (sem teto no grupo = sem teto), e a prioridade do
 * grupo, se houver, vence a global.
 */
export function cpuDefaultsFor(
  raw: string | undefined | null,
  group: string | undefined | null,
  globalPriorityRaw: string | undefined,
  globalCapRaw: string | undefined
): { priorityRaw: string | undefined; capRaw: string | undefined; fromGroup: boolean } {
  const defaults = defaultsForGroup(raw, group);
  if (!groupHas("cpu", defaults)) return { priorityRaw: globalPriorityRaw, capRaw: globalCapRaw, fromGroup: false };
  return {
    priorityRaw: valueIsSet(GD_FIELDS.cpuPriority, defaults) ? defaults[GD_FIELDS.cpuPriority] : globalPriorityRaw,
    capRaw: valueIsSet(GD_FIELDS.cpuCap, defaults) ? defaults[GD_FIELDS.cpuCap] : undefined,
    fromGroup: true,
  };
}
