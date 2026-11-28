import { describe, expect, it } from "vitest";
import {
  CLIENT_MEASUREMENT,
  EASY_SETUP_LOW_FPS,
  EASY_SETUP_MIN_CLIENT_MB,
  EASY_SETUP_RESERVE_MB,
  EASY_SETUP_TYPICAL_CLIENT_MB,
  SCALE_MEASUREMENT,
  SETUP_TIERS,
  freeSetupWrites,
  menuFrameRate,
  prettyHardwareName,
  recommendSetup,
  trimmedFactorAt,
  type PcSpecs,
  type StandardPreference,
} from "./easySetup";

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

/**
 * A tabela de PCs × contas × preferência. Cada linha diz o que a pessoa vai
 * ver: o nível escolhido para as alts, se cabe com folga, quantas cabem com
 * folga e o que limita. Mudou o cálculo? A tabela tem que continuar fazendo
 * sentido para quem pergunta no Discord "rodo 13 contas com isto?".
 */
const TABLE: {
  name: string;
  pc: Partial<PcSpecs>;
  accounts: number;
  preference: StandardPreference;
  tier: string;
  fits: boolean;
  capacity: number;
  limitedBy: "memory" | "cpu" | "pageFile";
}[] = [
  // O exemplo do Discord: 16 GB, 8 threads, 6 GB de vídeo, 13 contas. Com a
  // medição de 14/11/2026 (~1,9 GB confirmados por janela) cabem 10: o
  // arquivo de paginação de 8 GB acaba antes da RAM.
  { name: "16 GB / 8 threads / 6 GB, 13 balanced", pc: {}, accounts: 13, preference: "balanced", tier: "light", fits: false, capacity: 10, limitedBy: "pageFile" },
  // Não cabem e quem acaba é a reserva do Windows: descer o FPS não abre
  // nenhuma conta a mais (a memória confirmada é a mesma em todo nível 1), então
  // fica o nível 1 mais bonito (16/11/2026; antes caía para 5 FPS).
  { name: "16 GB / 8 threads / 6 GB, 13 most", pc: {}, accounts: 13, preference: "most", tier: "light", fits: false, capacity: 10, limitedBy: "pageFile" },
  { name: "16 GB / 8 threads / 6 GB, 8 most", pc: {}, accounts: 8, preference: "most", tier: "minimal", fits: true, capacity: 10, limitedBy: "pageFile" },
  { name: "16 GB / 8 threads / 6 GB, 25 most", pc: {}, accounts: 25, preference: "most", tier: "light", fits: false, capacity: 10, limitedBy: "pageFile" },
  // "Most accounts" vai até FPS de um dígito (dono, 14/11/2026) quando isso abre mais contas: só quando a CPU limita.
  { name: "64 GB / 4 threads / 12 GB, 20 most", pc: { ramTotalMb: 64 * GB, logicalThreads: 4, vramMb: 12 * GB }, accounts: 20, preference: "most", tier: "bare", fits: true, capacity: 20, limitedBy: "cpu" },
  { name: "64 GB / 28 threads / 12 GB, 128 most", pc: { ramTotalMb: 65220, logicalThreads: 28, vramMb: 12282 }, accounts: 128, preference: "most", tier: "light", fits: false, capacity: 29, limitedBy: "pageFile" },
  { name: "16 GB / 8 threads / 6 GB, 13 main", pc: {}, accounts: 13, preference: "main", tier: "light", fits: false, capacity: 9, limitedBy: "pageFile" },
  { name: "16 GB / 8 threads / 6 GB, 4 balanced", pc: {}, accounts: 4, preference: "balanced", tier: "balanced", fits: true, capacity: 10, limitedBy: "pageFile" },
  { name: "16 GB / 8 threads / 6 GB, 20 balanced", pc: {}, accounts: 20, preference: "balanced", tier: "light", fits: false, capacity: 10, limitedBy: "pageFile" },
  // Pouca memória: 8 GB e vídeo integrado (sem VRAM própria, reserva maior).
  { name: "8 GB / 4 threads / integrated, 4 balanced", pc: { ramTotalMb: 8 * GB, logicalThreads: 4, vramMb: null, gpuName: "Intel(R) UHD Graphics 620" }, accounts: 4, preference: "balanced", tier: "balanced", fits: false, capacity: 3, limitedBy: "memory" },
  { name: "8 GB / 4 threads / integrated, 10 balanced", pc: { ramTotalMb: 8 * GB, logicalThreads: 4, vramMb: null }, accounts: 10, preference: "balanced", tier: "balanced", fits: false, capacity: 3, limitedBy: "memory" },
  // Muita memória, CPU pequena: quem limita é a CPU.
  { name: "64 GB / 4 threads / 12 GB, 20 balanced", pc: { ramTotalMb: 64 * GB, logicalThreads: 4, vramMb: 12 * GB }, accounts: 20, preference: "balanced", tier: "minimal", fits: false, capacity: 10, limitedBy: "cpu" },
  // Muita memória, vídeo pequeno: abrem todas (o Windows empresta memória à placa), com aviso.
  { name: "64 GB / 28 threads / 2 GB, 20 balanced", pc: { ramTotalMb: 64 * GB, logicalThreads: 28, vramMb: 2 * GB }, accounts: 20, preference: "balanced", tier: "light", fits: true, capacity: 29, limitedBy: "pageFile" },
  // PC grande: 13 contas.
  { name: "32 GB / 28 threads / 12 GB, 13 balanced", pc: { ramTotalMb: 32 * GB, logicalThreads: 28, vramMb: 12 * GB }, accounts: 13, preference: "balanced", tier: "balanced", fits: true, capacity: 14, limitedBy: "pageFile" },
  { name: "32 GB / 28 threads / 12 GB, 13 main", pc: { ramTotalMb: 32 * GB, logicalThreads: 28, vramMb: 12 * GB }, accounts: 13, preference: "main", tier: "light", fits: true, capacity: 13, limitedBy: "pageFile" },
  // Uma conta só: nada a cortar.
  { name: "8 GB, 1 account", pc: { ramTotalMb: 8 * GB, logicalThreads: 4, vramMb: 2 * GB }, accounts: 1, preference: "balanced", tier: "comfortable", fits: true, capacity: 4, limitedBy: "memory" },
];

