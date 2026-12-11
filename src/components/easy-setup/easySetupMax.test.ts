import { describe, expect, it } from "vitest";
import {
  CLIENT_MEASUREMENT,
  EASY_SETUP_MIN_CLIENT_MB,
  EASY_SETUP_RESERVE_MB,
  SETUP_TIERS,
  recommendSetup,
  type PcSpecs,
  type SetupPreference,
} from "../../utils/easySetup";
import { createProPlanner, fastFlagChanges, mergeFastFlags } from "./easySetupMax";
// Grátis desde 07/12/2026: os números moram no app (utils/easySetupMaxData.ts).
const {
  extremeTier: EXTREME_TIER,
  safeMargin: SAFE_MARGIN,
  fastFlagPresetsFor,
  findMaxSetup,
  recommendProSetup,
} = createProPlanner();
const EXTREME_FPS = EXTREME_TIER.fps;

const GB = 1024;

/**
 * Um PC de teste. A RAM livre padrão deixa os outros programas usando
 * exatamente a reserva mínima (3 GB): o plano desconta o que está em uso
 * agora, e as linhas que testam um PC ocupado passam `ramFreeMb`.
 */
function pc(overrides: Partial<PcSpecs> = {}): PcSpecs {
  const ramTotalMb = overrides.ramTotalMb === undefined ? 16 * GB : overrides.ramTotalMb;
  return {
    cpuName: "Test CPU",
    logicalThreads: 8,
    ramTotalMb,
    ramFreeMb: ramTotalMb === null ? null : ramTotalMb - EASY_SETUP_RESERVE_MB,
    commitLimitMb: 24 * GB,
    gpuName: "Test GPU",
    vramMb: 6 * GB,
    ...overrides,
  };
}

/** O PC do dono (i7-14700K, 64 GB, RTX 4070 SUPER 12 GB, arquivo de paginação de 4 GB). */
const OWNER_PC: Partial<PcSpecs> = { logicalThreads: 28, ramTotalMb: 65220, commitLimitMb: 69316, vramMb: 12282 };

const PCS: { name: string; pc: Partial<PcSpecs> }[] = [
  { name: "16 GB / 8 threads / 6 GB", pc: {} },
  { name: "8 GB / integrated", pc: { ramTotalMb: 8 * GB, logicalThreads: 4, vramMb: null, commitLimitMb: 12 * GB } },
  { name: "64 GB / 4 threads", pc: { ramTotalMb: 64 * GB, logicalThreads: 4, vramMb: 12 * GB, commitLimitMb: 96 * GB } },
  { name: "64 GB / 2 GB video", pc: { ramTotalMb: 64 * GB, logicalThreads: 28, vramMb: 2 * GB, commitLimitMb: 96 * GB } },
  { name: "owner PC", pc: OWNER_PC },
  { name: "owner PC, big page file", pc: { ...OWNER_PC, commitLimitMb: 65220 + 32 * GB } },
  { name: "4 GB / no page file", pc: { ramTotalMb: 4 * GB, logicalThreads: 4, vramMb: null, commitLimitMb: 4 * GB } },
];
const PREFERENCES: SetupPreference[] = ["most", "balanced", "main", "extreme"];

/**
 * A tabela do "Find my maximum": o número seguro e o que acaba primeiro.
 * Mudou uma estimativa? A tabela tem que continuar fazendo sentido para "quantas
 * contas este PC roda sem medo de travar".
 */
