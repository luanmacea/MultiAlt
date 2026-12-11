/**
 * O "Find my maximum" e a "Extreme efficiency" do Easy setup
 * (docs/features/easy-setup.md). Grátis nas duas builds desde 07/12/2026
 * (decisão do dono; foi PRO de 14/11 a 07/12). Puro, como `utils/easySetup.ts`:
 * usa o mesmo cálculo (`buildSetupPlan`) com o perfil da eficiência extrema e
 * com a margem de segurança.
 *
 * - **Eficiência extrema:** 1 FPS, a menor janela que o tamanho de janela do
 *   app aceita (320 × 240; a grade usa células menores), gráficos no 1,
 *   teto de memória apertado, liberar memória das janelas fora de uso, CPU das
 *   alts em prioridade **baixa** (peso, nunca teto) e a conta principal, se
 *   houver, fora dos cortes. A medição de 14/11/2026 mostrou que ela poupa
 *   **CPU** (22× menos que o padrão do Roblox), não memória: a memória e a
 *   memória confirmada ficam as do nível 1.
 * - **Find my maximum:** o maior número de contas que cabe **com margem de
 *   segurança**: 10% de folga na RAM, no vídeo e no limite de confirmação (RAM
 *   + arquivo de paginação; era 20% até a medição em escala de 14/11/2026), a
 *   reserva para os outros programas, com a memória medida neste PC quando
 *   houver e o corte do teto de memória. Nunca passa do que o modo "número"
 *   diz que cabe.
 *
 * Os números acima moram em `utils/easySetupMaxData.ts` (até 07/12/2026 vinham
 * só do servidor de licenças, com o passe). Tudo aqui os recebe por
 * `createProPlanner(data)`; o padrão é `EASY_SETUP_MAX_DATA`.
 */
import {
  CLIENT_MEASUREMENT,
  EASY_SETUP_MAX_ACCOUNTS,
  EXTREME_TRIMMED_FACTOR,
  SETUP_TIERS,
  buildSetupPlan,
  standardProfile,
  type LimitingResource,
  type PlanProfile,
  type PlanSafety,
  type SetupInput,
  type SetupPlan,
  type SetupPreference,
  type SetupTier,
} from "../../utils/easySetup";
import { FAST_FLAG_CONTROLS, readControl, type FastFlagControl } from "../../utils/fastFlagPresets";
import { FAST_FLAG_PRESETS, type FastFlagPreset } from "../../utils/fastFlagPresetFlags";
import { EASY_SETUP_MAX_DATA, type EasySetupMaxData } from "../../utils/easySetupMaxData";

export interface MaxResult {
  /** Quantas contas este PC roda com folga (pode ser 0 num PC muito pequeno). */
  max: number;
  /** O plano para chegar lá (para `max` contas, ou 1 se nem uma cabe). */
  plan: SetupPlan;
  /** O que acaba primeiro. */
  limitedBy: LimitingResource;
  /**
   * Quantas abrem com a folga de sempre (o que o modo "número" diria), só
   * quando é bem mais — a tela mostra com o aviso do risco. `null` = não vale.
   */
  stretch: number | null;
  /** Chegou no máximo que o plano conta (200): o PC aguentaria mais. */
  capped: boolean;
}

/**
 * Uma janela na eficiência extrema. FPS, janela e gráficos vêm de
 * `EASY_SETUP_MAX_DATA` (hoje 1 FPS, 320 × 240 — o menor tamanho que o campo de janela aceita, a
 * grade põe "células menores" com piso de 200 × 200 em windowing.rs — e
 * gráficos no 1). Memória, memória confirmada e vídeo são os do nível 1 da
 * medição de 14/11/2026 (`CLIENT_MEASUREMENT`: a 1 FPS e em 320 × 240 o
 * cliente usou o mesmo que a 60 FPS em 520 × 420, o mundo do jogo continua
 * carregado), e a CPU é a medida a 1 FPS (0,33% de um PC de 28 threads). O
 * vídeo não conta com as FastFlags, que são opcionais.
 */
export function extremeTierFrom(data: EasySetupMaxData = EASY_SETUP_MAX_DATA): SetupTier {
  const extreme = data.extreme;
  return {
    ...SETUP_TIERS[0],
    id: "extreme",
    graphicsLevel: extreme.graphicsLevel,
    fps: extreme.fps,
    window: { ...extreme.window },
    cpuThreads: Math.round((CLIENT_MEASUREMENT.extreme.cpuPct / 100) * CLIENT_MEASUREMENT.pcThreads * 1000) / 1000,
    // Com o teto de memória (400 MB) aparando: 382 MB contra 1081 MB no Gerenciador (11 contas, 14/11/2026).
    trimmedRamFactor: EXTREME_TRIMMED_FACTOR,
  };
}

/** O JSON das FastFlags com os padrões por cima (as outras chaves da pessoa ficam). */
// O "+" de vários padrões mora no app (grátis desde 05/12/2026).
export { mergeFastFlags } from "../../utils/fastFlagPresetFlags";