describe("recommendSetup: the PC table", () => {
  for (const row of TABLE) {
    it(row.name, () => {
      const plan = recommendSetup({ pc: pc(row.pc), accounts: row.accounts, preference: row.preference });
      expect({
        tier: plan.tier.id,
        fits: plan.fits,
        capacity: plan.comfortableCapacity,
        limitedBy: plan.limitedBy,
      }).toEqual({ tier: row.tier, fits: row.fits, capacity: row.capacity, limitedBy: row.limitedBy });
    });
  }
});

describe("recommendSetup: the budget", () => {
  it("splits the RAM left after a 3 GB reserve between the accounts", () => {
    const plan = recommendSetup({ pc: pc(), accounts: 13, preference: "balanced" });
    expect(plan.reserveMb).toBe(3 * GB);
    expect(plan.usableRamMb).toBe(13 * GB);
    expect(plan.budgetMb).toBe(Math.floor((13 * GB) / 13));
    expect(plan.vramBudgetMb).toBe(Math.floor((6 * GB - 512) / 13));
  });

  it("reserves what the other programs use now (never under 3 GB), Roblox windows already open not counted", () => {
    // 16 GB, 6 GB livres, 2 GB nas janelas do Roblox: os outros usam 8 GB.
    const busy = recommendSetup({ pc: pc({ ramFreeMb: 6 * GB }), accounts: 13, preference: "balanced", runningClientsMb: 2 * GB });
    expect(busy.reserveMb).toBe(8 * GB);
    expect(busy.usableRamMb).toBe(8 * GB);
    const calm = recommendSetup({ pc: pc(), accounts: 13, preference: "balanced" });
    expect(calm.reserveMb).toBe(3 * GB);
    expect(busy.comfortableCapacity).toBeLessThan(calm.comfortableCapacity);
    // Quase nada em uso: fica o piso.
    expect(recommendSetup({ pc: pc({ ramFreeMb: 15 * GB }), accounts: 4, preference: "balanced" }).reserveMb).toBe(3 * GB);
    // Sem leitura da RAM livre: o piso.
    expect(recommendSetup({ pc: pc({ ramFreeMb: null }), accounts: 4, preference: "balanced" }).reserveMb).toBe(3 * GB);
  });

  it("reserves 1 GB more when the graphics share the RAM (no VRAM of its own)", () => {
    const integrated = recommendSetup({ pc: pc({ vramMb: null }), accounts: 4, preference: "balanced" });
    expect(integrated.reserveMb).toBe(4 * GB);
    expect(integrated.vramBudgetMb).toBeNull();
    const tiny = recommendSetup({ pc: pc({ vramMb: 512 }), accounts: 4, preference: "balanced" });
    expect(tiny.reserveMb).toBe(4 * GB);
  });

  it("never estimates a window under the practical minimum of ~700 MB", () => {
    const plan = recommendSetup({ pc: pc(), accounts: 13, preference: "most", measuredClientMb: 400 });
    expect(plan.perClientMb).toBe(EASY_SETUP_MIN_CLIENT_MB);
  });

  it("uses the memory measured on this PC instead of the typical number", () => {
    const typical = recommendSetup({ pc: pc(), accounts: 13, preference: "balanced" });
    expect(typical.estimate).toEqual({ source: "typical", clientMb: 1148 });
    const heavy = recommendSetup({ pc: pc(), accounts: 13, preference: "balanced", measuredClientMb: 1800 });
    expect(heavy.estimate).toEqual({ source: "measured", clientMb: 1800 });
    // Um jogo pesado neste PC: cabem menos, e as 13 não cabem com folga.
    expect(heavy.comfortableCapacity).toBeLessThan(typical.comfortableCapacity);
    expect(heavy.fits).toBe(false);
  });

  it("ignores a measured number that is not a real reading", () => {
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, null, undefined]) {
      const plan = recommendSetup({ pc: pc(), accounts: 13, preference: "balanced", measuredClientMb: bad });
      expect(plan.estimate.source).toBe("typical");
    }
  });

  it("still answers when the PC could not be read (macOS, a failed read)", () => {
    const plan = recommendSetup({
      pc: { cpuName: null, logicalThreads: 0, ramTotalMb: null, ramFreeMb: null, commitLimitMb: null, gpuName: null, vramMb: null },
      accounts: 3,
      preference: "balanced",
    });
    expect(plan.pcKnown).toBe(false);
    expect(plan.comfortableCapacity).toBeGreaterThanOrEqual(1);
    expect(plan.tier).toBeTruthy();
  });

  it("clamps the account count to 1–200", () => {
    expect(recommendSetup({ pc: pc(), accounts: 0, preference: "balanced" }).accounts).toBe(1);
    expect(recommendSetup({ pc: pc(), accounts: 5000, preference: "balanced" }).accounts).toBe(200);
    expect(recommendSetup({ pc: pc(), accounts: 4.7, preference: "balanced" }).accounts).toBe(4);
  });
});