const TABLE: { name: string; pc: Partial<PcSpecs>; preference: SetupPreference; withMain?: boolean; max: number; limitedBy: string; stretch: number | null }[] = [
  // Medição de 14/11/2026: cada janela reserva ~1,9 GB (RAM + arquivo de
  // paginação; 1911 MB no nível 1) e é isso que acaba primeiro; FPS, gráficos
  // e FastFlags não o reduzem, por isso Balanced, Most e Extreme chegam ao
  // mesmo número. Com 10% de margem: (limite − 3 GB de reserva) ÷ (1911 × 1,1).
  // A margem é a mesma do modo "número" desde 14/11/2026: não sobra "stretch".
  // 16 GB, 24 GB de limite: (24576 − 3072) ÷ 2102 = 10.
  { name: "16 GB, Balanced", pc: {}, preference: "balanced", max: 10, limitedBy: "pageFile", stretch: null },
  { name: "16 GB, Most accounts", pc: {}, preference: "most", max: 10, limitedBy: "pageFile", stretch: null },
  { name: "16 GB, Extreme", pc: {}, preference: "extreme", max: 10, limitedBy: "pageFile", stretch: null },
  // Arquivo fixo de 4 GB: (69316 − 3072) ÷ 2102 = 31.
  { name: "owner PC, Balanced", pc: OWNER_PC, preference: "balanced", max: 31, limitedBy: "pageFile", stretch: null },
  { name: "owner PC, Extreme", pc: OWNER_PC, preference: "extreme", max: 31, limitedBy: "pageFile", stretch: null },
  { name: "owner PC, Extreme with a main account", pc: OWNER_PC, preference: "extreme", withMain: true, max: 31, limitedBy: "pageFile", stretch: null },
  // 32 GB de arquivo: (65220 + 32768 − 3072) ÷ 2102 = 45.
  { name: "owner PC big page file, Balanced", pc: { ...OWNER_PC, commitLimitMb: 65220 + 32 * GB }, preference: "balanced", max: 45, limitedBy: "pageFile", stretch: null },
  { name: "owner PC big page file, Extreme", pc: { ...OWNER_PC, commitLimitMb: 65220 + 32 * GB }, preference: "extreme", max: 45, limitedBy: "pageFile", stretch: null },
  // 3 threads livres ÷ (0,267 do nível 1 a 20 FPS × 1,1) = 10.
  { name: "64 GB / 4 threads, Balanced", pc: { ramTotalMb: 64 * GB, logicalThreads: 4, vramMb: 12 * GB, commitLimitMb: 96 * GB }, preference: "balanced", max: 10, limitedBy: "cpu", stretch: null },
  { name: "4 GB / no page file: not even one", pc: { ramTotalMb: 4 * GB, logicalThreads: 4, vramMb: null, commitLimitMb: 4 * GB }, preference: "balanced", max: 0, limitedBy: "memory", stretch: null },
];

describe("findMaxSetup: the table", () => {
  for (const row of TABLE) {
    it(row.name, () => {
      const result = findMaxSetup({ pc: pc(row.pc), preference: row.preference, withMain: row.withMain });
      expect({ max: result.max, limitedBy: result.limitedBy, stretch: result.stretch }).toEqual({
        max: row.max,
        limitedBy: row.limitedBy,
        stretch: row.stretch,
      });
    });
  }
});

