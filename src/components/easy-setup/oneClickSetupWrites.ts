/**
 * O plano do Easy setup traduzido para as configurações que o app já tem
 * (docs/features/easy-setup.md): o "Apply optimizations" de um clique, grátis
 * nas duas builds desde 05/12/2026 (era PRO). Usado por `EasySetupOneClick.tsx`;
 * a eficiência extrema e as FastFlags de desempenho (grátis desde 07/12/2026)
 * entram pelas mesmas opções.
 *
 * Mapa (perfil Normal, o que main e alts usam com o perfil compartilhado):
 * - FPS: `General.UnlockFPS` + `MaxFPSValue` (vira o teto de FPS do cliente);
 * - gráficos: `General.OverrideClientGraphics` + `ClientGraphicsLevel`;
 * - janela, grade e Multi Roblox: os mesmos da grátis (`freeSetupWrites`);
 * - memória: `Optimization.MemoryLimit`; o `Optimization.FollowFocus` ("liberar
 *   memória das janelas fora de uso", `background_windows`, PRO) só com a
 *   licença PRO valendo (`backgroundWindows`);
 *   `CloseOverMemoryLimit` nunca é ligado (o Easy setup não fecha cliente);
 * - conta principal: as exceções dela (`ClientOverride*`), prioridade de CPU
 *   alta e sem limite de memória — tudo em `Account.Fields`, pelas chaves de
 *   sempre. Senha, cookie e o resto da conta não passam por aqui.
 *
 * - eficiência extrema: o padrão de CPU de todas as contas
 *   (`Optimization.CpuPriority = low`, peso — nunca o teto); a principal tem a
 *   dela (`high`), que vence;
 * - FastFlags de desempenho (se a pessoa marcar): os padrões prontos que vêm
 *   do app (`fastFlagPresetsFor`, utils/easySetupMaxData.ts; quem chama já
 *   os escolheu) por cima do JSON do perfil Normal
 *   (`Optimization.NormalFastFlagsJson` + `NormalEnableFastFlags`); a
 *   principal fica sem as FastFlags do app (`ClientOverrideFastFlagsMode=off`),
 *   a não ser que já tenha as dela.
 *
 * Nada de configuração do sistema (arquivo de paginação, plano de energia):
 * isso o Easy setup só recomenda.
 */
import { ACCOUNT_OVERRIDE_FIELDS } from "../../types";
import { CPU_PRIORITY_FIELD } from "../../utils/cpuControl";
import { MEMORY_LIMIT_FIELD } from "../../utils/memoryLimit";
import { freeSetupWrites, type SettingWrite, type SetupPlan } from "../../utils/easySetup";
import type { FieldWrite } from "../../utils/easySetupUndo";
import { CPU_PRIORITY_SETTING } from "../../utils/cpuControl";
import { optimizationKey } from "../settings/optimization/profileKeys";
import { mergeFastFlags, type FastFlagPreset } from "../../utils/fastFlagPresetFlags";

export interface OneClickSetupOptions {
  /**
   * As FastFlags de desempenho: o JSON de agora do perfil Normal e os padrões
   * que o plano usa (`fastFlagPresetsFor`); `null` = sem FastFlags.
   */
  fastFlags?: { currentJson: string; presets: readonly FastFlagPreset[] } | null;
  /** O modo de FastFlags que a principal já tem (`ClientOverrideFastFlagsMode`); vazio = segue o global. */
  mainFastFlagsMode?: string | null;
  /**
   * A licença PRO vale agora (`background_windows`): só então o plano liga o
   * `FollowFocus`. Sem ela a linha fica travada e nada é gravado (auditoria de 05/12/2026).
   */
  backgroundWindows?: boolean;
}

export function oneClickSetupWrites(
  plan: SetupPlan,
  mainUserId: number | null,
  options: OneClickSetupOptions = {}
): { settings: SettingWrite[]; fields: FieldWrite[] } {
  const settings: SettingWrite[] = [
    ...freeSetupWrites(plan),
    { section: "General", key: "UnlockFPS", value: "true" },
    { section: "General", key: "MaxFPSValue", value: String(plan.tier.fps) },
    { section: "General", key: "OverrideClientGraphics", value: "true" },
    { section: "General", key: "ClientGraphicsLevel", value: String(plan.tier.graphicsLevel) },
  ];
  if (plan.memoryLimitMb !== null) {
    settings.push({ section: "Optimization", key: "MemoryLimit", value: String(plan.memoryLimitMb) });
  }
  if (plan.freeBackgroundMemory && options.backgroundWindows === true) {
    settings.push({ section: "Optimization", key: "FollowFocus", value: "true" });
  }
  if (plan.cpu.alts !== "normal") {
    settings.push({ ...CPU_PRIORITY_SETTING, value: plan.cpu.alts });
  }
  const fastFlags = options.fastFlags && options.fastFlags.presets.length > 0 ? options.fastFlags : null;
  if (fastFlags) {
    settings.push(
      { section: "Optimization", key: optimizationKey("Normal", "EnableFastFlags"), value: "true" },
      {
        section: "Optimization",
        key: optimizationKey("Normal", "FastFlagsJson"),
        value: mergeFastFlags(fastFlags.currentJson, fastFlags.presets),
      }
    );
  }

  const fields: FieldWrite[] = [];
  if (plan.main && mainUserId !== null) {
    const field = (key: string, value: string) => fields.push({ userId: mainUserId, key, value });
    field(ACCOUNT_OVERRIDE_FIELDS.enabled, "true");
    field(ACCOUNT_OVERRIDE_FIELDS.maxFps, String(plan.main.fps));
    field(ACCOUNT_OVERRIDE_FIELDS.graphics, plan.main.graphics);
    field(ACCOUNT_OVERRIDE_FIELDS.windowWidth, String(plan.main.window.width));
    field(ACCOUNT_OVERRIDE_FIELDS.windowHeight, String(plan.main.window.height));
    if (plan.cpu.main) field(CPU_PRIORITY_FIELD, plan.cpu.main);
    // "0" = sem limite para esta conta, mesmo com o limite de todas.
    if (plan.memoryLimitMb !== null) field(MEMORY_LIMIT_FIELD, "0");
    if (fastFlags && !(options.mainFastFlagsMode ?? "").trim()) field(ACCOUNT_OVERRIDE_FIELDS.fastFlagsMode, "off");
  }
  return { settings, fields };
}