describe("recommendSetup: Most accounts at high counts", () => {
  it("drops to single-digit FPS and the smallest window only when that opens more accounts (the CPU limits)", () => {
    // Cabe e quem limita é a reserva: o FPS sobe (um degrau abaixo do que a CPU deixa), nunca desce.
    const fits = recommendSetup({ pc: pc(), accounts: 8, preference: "most" });
    expect(fits.tier.id).toBe("minimal");
    expect(fits.tier.fps).toBeGreaterThanOrEqual(20);
    const cpuBound = pc({ ramTotalMb: 64 * GB, logicalThreads: 4, vramMb: 12 * GB, commitLimitMb: 128 * GB });
    const many = recommendSetup({ pc: cpuBound, accounts: 25, preference: "most" });
    expect(many.limitedBy).toBe("cpu");
    expect(many.tier).toMatchObject({ id: "bare", fps: 5, graphicsLevel: 1, window: { width: 320, height: 240 } });
    expect(many.gridSmallWindows).toBe(true);
    expect(many.cpu.alts).toBe("normal");
  });

  it("never drops quality when it buys no extra account: the prettiest level that reaches the best count", () => {
    // 16 GB com 8 GB de paginação: a reserva do Windows para em 10 contas em
    // todo nível 1. Pedindo 25, 5 FPS não abre nenhuma a mais.
    for (const preference of ["most", "balanced", "main"] as const) {
      const plan = recommendSetup({ pc: pc(), accounts: 25, preference });
      expect(plan.limitedBy).toBe("pageFile");
      expect(plan.tier.id).toBe("light");
      expect(plan.tier.fps).toBe(30);
    }
    // O mesmo PC sem leitura da reserva e com CPU de sobra: quem acaba é a
    // memória, igual em todo nível 1 — também fica no light.
    const memoryBound = recommendSetup({ pc: pc({ commitLimitMb: null, logicalThreads: 28 }), accounts: 25, preference: "most" });
    expect(memoryBound.limitedBy).toBe("memory");
    expect(memoryBound.tier.id).toBe("light");
  });

  it("a prettier level that opens one account fewer is not picked when the count is short", () => {
    // Commit-bound: o balanced reserva ~2% a mais e abre uma a menos que o light.
    const plan = recommendSetup({ pc: pc(), accounts: 25, preference: "balanced" });
    const light = SETUP_TIERS.find((t) => t.id === "light")!;
    expect(plan.tier).toBe(light);
    expect(plan.comfortableCapacity).toBe(10);
  });

  it("Balanced and the main account never go under the minimal level", () => {
    for (const preference of ["balanced", "main"] as const) {
      const plan = recommendSetup({ pc: pc(), accounts: 40, preference });
      // Não cabem: fica o nível mais bonito que abre tantas quanto o mais leve
      // (descer o FPS não abre mais quando quem acaba é a memória).
      expect(["minimal", "light"]).toContain(plan.tier.id);
      expect(plan.tier.fps).toBeGreaterThanOrEqual(EASY_SETUP_LOW_FPS);
    }
  });

  it("the lighter levels never cost more per window, and never under the floor", () => {
    const ids = SETUP_TIERS.map((t) => t.id);
    expect(ids).toEqual(["bare", "lean", "minimal", "light", "balanced", "comfortable"]);
    for (let i = 1; i < SETUP_TIERS.length; i++) {
      expect(SETUP_TIERS[i].fps).toBeGreaterThanOrEqual(SETUP_TIERS[i - 1].fps);
      expect(SETUP_TIERS[i].ramFactor).toBeGreaterThanOrEqual(SETUP_TIERS[i - 1].ramFactor);
      expect(SETUP_TIERS[i].commitRatio).toBeGreaterThanOrEqual(SETUP_TIERS[i - 1].commitRatio);
      expect(SETUP_TIERS[i].vramMb).toBeGreaterThanOrEqual(SETUP_TIERS[i - 1].vramMb);
      // O FPS é a grande alavanca da CPU: cada degrau custa mais.
      expect(SETUP_TIERS[i].cpuThreads).toBeGreaterThan(SETUP_TIERS[i - 1].cpuThreads);
    }
    const tiny = recommendSetup({ pc: pc(), accounts: 25, preference: "most", measuredClientMb: 300 });
    expect(tiny.perClientMb).toBe(EASY_SETUP_MIN_CLIENT_MB);
  });
});

describe("recommendSetup: what it changes", () => {
  it("the sample PC: 30 FPS, level 1, 800 × 450 windows, small grid cells, 1.5 GB limit", () => {
    const plan = recommendSetup({ pc: pc(), accounts: 13, preference: "balanced" });
    expect(plan.tier).toMatchObject({ id: "light", fps: 30, graphicsLevel: 1, window: { width: 800, height: 450 } });
    expect(plan.gridSmallWindows).toBe(true);
    expect(plan.memoryLimitMb).toBe(1536);
    expect(plan.freeBackgroundMemory).toBe(true);
    expect(plan.multiRoblox).toBe(true);
    expect(plan.main).toBeNull();
    expect(plan.cpu).toEqual({ main: null, alts: "normal", tight: false });
  });

  it("keeps the main account out of every cut and gives it high CPU priority", () => {
    const plan = recommendSetup({ pc: pc(), accounts: 13, preference: "main" });
    expect(plan.main).toEqual({ fps: 60, graphics: "auto", window: { width: 1280, height: 720 } });
    expect(plan.cpu.main).toBe("high");
    // As alts nunca ficam abaixo do normal: peso, não teto (o teleporte de 11/10/2026).
    expect(plan.cpu.alts).toBe("normal");
    expect(plan.altAccounts).toBe(12);
  });

  it("caps the alts at the balanced level when the main account gets the quality", () => {
    const plan = recommendSetup({ pc: pc({ ramTotalMb: 128 * GB, logicalThreads: 32, vramMb: 24 * GB }), accounts: 3, preference: "main" });
    expect(plan.tier.id).toBe("balanced");
    const balanced = recommendSetup({ pc: pc({ ramTotalMb: 128 * GB, logicalThreads: 32, vramMb: 24 * GB }), accounts: 3, preference: "balanced" });
    expect(balanced.tier.id).toBe("comfortable");
  });

  it("goes one level lighter for Most accounts than for Balanced", () => {
    const balanced = recommendSetup({ pc: pc({ ramTotalMb: 32 * GB, logicalThreads: 16, vramMb: 8 * GB }), accounts: 8, preference: "balanced" });
    const most = recommendSetup({ pc: pc({ ramTotalMb: 32 * GB, logicalThreads: 16, vramMb: 8 * GB }), accounts: 8, preference: "most" });
    expect(balanced.tier.id).toBe("balanced");
    expect(most.tier.id).toBe("light");
  });

  it("does not limit memory, free background memory or ask for Multi Roblox with one or two accounts", () => {
    const one = recommendSetup({ pc: pc(), accounts: 1, preference: "balanced" });
    expect(one.memoryLimitMb).toBeNull();
    expect(one.freeBackgroundMemory).toBe(false);
    expect(one.multiRoblox).toBe(false);
    const two = recommendSetup({ pc: pc(), accounts: 2, preference: "balanced" });
    expect(two.multiRoblox).toBe(true);
    expect(two.memoryLimitMb).toBeNull();
  });

  it("only asks for small grid cells when the window is under Roblox's minimum (816 × 639)", () => {
    const big = recommendSetup({ pc: pc({ ramTotalMb: 64 * GB, logicalThreads: 28, vramMb: 12 * GB }), accounts: 4, preference: "balanced" });
    expect(big.tier.id).toBe("comfortable");
    expect(big.gridSmallWindows).toBe(false);
  });

  it("marks the CPU as tight when the windows need more than ~85% of it", () => {
    const tight = recommendSetup({ pc: pc({ ramTotalMb: 64 * GB, logicalThreads: 4, vramMb: 12 * GB }), accounts: 12, preference: "balanced" });
    expect(tight.cpu.tight).toBe(true);
    expect(tight.cpu.alts).toBe("normal");
  });

  it("the memory limit is a preset of the Session list, above what a window uses", () => {
    for (const accounts of [3, 6, 13, 30]) {
      const plan = recommendSetup({ pc: pc({ ramTotalMb: 32 * GB }), accounts, preference: "balanced" });
      expect([1024, 1536, 2048, 3072, 4096]).toContain(plan.memoryLimitMb);
      expect(plan.memoryLimitMb!).toBeGreaterThan(plan.perClientMb);
    }
  });
});