describe("findMaxSetup: the number is safe", () => {
  for (const { name, pc: spec } of PCS) {
    for (const preference of PREFERENCES) {
      it(`${name}, ${preference}: fits with the safety margin, and never more than the usual count`, () => {
        const machine = pc(spec);
        const { max, plan } = findMaxSetup({ pc: machine, preference });
        if (max === 0) {
          expect(plan.fits).toBe(false);
          return;
        }
        expect(plan.accounts).toBe(max);
        expect(plan.fits).toBe(true);
        // A memória das alts, com 10% de folga, mais a parte separada para a
        // principal, cabe no que sobra depois do Windows.
        const altsMb = plan.altAccounts * plan.perClientMb;
        const mainMb = plan.plannedRamMb - altsMb;
        expect(altsMb * SAFE_MARGIN.headroom + mainMb).toBeLessThanOrEqual(plan.usableRamMb + 1);
        expect(plan.reserveMb).toBeGreaterThanOrEqual(EASY_SETUP_RESERVE_MB);
        // E no limite de confirmação (RAM + arquivo de paginação).
        const commit = Math.max(machine.commitLimitMb ?? 0, machine.ramTotalMb ?? 0) - plan.reserveMb;
        const altsCommit = plan.altAccounts * plan.perClient.commitMb;
        const mainCommit = plan.totals.commitMb - altsCommit;
        expect(altsCommit * SAFE_MARGIN.headroom + mainCommit).toBeLessThanOrEqual(commit + 1);
        // O vídeo não limita quantas abrem: passou da placa, a tela avisa.
        if (plan.vramBudgetMb !== null) {
          expect(plan.videoShort).toBe(plan.totals.vramMb > (machine.vramMb as number) - 512);
        }
        // Nunca mais do que o modo "número" diz que cabe.
        const usual =
          preference === "extreme"
            ? recommendProSetup({ pc: machine, accounts: max, preference })
            : recommendSetup({ pc: machine, accounts: max, preference });
        expect(usual.fits).toBe(true);
        expect(max).toBeLessThanOrEqual(usual.comfortableCapacity);
      });
    }
  }

  it("never goes down when the PC has more memory", () => {
    for (const preference of PREFERENCES) {
      let last = -1;
      for (let gb = 4; gb <= 128; gb += 2) {
        const { max } = findMaxSetup({ pc: pc({ ramTotalMb: gb * GB, commitLimitMb: gb * GB * 1.5, logicalThreads: 32, vramMb: 24 * GB }), preference });
        expect(max).toBeGreaterThanOrEqual(last);
        last = max;
      }
      expect(last).toBeGreaterThan(0);
    }
  });

  it("a small page file is what limits, and a bigger one raises the number", () => {
    const small = findMaxSetup({ pc: pc({ ...OWNER_PC }), preference: "extreme" });
    const big = findMaxSetup({ pc: pc({ ...OWNER_PC, commitLimitMb: 65220 + 32 * GB }), preference: "extreme" });
    expect(small.limitedBy).toBe("pageFile");
    expect(big.max).toBeGreaterThan(small.max);
  });

  it("uses the memory measured on this PC", () => {
    const typical = findMaxSetup({ pc: pc(), preference: "balanced" });
    const heavy = findMaxSetup({ pc: pc(), preference: "balanced", measuredClientMb: 1800 });
    expect(heavy.plan.estimate.source).toBe("measured");
    expect(heavy.max).toBeLessThan(typical.max);
  });

  it("Extreme fits more than Most accounts, Most more than Balanced", () => {
    for (const { pc: spec } of PCS) {
      const machine = pc(spec);
      const extreme = findMaxSetup({ pc: machine, preference: "extreme" }).max;
      const most = findMaxSetup({ pc: machine, preference: "most" }).max;
      const balanced = findMaxSetup({ pc: machine, preference: "balanced" }).max;
      expect(extreme).toBeGreaterThanOrEqual(most);
      expect(most).toBeGreaterThanOrEqual(balanced);
    }
  });

  it("caps at 200 accounts", () => {
    const huge = findMaxSetup({ pc: pc({ ramTotalMb: 512 * GB, commitLimitMb: 768 * GB, logicalThreads: 128, vramMb: 48 * GB }), preference: "extreme" });
    expect(huge.max).toBe(200);
    expect(huge.capped).toBe(true);
  });
});

