/**
 * Os padrões prontos de FastFlags (Settings › Optimization › Graphics) com as
 * chaves de cada um, e o "+" que os junta ao JSON de um perfil. Grátis nas duas
 * builds desde 05/12/2026 (decisão do dono; foi PRO de 14/11 a 05/12/2026,
 * quando as chaves vinham só do servidor de licenças, assinadas com o passe).
 * As chaves agora moram aqui, iguais às do servidor
 * (server/license/src/featureData.json, que continua mandando as mesmas para os
 * apps PRO antigos e para o "Find my maximum").
 *
 * Só usam chaves da lista oficial do Roblox (DevForum, 29/09/2025;
 * `WINDOWS_FASTFLAG_ALLOWLIST`), com os valores em texto ("True", "0"), como o
 * Bloxstrap grava. Ver docs/features/performance.md ("FastFlags").
 */
import { FAST_FLAG_PRESET_CARDS, parseFastFlagsObject, type FastFlagPresetCard } from "./fastFlagPresets";

export interface FastFlagPreset extends FastFlagPresetCard {
  flags: Record<string, string>;
}

/** As chaves de cada padrão, por id do cartão. */
export const FAST_FLAG_PRESET_FLAGS: Readonly<Record<FastFlagPresetCard["id"], Readonly<Record<string, string>>>> = {
  nuke: {
    DFFlagTextureQualityOverrideEnabled: "True",
    DFIntTextureQualityOverride: "0",
    DFIntDebugFRMQualityLevelOverride: "1",
    FIntDebugForceMSAASamples: "0",
    DFFlagDebugPauseVoxelizer: "True",
    DFIntCSGLevelOfDetailSwitchingDistance: "0",
    DFIntCSGLevelOfDetailSwitchingDistanceL12: "0",
    DFIntCSGLevelOfDetailSwitchingDistanceL23: "0",
    DFIntCSGLevelOfDetailSwitchingDistanceL34: "0",
    FIntFRMMinGrassDistance: "0",
    FIntFRMMaxGrassDistance: "0",
    FIntGrassMovementReducedMotionFactor: "0",
    FFlagDebugSkyGray: "True",
  },
  fps: {
    FIntDebugForceMSAASamples: "0",
    DFFlagDebugPauseVoxelizer: "True",
    FIntFRMMinGrassDistance: "0",
    FIntFRMMaxGrassDistance: "0",
    FIntGrassMovementReducedMotionFactor: "0",
  },
  memory: {
    DFFlagTextureQualityOverrideEnabled: "True",
    DFIntTextureQualityOverride: "0",
    FIntDebugForceMSAASamples: "0",
  },
};

/** Os padrões prontos, na ordem dos cartões. */
export const FAST_FLAG_PRESETS: readonly FastFlagPreset[] = FAST_FLAG_PRESET_CARDS.map((card) => ({
  ...card,
  flags: { ...FAST_FLAG_PRESET_FLAGS[card.id] },
}));

/**
 * O "+": junta o padrão ao JSON que já existe (o valor do padrão vence; as
 * outras chaves ficam). JSON vazio ou quebrado vira só o padrão.
 */
export function addPresetToJson(json: string, preset: Pick<FastFlagPreset, "flags">): string {
  const current = parseFastFlagsObject(json.trim()) ?? {};
  return JSON.stringify({ ...current, ...preset.flags }, null, 2);
}

/** Todas as chaves do padrão já estão no JSON com o valor dele. */
export function presetIsApplied(json: string, preset: Pick<FastFlagPreset, "flags">): boolean {
  const current = parseFastFlagsObject(json.trim());
  if (!current) return false;
  return Object.entries(preset.flags).every(([key, value]) => String(current[key]) === value);
}

/** Vários padrões, um por cima do outro, na ordem dada. */
export function mergeFastFlags(currentJson: string, presets: readonly Pick<FastFlagPreset, "flags">[]): string {
  return presets.reduce((json, preset) => addPresetToJson(json, preset), currentJson);
}