describe("recommendSetup: Windows tips (recommended only, never changed)", () => {
  it("suggests a bigger page file when it is small for the plan", () => {
    const small = recommendSetup({ pc: pc({ commitLimitMb: 17 * GB }), accounts: 13, preference: "balanced" });
    expect(small.windowsTips.map((t) => t.id)).toContain("pageFile");
    const fine = recommendSetup({ pc: pc({ commitLimitMb: 32 * GB }), accounts: 4, preference: "balanced" });
    expect(fine.windowsTips.map((t) => t.id)).not.toContain("pageFile");
  });

  it("a page file Windows already manages is never 'let Windows manage it': it grows, so commit stops being the limit", () => {
    // 16 GB, arquivo gerenciado: hoje 1 GB, pode crescer até 48 GB.
    const managed = pc({ commitLimitMb: 17 * GB, pageFileManaged: true, pageFileCurrentMb: 1 * GB, pageFileMaxMb: 48 * GB });
    const plan = recommendSetup({ pc: managed, accounts: 13, preference: "balanced" });
    expect(plan.windowsTips.map((t) => t.id)).not.toContain("pageFile");
    expect(plan.limitedBy).toBe("memory");
    const fixed = recommendSetup({ pc: pc({ commitLimitMb: 17 * GB, pageFileManaged: false, pageFileCurrentMb: 1 * GB, pageFileMaxMb: 1 * GB }), accounts: 13, preference: "balanced" });
    expect(fixed.limitedBy).toBe("pageFile");
    expect(fixed.windowsTips.find((t) => t.id === "pageFile")).toMatchObject({ reason: "custom", pageFileMb: 1 * GB });
    const off = recommendSetup({ pc: pc({ commitLimitMb: 16 * GB, pageFileManaged: false, pageFileCurrentMb: 0, pageFileMaxMb: 0 }), accounts: 4, preference: "balanced" });
    expect(off.windowsTips.find((t) => t.id === "pageFile")).toMatchObject({ reason: "off" });
  });

  it("says when the page file has to grow a lot, and only then", () => {
    const managed = pc({ commitLimitMb: 17 * GB, pageFileManaged: true, pageFileCurrentMb: 1 * GB, pageFileMaxMb: 48 * GB });
    const many = recommendSetup({ pc: managed, accounts: 10, preference: "most" });
    expect(many.windowsTips.map((t) => t.id)).toContain("pageFileGrows");
    const few = recommendSetup({ pc: managed, accounts: 2, preference: "balanced" });
    expect(few.windowsTips.map((t) => t.id)).not.toContain("pageFileGrows");
  });

  it("when the page file is the limit, names a fixed size that fits the accounts asked for", () => {
    // 16 GB, 8 GB de paginação, 13 contas: a reserva acaba em 10; a RAM leva 11.
    const plan = recommendSetup({ pc: pc(), accounts: 13, preference: "balanced" });
    expect(plan.limitedBy).toBe("pageFile");
    const tip = plan.windowsTips.find((t) => t.id === "pageFile");
    if (tip?.id !== "pageFile") throw new Error("no page file tip");
    // 11 × (1911 × 1,1) + 3072 de reserva − 16384 de RAM = 9811 → 10 GB inteiros.
    expect(tip.forAccounts).toBe(11);
    expect(tip.suggestedMb).toBe(10 * GB);
    // Com o arquivo fixo nesse tamanho, as 11 cabem.
    const after = recommendSetup({
      pc: pc({ commitLimitMb: 16 * GB + tip.suggestedMb!, pageFileManaged: false, pageFileCurrentMb: tip.suggestedMb!, pageFileMaxMb: tip.suggestedMb! }),
      accounts: 11,
      preference: "balanced",
    });
    expect(after.fits).toBe(true);
  });

  it("a fixed page file that limits gets the size too, the main account's share included", () => {
    const fixed = pc({ commitLimitMb: 17 * GB, pageFileManaged: false, pageFileCurrentMb: 1 * GB, pageFileMaxMb: 1 * GB });
    const plan = recommendSetup({ pc: fixed, accounts: 8, preference: "main" });
    const tip = plan.windowsTips.find((t) => t.id === "pageFile");
    expect(tip).toMatchObject({ reason: "custom", forAccounts: 8 });
    if (tip?.id !== "pageFile") throw new Error("no page file tip");
    const sized = pc({ commitLimitMb: 16 * GB + tip.suggestedMb!, pageFileManaged: false, pageFileCurrentMb: tip.suggestedMb!, pageFileMaxMb: tip.suggestedMb! });
    expect(recommendSetup({ pc: sized, accounts: 8, preference: "main" }).fits).toBe(true);
    // Um GB a menos já não serve: o número é o menor tamanho inteiro que cabe.
    const smaller = tip.suggestedMb! - 1 * GB;
    const short = pc({ commitLimitMb: 16 * GB + smaller, pageFileManaged: false, pageFileCurrentMb: smaller, pageFileMaxMb: smaller });
    expect(recommendSetup({ pc: short, accounts: 8, preference: "main" }).fits).toBe(false);
  });

  it("no size when the page file is not what limits, or everything already fits", () => {
    const fits = recommendSetup({ pc: pc(), accounts: 4, preference: "balanced" });
    expect(fits.windowsTips.find((t) => t.id === "pageFile")).toBeUndefined();
    const managedRoomy = pc({ commitLimitMb: 17 * GB, pageFileManaged: true, pageFileCurrentMb: 1 * GB, pageFileMaxMb: 48 * GB });
    const memory = recommendSetup({ pc: managedRoomy, accounts: 13, preference: "balanced" });
    expect(memory.limitedBy).toBe("memory");
    expect(memory.windowsTips.find((t) => t.id === "pageFile")).toBeUndefined();
  });

  it("points at heavy programs with how much they use, Roblox windows not counted", () => {
    const plan = recommendSetup({
      pc: pc({ ramFreeMb: 4 * GB }),
      accounts: 13,
      preference: "balanced",
      runningClientsMb: 2 * GB,
    });
    const tip = plan.windowsTips.find((t) => t.id === "closePrograms");
    expect(tip).toBeTruthy();
    // 16 − 4 livres − 2 do Roblox = 10 GB em outros programas.
    expect(tip?.otherProgramsMb).toBe(10 * GB);
    const calm = recommendSetup({ pc: pc({ ramFreeMb: 13 * GB }), accounts: 13, preference: "balanced" });
    expect(calm.windowsTips.map((t) => t.id)).not.toContain("closePrograms");
  });

  it("suggests the best performance power mode for many accounts or a tight CPU", () => {
    expect(recommendSetup({ pc: pc(), accounts: 13, preference: "balanced" }).windowsTips.map((t) => t.id)).toContain("powerMode");
    expect(recommendSetup({ pc: pc(), accounts: 2, preference: "balanced" }).windowsTips.map((t) => t.id)).not.toContain("powerMode");
  });
});