describe("Extreme efficiency", () => {
  it("goes all the way: 1 FPS, the smallest window, lowest graphics, every memory saving, low CPU for alts", () => {
    const plan = recommendProSetup({ pc: pc(), accounts: 2, preference: "extreme" });
    expect(plan.tier).toBe(EXTREME_TIER);
    expect(plan.tier).toMatchObject({ fps: EXTREME_FPS, graphicsLevel: 1, window: { width: 320, height: 240 } });
    expect(EXTREME_FPS).toBe(1);
    expect(plan.gridSmallWindows).toBe(true);
    // Mesmo com poucas contas: o teto mais apertado da lista e liberar memória.
    expect(plan.memoryLimitMb).toBe(1024);
    expect(plan.freeBackgroundMemory).toBe(true);
    // Com o teto rodando (PRO), o medido em escala: 400 MB.
    expect(recommendProSetup({ pc: pc(), accounts: 2, preference: "extreme", memoryLimitRuns: true }).memoryLimitMb).toBe(400);
    // Peso baixo, nunca teto.
    expect(plan.cpu).toEqual({ main: null, alts: "low", tight: false });
    expect(plan.main).toBeNull();
  });

  it("keeps a picked main account out of the cuts", () => {
    const plan = recommendProSetup({ pc: pc(), accounts: 10, preference: "extreme", withMain: true });
    expect(plan.main).toEqual({ fps: 60, graphics: "auto", window: { width: 1280, height: 720 } });
    expect(plan.cpu.main).toBe("high");
    expect(plan.cpu.alts).toBe("low");
    expect(plan.altAccounts).toBe(9);
  });

  it("saves processor, not memory: the same memory as any level-1 plan, the least CPU of all", () => {
    const extreme = recommendProSetup({ pc: pc(), accounts: 8, preference: "extreme" });
    const most = recommendProSetup({ pc: pc(), accounts: 8, preference: "most" });
    expect(most.tier.graphicsLevel).toBe(1);
    expect(extreme.perClient.ramMb).toBe(most.perClient.ramMb);
    expect(extreme.perClient.commitMb).toBe(most.perClient.commitMb);
    for (const tier of SETUP_TIERS) expect(EXTREME_TIER.cpuThreads).toBeLessThan(tier.cpuThreads);
    // Medição de 14/11/2026: 0,33% de um PC de 28 threads.
    expect((EXTREME_TIER.cpuThreads / CLIENT_MEASUREMENT.pcThreads) * 100).toBeCloseTo(CLIENT_MEASUREMENT.extreme.cpuPct, 2);
    const tiny = recommendProSetup({ pc: pc(), accounts: 10, preference: "extreme", measuredClientMb: 300 });
    expect(tiny.perClientMb).toBe(EASY_SETUP_MIN_CLIENT_MB);
  });

  it("is honest when the count doesn't fit even at 1 FPS", () => {
    const plan = recommendProSetup({ pc: pc(), accounts: 60, preference: "extreme" });
    expect(plan.fits).toBe(false);
    expect(plan.tier.id).toBe("extreme");
  });
});

describe("performance FastFlags", () => {
  it("picks the existing presets: Nuke rendering for every graphics-level-1 plan, More FPS + Less video memory above it", () => {
    expect(fastFlagPresetsFor(recommendProSetup({ pc: pc(), accounts: 10, preference: "extreme" })).map((p) => p.id)).toEqual(["nuke"]);
    expect(fastFlagPresetsFor(recommendSetup({ pc: pc(), accounts: 13, preference: "most" })).map((p) => p.id)).toEqual(["nuke"]);
    // Gráficos no nível 1: o "Nuke rendering" é o que poupa vídeo (~10% contra ~2%, medição de 14/11/2026).
    const light = recommendSetup({ pc: pc(), accounts: 8, preference: "balanced" });
    expect(light.tier).toMatchObject({ id: "light", graphicsLevel: 1 });
    expect(fastFlagPresetsFor(light).map((p) => p.id)).toEqual(["nuke"]);
    expect(fastFlagPresetsFor(recommendSetup({ pc: pc(), accounts: 4, preference: "balanced" })).map((p) => p.id)).toEqual(["fps", "memory"]);
  });

  it("merges over the person's own flags, keeping the other keys", () => {
    const before = JSON.stringify({ FFlagHandleAltEnterFullscreenManually: "True", FIntDebugForceMSAASamples: "4" });
    const after = JSON.parse(mergeFastFlags(before, fastFlagPresetsFor(recommendSetup({ pc: pc(), accounts: 4, preference: "balanced" }))));
    expect(after.FFlagHandleAltEnterFullscreenManually).toBe("True");
    expect(after.FIntDebugForceMSAASamples).toBe("0");
    expect(after.DFIntTextureQualityOverride).toBe("0");
  });

  it("explains each change with the simple controls the app already has", () => {
    const after = mergeFastFlags("", fastFlagPresetsFor(recommendProSetup({ pc: pc(), accounts: 10, preference: "extreme" })));
    const changes = fastFlagChanges("", after).map((c) => [c.control.id, c.optionLabel]);
    expect(changes).toEqual([
      ["textures", "Lowest"],
      ["msaa", "Off"],
      ["quality", "1 (lowest)"],
      ["models", "Lowest"],
      ["grass", "Off"],
      ["lighting", "Paused"],
      ["sky", "Gray"],
    ]);
    // O que já estava igual não aparece.
    expect(fastFlagChanges(after, after)).toEqual([]);
  });
});