/**
 * As FastFlags de desempenho que o plano recomenda, dos padrões que o app já
 * tem (Settings › Optimization). São um **extra pequeno** (medição de
 * 14/11/2026, 60 FPS e gráficos 1): "More FPS" + "Less video memory" tiraram
 * ~19% da CPU e ~2% do vídeo; "Nuke rendering", ~17% da CPU e ~10% do vídeo;
 * nenhum dos dois mexeu na memória. Por isso (`EASY_SETUP_MAX_DATA`) o
 * "Nuke rendering" vai em todo plano de gráficos no 1 (já sem cara de jogo, e
 * é o que poupa vídeo), e "More FPS" + "Less video memory" nos de gráficos
 * acima de 1, que mantêm o jogo com cara de jogo.
 */
export function fastFlagPresetsFor(plan: SetupPlan, data: EasySetupMaxData = EASY_SETUP_MAX_DATA): FastFlagPreset[] {
  const byGraphics = data.fastFlagPresetsByGraphics;
  const ids = plan.tier.graphicsLevel <= 1 ? byGraphics.lowest : byGraphics.other;
  return ids.map((id) => FAST_FLAG_PRESETS.find((p) => p.id === id)).filter((p): p is FastFlagPreset => p !== undefined);
}

/** O cálculo do "Find my maximum" e da eficiência extrema. */
export function createProPlanner(data: EasySetupMaxData = EASY_SETUP_MAX_DATA) {
  const extremeTier = extremeTierFrom(data);
  /** A margem do "Find my maximum" (hoje 10% de folga na RAM, no vídeo e na reserva do Windows). */
  const safeMargin: PlanSafety = { headroom: data.findMaxHeadroom };

  /** O perfil da eficiência extrema. */
  function extremeProfile(withMain: boolean): PlanProfile {
    return {
      tiers: [extremeTier],
      ceiling: 0,
      stepDownFrom: null,
      withMain,
      // Peso baixo: a alt só cede CPU quando falta CPU. Nunca teto rígido.
      altsCpu: "low",
      // Apertado: o menor tamanho da lista (1 GB), abaixo do que a janela usa.
      // A medição de 14/11/2026 mostrou que aparar corta ~30% da memória do
      // Gerenciador sem fechar nada (a memória confirmada não muda).
      memoryLimitFactor: 0,
      alwaysTrim: true,
      safety: null,
    };
  }

  /** O perfil de qualquer preferência (a extrema com ou sem principal). */
  function profileFor(preference: SetupPreference, withMain = false): PlanProfile {
    return preference === "extreme" ? extremeProfile(withMain) : standardProfile(preference);
  }

  /** O plano para N contas, com a eficiência extrema incluída. */
  function recommendProSetup(input: SetupInput): SetupPlan {
    return buildSetupPlan(input, profileFor(input.preference, input.withMain === true));
  }

  /** "Find my maximum": o maior número de contas que cabe com a margem de segurança. */
  function findMaxSetup(input: Omit<SetupInput, "accounts">): MaxResult {
    const profile = profileFor(input.preference, input.withMain === true);
    const safe: PlanProfile = { ...profile, safety: safeMargin };
    const probe = buildSetupPlan({ ...input, accounts: 1 }, safe);
    const capped = probe.comfortableCapacity > EASY_SETUP_MAX_ACCOUNTS;
    const max = Math.min(EASY_SETUP_MAX_ACCOUNTS, probe.comfortableCapacity);
    const plan = buildSetupPlan({ ...input, accounts: Math.max(1, max) }, safe);
    const usual = Math.min(EASY_SETUP_MAX_ACCOUNTS, buildSetupPlan({ ...input, accounts: 1 }, profile).comfortableCapacity);
    const stretch = usual >= max + 2 && usual >= max * 1.1 ? usual : null;
    return { max, plan, limitedBy: probe.limitedBy, stretch, capped };
  }

  return {
    extremeTier,
    safeMargin,
    extremeProfile,
    profileFor,
    recommendProSetup,
    findMaxSetup,
    fastFlagPresetsFor: (plan: SetupPlan) => fastFlagPresetsFor(plan, data),
  };
}

export type ProPlanner = ReturnType<typeof createProPlanner>;

export interface FastFlagChange {
  control: FastFlagControl;
  /** O rótulo da opção nova (chave de tradução, "Lowest", "Off"...). */
  optionLabel: string;
}

/** O que muda em cada controle simples (textura, anti-aliasing...), para explicar em palavras simples. */
export function fastFlagChanges(beforeJson: string, afterJson: string): FastFlagChange[] {
  const changes: FastFlagChange[] = [];
  for (const control of FAST_FLAG_CONTROLS) {
    const after = readControl(afterJson, control);
    if (after === "auto" || after === readControl(beforeJson, control)) continue;
    const option = control.options.find((o) => o.id === after);
    if (option) changes.push({ control, optionLabel: option.label });
  }
  return changes;
}