describe("menuFrameRate", () => {
  it("snaps to what Roblox's own menu offers (30 is the lowest)", () => {
    expect(menuFrameRate(20)).toBe(30);
    expect(menuFrameRate(30)).toBe(30);
    expect(menuFrameRate(60)).toBe(60);
    expect(menuFrameRate(75)).toBe(60);
  });
});

describe("freeSetupWrites", () => {
  it("writes only the free MultiAlt settings: window size, grid and Multi Roblox", () => {
    const plan = recommendSetup({ pc: pc(), accounts: 13, preference: "balanced" });
    expect(freeSetupWrites(plan)).toEqual([
      { section: "General", key: "OverrideClientWindowSize", value: "true" },
      { section: "General", key: "ClientWindowWidth", value: "800" },
      { section: "General", key: "ClientWindowHeight", value: "450" },
      { section: "General", key: "AutoArrangeGrid", value: "true" },
      { section: "General", key: "GridAllowSmallWindows", value: "true" },
      { section: "General", key: "EnableMultiRbx", value: "true" },
    ]);
  });

  it("never writes a PRO setting, a password or an account field", () => {
    const plan = recommendSetup({ pc: pc(), accounts: 13, preference: "main" });
    for (const write of freeSetupWrites(plan)) {
      expect(write.section).toBe("General");
      expect(write.key).not.toMatch(/FPS|Graphics|MemoryLimit|Cpu|FollowFocus|Password|GridAutoFit/i);
    }
  });

  it("leaves Multi Roblox alone for one account", () => {
    const plan = recommendSetup({ pc: pc(), accounts: 1, preference: "balanced" });
    expect(freeSetupWrites(plan).some((w) => w.key === "EnableMultiRbx")).toBe(false);
  });
});

describe("prettyHardwareName", () => {
  it("drops the marks and clock speed people don't read", () => {
    expect(prettyHardwareName("Intel(R) Core(TM) i7-14700K")).toBe("Intel Core i7-14700K");
    expect(prettyHardwareName("Intel(R) Core(TM) i5-4590 CPU @ 3.30GHz")).toBe("Intel Core i5-4590");
    expect(prettyHardwareName("AMD Ryzen 7 5800X 8-Core Processor")).toBe("AMD Ryzen 7 5800X");
    expect(prettyHardwareName("NVIDIA GeForce RTX 4070 SUPER")).toBe("NVIDIA GeForce RTX 4070 SUPER");
    expect(prettyHardwareName("Intel(R) UHD Graphics 620")).toBe("Intel UHD Graphics 620");
    expect(prettyHardwareName("  ")).toBeNull();
    expect(prettyHardwareName(null)).toBeNull();
  });
});

describe("plannedRamMb", () => {
  it("adds up the windows of the plan, the main account's bigger share included", () => {
    const balanced = recommendSetup({ pc: pc(), accounts: 13, preference: "balanced" });
    expect(balanced.plannedRamMb).toBe(13 * balanced.perClientMb);
    expect(balanced.ramTotalMb).toBe(16 * GB);
    const main = recommendSetup({ pc: pc(), accounts: 13, preference: "main" });
    expect(main.mainCost?.ramMb).toBe(Math.round(EASY_SETUP_TYPICAL_CLIENT_MB * 1.25));
    expect(main.plannedRamMb).toBe(12 * main.perClientMb + main.mainCost!.ramMb);
  });
});