/**
 * O caso do dono (14/11/2026): 64 GB, arquivo de paginação gerenciado pelo
 * Windows (hoje 4 GB, mas ele cresce sozinho até ~116 GB no disco de 1 TB com
 * 215 GB livres), Extreme dizia "38 accounts" porque tratava o tamanho atual do
 * arquivo como o teto. Com o arquivo gerenciado, quem acaba é a memória física.
 */
describe("findMaxSetup: a page file Windows manages grows on its own", () => {
  const MANAGED: Partial<PcSpecs> = { ...OWNER_PC, pageFileManaged: true, pageFileCurrentMb: 4096, pageFileMaxMb: 119_107 };

  it("the owner's PC on Extreme: memory is the limit, not the page file's current size", () => {
    const result = findMaxSetup({ pc: pc(MANAGED), preference: "extreme" });
    expect(result.limitedBy).toBe("memory");
    expect(result.max).toBeGreaterThanOrEqual(45);
    expect(result.max).toBeLessThanOrEqual(60);
    // Sem o teto de memória: (65220 − 3072) ÷ (1094 × 1,1) = 51. O mesmo PC
    // com o tamanho atual do arquivo tratado como fixo dá 31.
    expect(result.max).toBeGreaterThan(findMaxSetup({ pc: pc(OWNER_PC), preference: "extreme" }).max);
  });

  it("with the memory limit running (PRO), each window shows less in Task Manager and more fit, up to what Windows can set aside", () => {
    const without = findMaxSetup({ pc: pc(MANAGED), preference: "extreme" });
    const withLimit = findMaxSetup({ pc: pc(MANAGED), preference: "extreme", memoryLimitRuns: true });
    expect(withLimit.max).toBeGreaterThan(without.max);
    // Medição em escala (11 contas, 14/11/2026): o teto de 400 MB deixa a
    // janela a 1 FPS com ~35% da memória (382 de 1081 MB): 1094 × 0,353 = 386.
    expect(withLimit.plan.memoryLimitMb).toBe(400);
    expect(withLimit.plan.memoryLimitTrims).toBe(true);
    expect(withLimit.plan.perClient.ramMb).toBeLessThan(without.plan.perClient.ramMb * 0.4);
    // O teto corta a memória do Gerenciador, não a reservada.
    expect(withLimit.plan.perClient.commitMb).toBe(without.plan.perClient.commitMb);
    // Com a memória aparada, quem acaba é a reserva do Windows:
    // (65220 + 119107 − 3072) ÷ (1911 × 1,1) = 86.
    expect(withLimit.limitedBy).toBe("pageFile");
    const usableCommit = 65220 + 119_107 - withLimit.plan.reserveMb;
    expect(withLimit.max).toBeLessThanOrEqual(Math.floor(usableCommit / withLimit.plan.perClient.commitMb / 1.1));
    expect(withLimit.max).toBeGreaterThanOrEqual(80);
    expect(withLimit.plan.totals.commitMb * 1.1).toBeLessThanOrEqual(usableCommit);
  });

  it("the memory limit is not counted on levels without a trim measurement (graphics above 1)", () => {
    const off = recommendProSetup({ pc: pc(MANAGED), accounts: 4, preference: "balanced" });
    const on = recommendProSetup({ pc: pc(MANAGED), accounts: 4, preference: "balanced", memoryLimitRuns: true });
    expect(on.tier.graphicsLevel).toBeGreaterThan(1);
    expect(on.memoryLimitTrims).toBe(false);
    expect(on.perClient.ramMb).toBe(off.perClient.ramMb);
    // O teto é o de sempre (1,4 × a janela), não os 400 MB medidos no nível 1.
    expect(on.memoryLimitMb).toBe(off.memoryLimitMb);
    expect(on.memoryLimitMb!).toBeGreaterThan(on.perClient.ramMb);
  });

  it("never tells people to let Windows manage a page file it already manages, and says how much it grows", () => {
    const { plan } = findMaxSetup({ pc: pc(MANAGED), preference: "extreme", memoryLimitRuns: true });
    // A reserva limita, mas o arquivo já pode passar da RAM: não é disco cheio.
    expect(plan.limitedBy).toBe("pageFile");
    expect(plan.windowsTips.find((tip) => tip.id === "pageFile")).toBeUndefined();
    const grows = plan.windowsTips.find((tip) => tip.id === "pageFileGrows");
    expect(grows).toBeDefined();
    if (grows?.id !== "pageFileGrows") throw new Error("no growth tip");
    // As janelas reservam ~1,9 GB cada; o que passa da RAM vai para o arquivo.
    expect(grows.toMb).toBe(plan.totals.commitMb + plan.reserveMb - 65220);
    expect(grows.fromMb).toBe(4096);
  });

  it("a page file Windows manages on a nearly full drive is what limits, and the tip says to free up space", () => {
    const full = findMaxSetup({ pc: pc({ ...MANAGED, pageFileMaxMb: 6144 }), preference: "extreme" });
    expect(full.limitedBy).toBe("pageFile");
    const tip = full.plan.windowsTips.find((t) => t.id === "pageFile");
    expect(tip).toMatchObject({ id: "pageFile", reason: "diskFull" });
  });

  it("a fixed page file the person set is the ceiling, and the tip says to let Windows manage it", () => {
    const custom = findMaxSetup({ pc: pc({ ...OWNER_PC, pageFileManaged: false, pageFileCurrentMb: 4096, pageFileMaxMb: 4096 }), preference: "extreme" });
    expect(custom.limitedBy).toBe("pageFile");
    expect(custom.max).toBe(findMaxSetup({ pc: pc(OWNER_PC), preference: "extreme" }).max);
    expect(custom.plan.windowsTips.find((t) => t.id === "pageFile")).toMatchObject({ id: "pageFile", reason: "custom" });
  });

  it("a window measured on this PC never makes Windows set aside less than the measurement (trimmed windows read low)", () => {
    // 853 MB: a média do PC do dono, com janelas aparadas pelo teto.
    const measured = recommendProSetup({ pc: pc(MANAGED), accounts: 10, preference: "extreme", measuredClientMb: 853 });
    expect(measured.perClient.ramMb).toBeLessThan(900);
    expect(measured.perClient.commitMb).toBeGreaterThanOrEqual(CLIENT_MEASUREMENT.extreme.commitMb);
  });
});