describe("the measurement of 14/11/2026 (one game, the owner's PC)", () => {
  const M = CLIENT_MEASUREMENT;
  const tier = (id: string) => SETUP_TIERS.find((t) => t.id === id)!;

  it("is the single source of the per-window numbers", () => {
    expect(M.date).toBe("2026-11-14");
    expect(EASY_SETUP_TYPICAL_CLIENT_MB).toBe(M.typical.ramMb);
    // Os níveis de gráficos 1 reproduzem a medida a 60 FPS e a 1 FPS.
    const level1 = recommendSetup({ pc: pc(), accounts: 8, preference: "most" });
    expect(level1.tier.graphicsLevel).toBe(1);
    expect(level1.perClient.ramMb).toBe(M.level1At60.ramMb);
    expect(Math.abs(level1.perClient.commitMb - M.level1At60.commitMb)).toBeLessThanOrEqual(2);
    expect(level1.perClient.vramMb).toBe(M.level1At60.vramMb);
    // O "comfortable" é o padrão do Roblox medido.
    const one = recommendSetup({ pc: pc({ ramTotalMb: 64 * GB, logicalThreads: 28, vramMb: 12 * GB }), accounts: 1, preference: "balanced" });
    expect(one.tier.id).toBe("comfortable");
    expect(one.perClient.ramMb).toBe(M.typical.ramMb);
    expect(Math.abs(one.perClient.commitMb - M.typical.commitMb)).toBeLessThanOrEqual(2);
    expect(one.perClient.vramMb).toBe(M.typical.vramMb);
    expect((one.perClient.cpuThreads / M.pcThreads) * 100).toBeCloseTo(M.typical.cpuPct, 2);
  });

  it("memory and the memory Windows sets aside barely change with FPS, window or graphics level", () => {
    const level1 = SETUP_TIERS.filter((t) => t.graphicsLevel === 1);
    expect(new Set(level1.map((t) => t.ramFactor)).size).toBe(1);
    expect(new Set(level1.map((t) => t.commitRatio)).size).toBe(1);
    // Do padrão do Roblox ao nível 1 a memória cai menos de 10%; a CPU, mais de 3×.
    expect(tier("light").ramFactor).toBeGreaterThan(0.9);
    expect(tier("comfortable").cpuThreads / tier("light").cpuThreads).toBeGreaterThan(3);
  });

  it("the frame rate is the big CPU lever", () => {
    expect(M.typical.cpuPct / M.level1At60.cpuPct).toBeGreaterThan(3.3);
    expect(M.typical.cpuPct / M.extreme.cpuPct).toBeGreaterThan(20);
  });

  it("the memory limit cuts Task Manager memory, not what Windows sets aside", () => {
    expect(M.level1At60MemoryLimit.ramMb / M.level1At60.ramMb).toBeLessThan(0.75);
    expect(Math.abs(M.level1At60MemoryLimit.commitMb - M.level1At60.commitMb)).toBeLessThan(50);
  });

  it("the memory limit trims more the fewer frames a window draws (the 11-account measurement)", () => {
    // 1 FPS: 382 de 1081 MB; 20 FPS: 522 de 1021 MB; 60 FPS (4 contas): 761 de 1094 MB.
    expect(trimmedFactorAt(1)).toBeCloseTo(SCALE_MEASUREMENT.extremeMemoryLimit.ramMb / M.extreme.ramMb, 3);
    expect(trimmedFactorAt(20)).toBeCloseTo(SCALE_MEASUREMENT.mostAt20MemoryLimit.ramMb / SCALE_MEASUREMENT.mostAt20.ramMb, 3);
    expect(trimmedFactorAt(60)).toBeCloseTo(M.level1At60MemoryLimit.ramMb / M.level1At60.ramMb, 3);
    for (const [lo, hi] of [[1, 5], [5, 10], [10, 20], [20, 30], [30, 60]]) expect(trimmedFactorAt(lo)).toBeLessThan(trimmedFactorAt(hi));
    expect(trimmedFactorAt(1)).toBeLessThan(0.4);
    expect(trimmedFactorAt(120)).toBe(trimmedFactorAt(60));
    // Cada nível de gráficos 1 usa o corte do seu FPS; os de cima não contam com corte.
    for (const t of SETUP_TIERS) {
      if (t.graphicsLevel === 1) expect(t.trimmedRamFactor).toBe(trimmedFactorAt(t.fps));
      else expect(t.trimmedRamFactor).toBeUndefined();
    }
  });

  it("FastFlags are a small extra: almost no memory, a little video memory", () => {
    for (const ff of [M.level1At60Fps, M.level1At60Nuke]) {
      expect(Math.abs(ff.ramMb - M.level1At60.ramMb) / M.level1At60.ramMb).toBeLessThan(0.03);
      expect(Math.abs(ff.commitMb - M.level1At60.commitMb) / M.level1At60.commitMb).toBeLessThan(0.03);
    }
    expect(M.level1At60Nuke.vramMb / M.level1At60.vramMb).toBeGreaterThan(0.85);
  });
});

describe("recommendSetup: per account and for the whole group", () => {
  it("sums every window of the plan, the main account included", () => {
    const plan = recommendSetup({ pc: pc(), accounts: 6, preference: "main" });
    const main = plan.mainCost!;
    expect(plan.altAccounts).toBe(5);
    expect(plan.totals.ramMb).toBe(5 * plan.perClient.ramMb + main.ramMb);
    expect(plan.totals.commitMb).toBe(5 * plan.perClient.commitMb + main.commitMb);
    expect(plan.totals.vramMb).toBe(5 * plan.perClient.vramMb + main.vramMb);
    expect(plan.totals.cpuThreads).toBeCloseTo(5 * plan.perClient.cpuThreads + main.cpuThreads, 3);
    expect(plan.logicalThreads).toBe(8);
    const alts = recommendSetup({ pc: pc(), accounts: 6, preference: "balanced" });
    expect(alts.mainCost).toBeNull();
    expect(alts.totals.commitMb).toBe(6 * alts.perClient.commitMb);
  });

  it("the memory Windows sets aside is what limits a PC with a normal page file", () => {
    // O PC do dono (64 GB, arquivo de paginação de 4 GB): a RAM sobraria para 51.
    const owner = recommendSetup({ pc: pc({ logicalThreads: 28, ramTotalMb: 65220, commitLimitMb: 69316, vramMb: 12282 }), accounts: 4, preference: "most" });
    expect(owner.limitedBy).toBe("pageFile");
    expect(owner.comfortableCapacity).toBe(31);
    // Sem a leitura do limite de confirmação, fica a RAM.
    const unread = recommendSetup({ pc: pc({ logicalThreads: 28, ramTotalMb: 65220, commitLimitMb: null, vramMb: 12282 }), accounts: 4, preference: "most" });
    expect(unread.limitedBy).toBe("memory");
    expect(unread.comfortableCapacity).toBeGreaterThan(owner.comfortableCapacity);
  });

  it("video memory never caps how many open: past the card it is a warning", () => {
    const small = recommendSetup({ pc: pc({ ramTotalMb: 64 * GB, logicalThreads: 28, vramMb: 2 * GB }), accounts: 20, preference: "balanced" });
    expect(small.fits).toBe(true);
    expect(small.videoShort).toBe(true);
    expect(small.tier.graphicsLevel).toBe(1);
    const roomy = recommendSetup({ pc: pc({ ramTotalMb: 64 * GB, logicalThreads: 28, vramMb: 12 * GB }), accounts: 4, preference: "balanced" });
    expect(roomy.videoShort).toBe(false);
    const integrated = recommendSetup({ pc: pc({ vramMb: null }), accounts: 4, preference: "balanced" });
    expect(integrated.videoShort).toBe(false);
  });

  it("picks the quality that fits the video memory when it can", () => {
    // 6 GB de vídeo: 4 janelas no nível 3 cabem; 8 só no nível 1.
    expect(recommendSetup({ pc: pc(), accounts: 4, preference: "balanced" }).tier.graphicsLevel).toBe(3);
    expect(recommendSetup({ pc: pc(), accounts: 8, preference: "balanced" }).tier.graphicsLevel).toBe(1);
  });
});

/**
 * "Ignore the reserve limit" (PRO, 16/11/2026): a pessoa aceita que janelas
 * fechem quando a reserva do Windows (RAM + arquivo de paginação) acabar. O
 * plano deixa de contar com ela; RAM, CPU e vídeo continuam valendo.
 */
describe("recommendSetup: ignoring the reserve limit", () => {
  // O PC do dono em 16/11/2026: 64 GB, ~24 GB em outros programas, arquivo de 4 GB fixo.
  const owner = pc({ logicalThreads: 28, ramTotalMb: 65220, ramFreeMb: 65220 - 24 * GB, commitLimitMb: 69316, vramMb: 12282, pageFileManaged: false, pageFileCurrentMb: 4096, pageFileMaxMb: 4096 });

  it("the reserve stops counting: memory, processor and video still do", () => {
    const usual = recommendSetup({ pc: owner, accounts: 30, preference: "most" });
    expect(usual.limitedBy).toBe("pageFile");
    expect(usual.comfortableCapacity).toBe(21);
    expect(usual.ignoresReserve).toBe(false);
    const ignored = recommendSetup({ pc: owner, accounts: 30, preference: "most", ignoreCommitLimit: true });
    expect(ignored.ignoresReserve).toBe(true);
    expect(ignored.limitedBy).toBe("memory");
    // (65220 − 24576) ÷ (1094 × 1,1) = 33.
    expect(ignored.comfortableCapacity).toBe(33);
    expect(ignored.fits).toBe(true);
    // Passa da reserva: a tela avisa que janelas podem fechar.
    expect(ignored.pastReserve).toBe(true);
    // O tamanho fixo que tiraria o risco continua na lista.
    expect(ignored.windowsTips.find((t) => t.id === "pageFile")).toMatchObject({ forAccounts: 30 });
  });

  it("no warning when the plan stays inside the reserve anyway", () => {
    const few = recommendSetup({ pc: owner, accounts: 5, preference: "balanced", ignoreCommitLimit: true });
    expect(few.ignoresReserve).toBe(true);
    expect(few.pastReserve).toBe(false);
  });
});

/**
 * O disco segura o arquivo de paginação (16/11/2026): o dono liberou espaço e
 * o mesmo PC foi de 21 para 54 contas, sem a tela ter dito que o motivo era o
 * espaço livre. Agora o plano diz a unidade, o espaço livre e quantas contas a
 * mais liberar N GB daria; com arquivo fixo, que o tamanho configurado é o limite.
 */
describe("recommendSetup: what holds the page file back", () => {
  // 64 GB, ~24 GB em outros programas, arquivo gerenciado com 4 GB e só 20 GB
  // livres em C: (15 GB ficam livres): ele cresce só até 4 + 5 GB.
  const tight = pc({
    logicalThreads: 28,
    ramTotalMb: 65220,
    ramFreeMb: 65220 - 24 * GB,
    commitLimitMb: 69316,
    vramMb: 12282,
    pageFileManaged: true,
    pageFileCurrentMb: 4096,
    pageFileMaxMb: 4096 + 5 * GB,
    pageFileDisk: { drive: "C", freeMb: 20 * GB, keepFreeMb: 15 * GB, capWithoutDiskMb: 116_356 },
  });

  it("free disk space: names the drive, the free space and what freeing more buys", () => {
    const plan = recommendSetup({ pc: tight, accounts: 30, preference: "most", memoryLimitRuns: true });
    expect(plan.limitedBy).toBe("pageFile");
    // (65220 + 9216 − 24576) ÷ (1911 × 1,1) = 23.
    expect(plan.comfortableCapacity).toBe(23);
    expect(plan.reserveCause).toMatchObject({ kind: "disk", drive: "C", freeMb: 20 * GB });
    if (plan.reserveCause?.kind !== "disk") throw new Error("no disk cause");
    // 30 contas: 30 × 2102 + 24576 − 65220 = 22424 de arquivo; faltam 13208 → 13 GB.
    expect(plan.reserveCause.freeUpMb).toBe(13 * GB);
    expect(plan.reserveCause.moreAccounts).toBe(7);
    // Liberado esse espaço, as 30 cabem.
    const freed = pc({ ...tight, pageFileMaxMb: 4096 + 5 * GB + plan.reserveCause.freeUpMb });
    expect(recommendSetup({ pc: freed, accounts: 30, preference: "most", memoryLimitRuns: true }).fits).toBe(true);
    // A linha do Windows diz o mesmo, sem mandar fixar um tamanho num disco cheio.
    const tip = plan.windowsTips.find((t) => t.id === "pageFile");
    expect(tip).toMatchObject({ reason: "diskSpace" });
    expect(tip && "suggestedMb" in tip ? tip.suggestedMb : undefined).toBeUndefined();
  });

  it("a fixed page file: the configured size is the limit", () => {
    const fixed = pc({ ...tight, pageFileManaged: false, pageFileMaxMb: 4096, pageFileDisk: null });
    const plan = recommendSetup({ pc: fixed, accounts: 30, preference: "most" });
    expect(plan.reserveCause).toEqual({ kind: "fixed", sizeMb: 4096 });
  });

  it("nothing to say when the disk is not what holds it, or the reserve doesn't limit", () => {
    const roomy = pc({ ...tight, pageFileMaxMb: 4096 + 45 * GB, pageFileDisk: { drive: "C", freeMb: 60 * GB, keepFreeMb: 15 * GB, capWithoutDiskMb: 49 * GB } });
    expect(recommendSetup({ pc: roomy, accounts: 30, preference: "most" }).reserveCause).toBeNull();
    expect(recommendSetup({ pc: tight, accounts: 5, preference: "most" }).reserveCause).toBeNull();
  });
});