/**
 * O PC do dono como ele estava na medição em escala de 14/11/2026: 64 GB com
 * ~17 GB em uso por outros programas, arquivo de paginação gerenciado (4 GB
 * hoje, até ~116 GB), média medida de 959 MB por janela na Session.
 */
describe("findMaxSetup: the owner's PC, 14/11/2026", () => {
  const REAL: Partial<PcSpecs> = {
    logicalThreads: 28,
    ramTotalMb: 65220,
    ramFreeMb: 47765,
    commitLimitMb: 69316,
    vramMb: 12 * GB,
    pageFileManaged: true,
    pageFileCurrentMb: 4096,
    pageFileMaxMb: 119_106,
  };
  const input = { pc: pc(REAL), measuredClientMb: 959 };
  // O que os outros programas usam agora: 65220 − 47765 = 17455 MB.
  const otherNow = 65220 - 47765;
  const maxByCommit = (commitMb: number) => Math.floor((65220 + 119_106 - otherNow) / commitMb / 1.1);

  it("PRO Extreme and Most: what Windows can set aside is the limit, at 70–85", () => {
    for (const preference of ["extreme", "most"] as const) {
      const result = findMaxSetup({ ...input, preference, memoryLimitRuns: true });
      expect(result.plan.reserveMb).toBe(otherNow);
      expect(result.limitedBy).toBe("pageFile");
      expect(result.max).toBeGreaterThanOrEqual(70);
      expect(result.max).toBeLessThanOrEqual(85);
      expect(result.max).toBeLessThanOrEqual(maxByCommit(result.plan.perClient.commitMb));
      // A janela aparada mostra bem menos que a medida sem teto.
      expect(result.plan.perClient.ramMb).toBeLessThan(600);
      expect(result.plan.memoryLimitMb).toBe(400);
    }
    // A 1 FPS o teto apara mais que a 20 FPS (382 contra 522 MB medidos).
    const extreme = findMaxSetup({ ...input, preference: "extreme", memoryLimitRuns: true });
    const most = findMaxSetup({ ...input, preference: "most", memoryLimitRuns: true });
    expect(extreme.plan.perClient.ramMb).toBeLessThan(most.plan.perClient.ramMb);
    expect(extreme.plan.perClient.cpuThreads).toBeLessThan(most.plan.perClient.cpuThreads / 2);
  });

  it("free Most accounts (no memory limit): memory is the limit, ~40–50", () => {
    const result = findMaxSetup({ ...input, preference: "most" });
    expect(result.limitedBy).toBe("memory");
    expect(result.max).toBeGreaterThanOrEqual(40);
    expect(result.max).toBeLessThanOrEqual(50);
    expect(result.plan.memoryLimitTrims).toBe(false);
    // (65220 − 17455) ÷ (914 × 1,1): 959 medidos × 0,953 do nível 1 = 914.
    expect(result.max).toBe(Math.floor((65220 - otherNow) / (result.plan.perClient.ramMb * 1.1)));
  });
});