/**
 * FPS acima do nível quando a memória ou a reserva do Windows limita
 * (16/11/2026, pedido do dono: "não terminar com 21 contas todas super
 * eficientes à toa"). A memória e a confirmada quase não mudam com o FPS
 * (medição de 14/11/2026); a CPU segue o FPS. Então, quando quem para as
 * contas é a memória ou a reserva, o FPS sobe enquanto a CPU (com a folga)
 * cobre as mesmas contas — e a contagem nunca cai.
 */
describe("recommendSetup: FPS goes up when memory, not the CPU, stops more accounts", () => {
  // 64 GB, ~24 GB em outros programas, arquivo gerenciado que cresce até ~116 GB, 12 GB de vídeo.
  const busy = pc({
    logicalThreads: 28,
    ramTotalMb: 65220,
    ramFreeMb: 65220 - 24 * GB,
    commitLimitMb: 69316,
    vramMb: 12282,
    pageFileManaged: true,
    pageFileCurrentMb: 4096,
    pageFileMaxMb: 119_107,
  });
  const light = SETUP_TIERS.find((t) => t.id === "light")!;

  it("Balanced at full memory: 60 FPS, the same count and the same memory per window", () => {
    const plan = recommendSetup({ pc: busy, accounts: 33, preference: "balanced" });
    expect(plan.limitedBy).toBe("memory");
    expect(plan.fits).toBe(true);
    expect(plan.comfortableCapacity).toBe(33);
    expect(plan.tier).toMatchObject({ id: "light", fps: 60, graphicsLevel: 1 });
    // Memória e confirmada as mesmas do nível (FPS não mexe nelas).
    expect(plan.perClient.ramMb).toBe(1094);
    expect(plan.perClient.commitMb).toBe(1911);
    // A CPU acompanha o FPS: mais que a 30 FPS, ainda dentro da folga.
    expect(plan.perClient.cpuThreads).toBeGreaterThan(light.cpuThreads);
    expect(plan.totals.cpuThreads * 1.1).toBeLessThanOrEqual(27);
    expect(plan.cpu.tight).toBe(false);
    // Vídeo curto para 33 (12 GB): a janela fica a do nível.
    expect(plan.tier.window).toEqual(light.window);
  });

  it("more accounts than fit: the same count as the lightest level, at the highest FPS the CPU allows", () => {
    // A CPU é conferida para as contas pedidas (36 a 60 FPS cabem nela; 45 não).
    expect(recommendSetup({ pc: busy, accounts: 45, preference: "balanced" }).tier.fps).toBe(30);
    const plan = recommendSetup({ pc: busy, accounts: 36, preference: "balanced" });
    expect(plan.fits).toBe(false);
    expect(plan.comfortableCapacity).toBe(33);
    expect(plan.limitedBy).toBe("memory");
    expect(plan.tier.fps).toBe(60);
    expect(plan.qualityKept).toBe(true);
  });

  it("Most accounts keeps its step down: one FPS step under what the CPU allows", () => {
    const plan = recommendSetup({ pc: busy, accounts: 33, preference: "most" });
    expect(plan.tier.id).toBe("minimal");
    expect(plan.tier.fps).toBe(30);
  });

  it("never above the preference's own ceiling: the main account's alts stay at 30 FPS", () => {
    const plan = recommendSetup({ pc: busy, accounts: 30, preference: "main" });
    expect(plan.tier.fps).toBeLessThanOrEqual(30);
  });

  it("when the CPU is what stops more accounts, the FPS stays the level's", () => {
    const small = pc({ ramTotalMb: 64 * GB, logicalThreads: 4, vramMb: 12 * GB });
    for (const preference of ["most", "balanced"] as const) {
      const plan = recommendSetup({ pc: small, accounts: 20, preference });
      expect(plan.limitedBy).toBe("cpu");
      const level = SETUP_TIERS.find((t) => t.id === plan.tier.id)!;
      expect(plan.tier.fps).toBe(level.fps);
      expect(plan.qualityKept).toBe(false);
    }
  });

  it("with video memory to spare, the window follows the next level up (no account lost)", () => {
    const bigCard = pc({ ...busy, vramMb: 24 * GB });
    const plan = recommendSetup({ pc: bigCard, accounts: 33, preference: "balanced" });
    expect(plan.fits).toBe(true);
    expect(plan.tier).toMatchObject({ id: "light", fps: 60, graphicsLevel: 1, window: { width: 960, height: 540 } });
    expect(plan.videoShort).toBe(false);
    // As configurações grátis gravam a janela nova.
    expect(freeSetupWrites(plan)).toContainEqual({ section: "General", key: "ClientWindowWidth", value: "960" });
  });

  it("with the memory limit trimming, a higher FPS trims less: it only goes up where the count still fits", () => {
    for (const preference of ["most", "balanced", "main"] as const) {
      for (const accounts of [5, 20, 25, 40, 60, 66, 80]) {
        const plan = recommendSetup({ pc: busy, accounts, preference, memoryLimitRuns: true });
        const usableRam = plan.usableRamMb;
        if (plan.fits) {
          expect(plan.totals.ramMb * 1.1).toBeLessThanOrEqual(usableRam + 1);
          expect(plan.totals.cpuThreads * 1.1).toBeLessThanOrEqual(27 + 1e-9);
        }
      }
    }
    // 25 contas cabem com folga mesmo a 60 FPS (a janela aparada mostra mais).
    expect(recommendSetup({ pc: busy, accounts: 25, preference: "balanced", memoryLimitRuns: true }).tier.fps).toBe(60);
  });

  it("names a limit even when the reserve limit is ignored", () => {
    const plan = recommendSetup({ pc: busy, accounts: 45, preference: "balanced", ignoreCommitLimit: true });
    expect(["memory", "cpu"]).toContain(plan.limitedBy);
  });
});