/**
 * Anti-crack (14/11/2026): os números do PRO vêm do servidor, assinados com o
 * passe. O cálculo segue o que veio — e dado fora do formato não vira plano.
 */
describe("Easy setup Find my maximum — the numbers it is given", () => {
  it("uses the extreme profile, margin and FastFlag choice it is given", () => {
    const planner = createProPlanner({
      extreme: { fps: 2, graphicsLevel: 1, window: { width: 400, height: 300 } },
      findMaxHeadroom: 1.5,
      fastFlagPresetsByGraphics: { lowest: ["fps"], other: ["memory"] },
    });
    const plan = planner.recommendProSetup({ pc: pc(), accounts: 5, preference: "extreme" });
    expect(plan.tier).toMatchObject({ fps: 2, window: { width: 400, height: 300 } });
    expect(planner.fastFlagPresetsFor(plan).map((p) => p.id)).toEqual(["fps"]);
    // Margem maior, menos contas no "Find my maximum".
    const input = { pc: pc({ ramTotalMb: 32 * GB, ramFreeMb: 29 * GB }), preference: "most" as const };
    expect(planner.findMaxSetup(input).max).toBeLessThan(findMaxSetup(input).max);
  });

  it("works without any licence data: the numbers live in the app (free since 07/12/2026)", () => {
    const planner = createProPlanner();
    expect(planner.extremeTier).toMatchObject({ fps: 1, graphicsLevel: 1, window: { width: 320, height: 240 } });
    expect(planner.safeMargin).toEqual({ headroom: 1.1 });
  });
});

/**
 * O PC do dono em 16/11/2026: 64 GB, ~24 GB em outros programas, arquivo
 * gerenciado com 4 GB agora e 60 GB livres num disco de ~952 GB — o backend
 * passou a deixar 15 GB livres (não 95), então ele cresce até 4 + 45 GB.
 */
describe("findMaxSetup: the owner's PC, 16/11/2026", () => {
  const NOW: Partial<PcSpecs> = {
    logicalThreads: 28,
    ramTotalMb: 65220,
    ramFreeMb: 65220 - 24 * GB,
    commitLimitMb: 69316,
    vramMb: 12282,
    pageFileManaged: true,
    pageFileCurrentMb: 4096,
    pageFileMaxMb: 4096 + 45 * GB,
  };

  it("no longer stuck at 21: the page file can grow, so the reserve allows ~43", () => {
    const result = findMaxSetup({ pc: pc(NOW), preference: "extreme", memoryLimitRuns: true });
    expect(result.limitedBy).toBe("pageFile");
    // (65220 + 50176 − 24576) ÷ (1911 × 1,1) = 43.
    expect(result.max).toBe(43);
  });

  it("ignoring the reserve limit counts only memory, processor and video, and warns", () => {
    const usual = findMaxSetup({ pc: pc(NOW), preference: "extreme", memoryLimitRuns: true });
    const ignored = findMaxSetup({ pc: pc(NOW), preference: "extreme", memoryLimitRuns: true, ignoreCommitLimit: true });
    expect(ignored.limitedBy).not.toBe("pageFile");
    expect(ignored.max).toBeGreaterThan(usual.max);
    expect(ignored.plan.ignoresReserve).toBe(true);
    expect(ignored.plan.pastReserve).toBe(true);
    expect(usual.plan.pastReserve).toBe(false);
  });
});

/**
 * O PC do dono em 16/11/2026, depois de liberar espaço: 64 GB, ~24 GB em outros
 * programas, arquivo gerenciado (4 GB agora) e 315 GB livres em C: — o arquivo
 * pode ir até o teto do Windows (disco ÷ 8, ~116 GB). A memória ou a reserva
 * param as contas; o FPS sobe onde não custa conta nenhuma.
 */
describe("findMaxSetup: quality that costs no account (owner's PC, 315 GB free)", () => {
  const ROOMY: Partial<PcSpecs> = {
    logicalThreads: 28,
    ramTotalMb: 65220,
    ramFreeMb: 65220 - 24 * GB,
    commitLimitMb: 69316,
    vramMb: 12282,
    pageFileManaged: true,
    pageFileCurrentMb: 4096,
    pageFileMaxMb: 119_107,
    pageFileDisk: { drive: "C", freeMb: 315 * GB, keepFreeMb: 15 * GB, capWithoutDiskMb: 119_107 },
  };

  it("without the memory limit: memory stops at 33, and the windows run at 60 FPS (Balanced) or 30 (Most)", () => {
    const balanced = findMaxSetup({ pc: pc(ROOMY), preference: "balanced" });
    expect(balanced).toMatchObject({ max: 33, limitedBy: "memory" });
    expect(balanced.plan.tier).toMatchObject({ fps: 60, graphicsLevel: 1 });
    expect(balanced.plan.qualityKept).toBe(true);
    const most = findMaxSetup({ pc: pc(ROOMY), preference: "most" });
    expect(most).toMatchObject({ max: 33, limitedBy: "memory" });
    expect(most.plan.tier.fps).toBe(30);
  });

  it("with the memory limit (PRO): a higher FPS trims less, so it only goes up where the count holds", () => {
    const balanced = findMaxSetup({ pc: pc(ROOMY), preference: "balanced", memoryLimitRuns: true });
    expect(balanced).toMatchObject({ max: 66, limitedBy: "memory" });
    expect(balanced.plan.tier.fps).toBe(20);
    // A 20 FPS é o nível mais leve do Balanced: não há o que dizer sobre "manter a qualidade".
    expect(balanced.plan.qualityKept).toBe(false);
    const most = findMaxSetup({ pc: pc(ROOMY), preference: "most", memoryLimitRuns: true });
    expect(most).toMatchObject({ max: 75, limitedBy: "pageFile" });
    expect(most.plan.tier.fps).toBe(10);
  });

  it("25 accounts fit with room: Balanced at 60 FPS, Most at 30, Extreme stays at 1", () => {
    const input = { pc: pc(ROOMY), accounts: 25, memoryLimitRuns: true };
    expect(recommendProSetup({ ...input, preference: "balanced" }).tier.fps).toBe(60);
    expect(recommendProSetup({ ...input, preference: "most" }).tier.fps).toBe(30);
    expect(recommendProSetup({ ...input, preference: "extreme" }).tier.fps).toBe(EXTREME_FPS);
    expect(findMaxSetup({ pc: pc(ROOMY), preference: "extreme", memoryLimitRuns: true }).plan.tier.fps).toBe(EXTREME_FPS);
  });

  it("always names what stops more accounts, the reserve ignored or not", () => {
    for (const preference of PREFERENCES) {
      for (const ignoreCommitLimit of [false, true]) {
        const result = findMaxSetup({ pc: pc(ROOMY), preference, memoryLimitRuns: true, ignoreCommitLimit });
        expect(["memory", "cpu", "pageFile"]).toContain(result.limitedBy);
        if (ignoreCommitLimit) expect(result.limitedBy).not.toBe("pageFile");
      }
    }
  });
});
