/**
 * Easy setup: quantas contas este PC aguenta e com que configurações
 * (docs/features/easy-setup.md). Módulo **puro**: recebe o PC, o número de
 * contas e a preferência, e devolve o plano. Nada aqui lê o PC, grava setting
 * ou toca em conta — quem aplica é a tela (as configurações grátis por
 * `freeSetupWrites`; as PRO pelo módulo PRO, que só existe na build paga).
 *
 * O modelo, em uma frase: o que sobra da RAM, do limite de confirmação (RAM +
 * arquivo de paginação) e da CPU depois da reserva do Windows, dividido pelas
 * contas; escolhe-se o nível mais alto (FPS, gráficos, tamanho da janela) em
 * que todas cabem com 10% de folga. Os números por nível saem da medição de
 * 14/11/2026 (`CLIENT_MEASUREMENT`, um jogo só); se a Session já mediu a
 * memória real das janelas neste PC, a medida vence a do cliente típico.
 */
import { MEMORY_LIMIT_PRESETS_MB } from "./memoryLimit";
type CpuPriority = any; declare const CpuPriority: any;

/** O que `get_pc_specs` devolve (commands/pc_specs.rs). `null` = não deu para ler. */
export interface PcSpecs {
  cpuName: string | null;
  /** Threads lógicas (o que o Gerenciador de Tarefas chama de processadores lógicos). */
  logicalThreads: number;
  ramTotalMb: number | null;
  ramFreeMb: number | null;
  /** Limite de confirmação do Windows **agora**: RAM + o tamanho atual do arquivo de paginação. */
  commitLimitMb: number | null;
  /**
   * O arquivo de paginação é gerenciado pelo Windows (cresce sozinho quando
   * falta)? `false` = tamanho fixo que a pessoa escolheu, ou desligado;
   * `null`/ausente = não deu para ler (o plano trata o tamanho atual como teto).
   */
  pageFileManaged?: boolean | null;
  /** Tamanho atual do arquivo de paginação (MB). */
  pageFileCurrentMb?: number | null;
  /**
   * Até onde ele pode chegar (MB): gerenciado = min(3 × RAM, disco ÷ 8, o que
   * cabe no disco deixando folga); fixo = o máximo configurado; desligado = 0.
   */
  pageFileMaxMb?: number | null;
  /**
   * O disco do arquivo gerenciado: a unidade, o espaço livre, a folga que o
   * cálculo deixa livre e até onde ele iria sem o limite do espaço livre.
   * `null`/ausente = fixo, desligado ou disco não lido.
   */
  pageFileDisk?: { drive: string | null; freeMb: number; keepFreeMb: number; capWithoutDiskMb: number } | null;
  gpuName: string | null;
  /** Memória de vídeo própria da placa; `null` = integrada ou não lida. */
  vramMb: number | null;
}

/** "O máximo de contas" / "equilíbrio" / "qualidade na conta principal": as da build grátis. */
export type StandardPreference = "most" | "balanced" | "main";
/**
 * Mais a "eficiência extrema" (só PRO): o perfil dela mora no módulo PRO
 * (components/easy-setup/easySetupMax.ts), que monta o plano por
 * `buildSetupPlan`.
 */
export type SetupPreference = StandardPreference | "extreme";

export type TierId = "bare" | "lean" | "minimal" | "light" | "balanced" | "comfortable" | "extreme";

export interface WindowSize {
  width: number;
  height: number;
}

/** Um degrau de qualidade das janelas: o que se grava e quanto custa. */
export interface SetupTier {
  id: TierId;
  /** Nível de gráficos do Roblox (1–10). */
  graphicsLevel: number;
  /** Teto de FPS. */
  fps: number;
  window: WindowSize;
  /** Memória de uma janela neste nível, como fração do cliente típico. */
  ramFactor: number;
  /**
   * Memória confirmada ÷ memória do Gerenciador: o que o Windows reserva para
   * a janela (RAM + arquivo de paginação) passa bem do que ela mostra.
   */
  commitRatio: number;
  /** Memória de vídeo de uma janela (MB). */
  vramMb: number;
  /** CPU de uma janela, em threads lógicas. */
  cpuThreads: number;
  /** Piso da memória de uma janela neste nível; sem ele, `EASY_SETUP_MIN_CLIENT_MB`. */
  minClientMb?: number;
  /**
   * Memória do Gerenciador com o teto de memória aparando a janela, como
   * fração da memória sem ele (medição de 14/11/2026). Sem o número, o plano
   * não conta com o corte.
   */
  trimmedRamFactor?: number;
}

/**
 * **A medição (14/11/2026), a única fonte dos números por janela.** PC do dono:
 * i7-14700K (28 threads), 64 GB, RTX 4070 SUPER 12 GB, Roblox 0.747, jogo
 * "99 Nights in the Forest", 4 contas por rodada, 75 s no jogo e média de 20 s.
 * Médias por cliente: `ramMb` = memória do Gerenciador de Tarefas (working set
 * privado), `commitMb` = memória confirmada (o que o Windows reserva em RAM +
 * arquivo de paginação), `cpuPct` = % da CPU do PC inteiro, `vramMb` = memória
 * de vídeo dedicada. **Um jogo só:** outros jogos usam outros números.
 *
 * O que ela ensinou (docs/features/easy-setup.md):
 * - a memória confirmada (~1,9 GB; ~2,2 GB no padrão do Roblox) é o que limita
 *   quantas contas cabem, e nenhuma configuração, FastFlag ou teto de memória
 *   a reduz;
 * - o teto de memória corta a RAM do Gerenciador (~30%), não a confirmada;
 * - o teto de FPS é a grande alavanca de CPU (padrão → 60 FPS nível 1: 3,4×
 *   menos; 1 FPS: 22× menos);
 * - gráficos nível 1 cortam ~32% da memória de vídeo e o "Nuke rendering"
 *   mais ~10%; as FastFlags quase não mexem na RAM.
 */
export const CLIENT_MEASUREMENT = {
  date: "2026-11-14",
  game: "99 Nights in the Forest",
  pcThreads: 28,
  /** Padrão do Roblox: 60 FPS, gráficos automáticos, janela padrão. */
  typical: { ramMb: 1148, commitMb: 2202, cpuPct: 7.43, vramMb: 919 },
  /** 60 FPS, gráficos 1, janela de 520 × 420. */
  level1At60: { ramMb: 1094, commitMb: 1911, cpuPct: 2.17, vramMb: 622 },
  /** O mesmo + FastFlags "More FPS" e "Less video memory". */
  level1At60Fps: { ramMb: 1100, commitMb: 1908, cpuPct: 1.76, vramMb: 608 },
  /** O mesmo + FastFlags "Nuke rendering". */
  level1At60Nuke: { ramMb: 1080, commitMb: 1889, cpuPct: 1.8, vramMb: 562 },
  /** 1 FPS, 320 × 240, "Nuke rendering", EcoQoS, prioridade abaixo do normal. */
  extreme: { ramMb: 1081, commitMb: 1911, cpuPct: 0.33, vramMb: 582 },
  /** 60 FPS, gráficos 1 + teto de memória de 400 MB (média das 4: 2 foram aparadas). */
  level1At60MemoryLimit: { ramMb: 761, commitMb: 1922, cpuPct: 2.16, vramMb: 607 },
  /** Eficiência extrema + teto de memória de 400 MB. */
  extremeMemoryLimit: { ramMb: 731, commitMb: 1919, cpuPct: 0.35, vramMb: 586 },
} as const;

/**
 * Medição em escala, 14/11/2026 à tarde, no PC do dono: 11 contas abertas de
 * uma vez em cada modo, 3 min depois da última entrar (tempo para o teto de
 * memória aparar todas). Memória do Gerenciador (conjunto de trabalho
 * privado) por janela. A de 4 contas acima foi medida cedo demais: o teto
 * ainda não tinha aparado todas (731 MB contra 382 aqui).
 */
export const SCALE_MEASUREMENT = {
  accounts: 11,
  /** "Most accounts": 20 FPS, gráficos 1, 640 × 360, "Nuke rendering". */
  mostAt20: { ramMb: 1021 },
  /** O mesmo + teto de memória de 400 MB. */
  mostAt20MemoryLimit: { ramMb: 522 },
  /** Eficiência extrema + teto de memória de 400 MB (a janela em foco não é aparada). */
  extremeMemoryLimit: { ramMb: 382 },
} as const;

/** O teto de memória com que a medição em escala foi feita: o plano usa o mesmo. */
export const MEASURED_MEMORY_LIMIT_MB = 400;

const M = CLIENT_MEASUREMENT;
const threadsOf = (cpuPct: number) => (cpuPct / 100) * M.pcThreads;
/** CPU de um cliente parado num jogo sem desenhar quase nada (servidor, física, scripts): a medida a 1 FPS. */
const CPU_BASE_THREADS = threadsOf(M.extreme.cpuPct);
/** CPU por quadro por segundo, nível 1: reta entre 1 FPS e 60 FPS medidos. */
const CPU_PER_FPS_THREADS = (threadsOf(M.level1At60.cpuPct) - CPU_BASE_THREADS) / 59;
/** Gráficos nível 1 a um teto de FPS: a reta da medição. */
function level1Cpu(fps: number): number {
  return Math.round((CPU_BASE_THREADS + fps * CPU_PER_FPS_THREADS) * 1000) / 1000;
}
/** Memória do Gerenciador no nível 1, como fração do cliente típico (o tamanho da janela quase não muda). */
const LEVEL1_RAM_FACTOR = Math.round((M.level1At60.ramMb / M.typical.ramMb) * 1000) / 1000;
/** Memória confirmada ÷ memória do Gerenciador. */
const LEVEL1_COMMIT_RATIO = Math.round((M.level1At60.commitMb / M.level1At60.ramMb) * 1000) / 1000;
/**
 * Quanto da memória do Gerenciador sobra com o teto de memória (400 MB)
 * aparando, pelo teto de FPS: quanto menos a janela desenha, menos ela volta a
 * crescer entre uma liberação e outra. Pontos medidos: 1 FPS (11 contas),
 * 20 FPS (11 contas) e 60 FPS (4 contas); entre eles, reta.
 */
const TRIM_POINTS: readonly (readonly [number, number])[] = [
  [1, SCALE_MEASUREMENT.extremeMemoryLimit.ramMb / M.extreme.ramMb],
  [20, SCALE_MEASUREMENT.mostAt20MemoryLimit.ramMb / SCALE_MEASUREMENT.mostAt20.ramMb],
  [60, M.level1At60MemoryLimit.ramMb / M.level1At60.ramMb],
];
export function trimmedFactorAt(fps: number): number {
  const pts = TRIM_POINTS;
  if (fps <= pts[0][0]) return Math.round(pts[0][1] * 1000) / 1000;
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x0, y0] = pts[i - 1];
    if (fps <= x1) return Math.round((y0 + ((fps - x0) / (x1 - x0)) * (y1 - y0)) * 1000) / 1000;
  }
  return Math.round(pts[pts.length - 1][1] * 1000) / 1000;
}
/** A eficiência extrema (1 FPS) com o teto aparando (a do módulo PRO usa esta). */
export const EXTREME_TRIMMED_FACTOR = trimmedFactorAt(1);
const TYPICAL_COMMIT_RATIO = Math.round((M.typical.commitMb / M.typical.ramMb) * 1000) / 1000;

/**
 * Do mais leve ao mais bonito. Os dois primeiros (`bare`, `lean`: FPS de um
 * dígito ou 10, janela mínima) só entram em "Most accounts", e só quando as
 * contas pedidas não cabem no `minimal` (dono, 14/11/2026: quem roda muitas
 * alts sacrifica tudo).
 *
 * Os níveis de gráficos 1 saem da medição (`CLIENT_MEASUREMENT`): a memória
 * quase não muda com FPS e tamanho de janela, a CPU segue a reta do FPS, o
 * vídeo é o medido no nível 1. O `comfortable` usa o padrão do Roblox medido
 * (a conta é de quem joga com qualidade). O `balanced` (nível 3, 30 FPS) é o
 * único **interpolado** entre os dois pontos medidos.
 */
export const SETUP_TIERS: readonly SetupTier[] = [
  { id: "bare", trimmedRamFactor: trimmedFactorAt(5), graphicsLevel: 1, fps: 5, window: { width: 320, height: 240 }, ramFactor: LEVEL1_RAM_FACTOR, commitRatio: LEVEL1_COMMIT_RATIO, vramMb: M.level1At60.vramMb, cpuThreads: level1Cpu(5) },
  { id: "lean", trimmedRamFactor: trimmedFactorAt(10), graphicsLevel: 1, fps: 10, window: { width: 480, height: 270 }, ramFactor: LEVEL1_RAM_FACTOR, commitRatio: LEVEL1_COMMIT_RATIO, vramMb: M.level1At60.vramMb, cpuThreads: level1Cpu(10) },
  { id: "minimal", trimmedRamFactor: trimmedFactorAt(20), graphicsLevel: 1, fps: 20, window: { width: 640, height: 360 }, ramFactor: LEVEL1_RAM_FACTOR, commitRatio: LEVEL1_COMMIT_RATIO, vramMb: M.level1At60.vramMb, cpuThreads: level1Cpu(20) },
  { id: "light", trimmedRamFactor: trimmedFactorAt(30), graphicsLevel: 1, fps: 30, window: { width: 800, height: 450 }, ramFactor: LEVEL1_RAM_FACTOR, commitRatio: LEVEL1_COMMIT_RATIO, vramMb: M.level1At60.vramMb, cpuThreads: level1Cpu(30) },
  { id: "balanced", graphicsLevel: 3, fps: 30, window: { width: 960, height: 540 }, ramFactor: 0.975, commitRatio: 1.83, vramMb: 770, cpuThreads: 0.6 },
  { id: "comfortable", graphicsLevel: 6, fps: 60, window: { width: 1280, height: 720 }, ramFactor: 1, commitRatio: TYPICAL_COMMIT_RATIO, vramMb: M.typical.vramMb, cpuThreads: threadsOf(M.typical.cpuPct) },
];

/** RAM para o Windows e os outros programas. */
export const EASY_SETUP_RESERVE_MB = 3072;
/** Vídeo integrado usa a RAM: reserva-se mais. */
const SHARED_GRAPHICS_RESERVE_MB = 1024;
/** Memória de vídeo que o Windows e a área de trabalho usam. */
const VRAM_RESERVE_MB = 512;
/** Abaixo disto uma janela do Roblox não roda direito, em nenhum nível. */
export const EASY_SETUP_MIN_CLIENT_MB = 700;
/** Um cliente típico (MB de memória privada, a coluna do Gerenciador): a medição de 14/11/2026. */
export const EASY_SETUP_TYPICAL_CLIENT_MB: number = CLIENT_MEASUREMENT.typical.ramMb;
/** Folga: "cabe" quer dizer cabe com 10% sobrando. */
const HEADROOM = 1.1;
/** Abaixo deste FPS a tela avisa: a alt parada vai bem, andando fica travada. */
export const EASY_SETUP_LOW_FPS = 20;
/**
 * A conta principal: o que se separa para ela antes de dividir o resto. É o
 * padrão do Roblox medido (`CLIENT_MEASUREMENT.typical`) com 25% a mais de
 * memória: a medição foi com a conta parada, e quem joga anda e carrega mais
 * do mapa.
 */
const MAIN_RAM_FACTOR = 1.25;
const MAIN_VRAM_MB: number = CLIENT_MEASUREMENT.typical.vramMb;
const MAIN_CPU_THREADS = Math.round(threadsOf(CLIENT_MEASUREMENT.typical.cpuPct) * 100) / 100;
/** O tamanho mínimo de janela do Roblox (windowing.rs); abaixo, a grade precisa da opção de células menores. */
const ROBLOX_MIN_WINDOW: WindowSize = { width: 816, height: 639 };
/** Sem PC lido: o que se supõe. */
const FALLBACK_RAM_MB = 8192;
/** O plano vai até aqui (o seletor também). */
export const EASY_SETUP_MAX_ACCOUNTS = 200;
const MAX_ACCOUNTS = EASY_SETUP_MAX_ACCOUNTS;

export interface MainAccountPlan {
  fps: number;
  graphics: "auto";
  window: WindowSize;
}

/**
 * O que acaba primeiro. `pageFile` = o limite de confirmação do Windows (RAM +
 * o maior tamanho a que o arquivo de paginação pode chegar), conferido sempre
 * que o PC foi lido.
 */
export type LimitingResource = "memory" | "cpu" | "pageFile";

/**
 * Por que o arquivo de paginação é pequeno: `custom` = tamanho fixo que a
 * pessoa escolheu; `off` = desligado; `diskFull` = o Windows o gerencia, mas o
 * disco está quase cheio e ele não tem para onde crescer; `small` = não deu
 * para saber quem o gerencia, e o tamanho atual é pequeno.
 */
export type PageFileTipReason = "custom" | "off" | "diskFull" | "small" | "limit" | "diskSpace";

/**
 * Por que a reserva do Windows acaba onde acaba, quando é ela que limita:
 * `disk` = o arquivo gerenciado não cresce mais por falta de espaço livre na
 * unidade (liberar `freeUpMb` abre ~`moreAccounts` contas a mais); `fixed` = o
 * tamanho fixo configurado no Windows é o limite.
 */
export type ReserveCause =
  | { kind: "disk"; drive: string | null; freeMb: number; freeUpMb: number; moreAccounts: number }
  | { kind: "fixed"; sizeMb: number };

export type WindowsTip =
  | {
      id: "pageFile";
      pageFileMb: number;
      /** `limit` = gerenciado (ou sem saber quem gerencia), e é ele que limita. */
      reason: PageFileTipReason;
      /**
       * Quando é ele que limita: o tamanho fixo (MB, GB inteiros) com que as
       * contas pedidas cabem, com a mesma folga do plano. Só custa disco.
       */
      suggestedMb?: number;
      /** Quantas contas cabem com `suggestedMb` (as pedidas, ou o que a RAM e a CPU deixam). */
      forAccounts?: number;
      /** `diskSpace`: a unidade, o espaço livre, quanto liberar e quantas contas a mais isso dá. */
      drive?: string | null;
      diskFreeMb?: number;
      freeUpMb?: number;
      moreAccounts?: number;
    }
  /** Só informação: o Windows vai crescer o arquivo de `fromMb` até ~`toMb` (usa disco). */
  | { id: "pageFileGrows"; fromMb: number; toMb: number }
  | { id: "closePrograms"; otherProgramsMb: number }
  | { id: "powerMode" };

/** O custo de uma janela (ou de várias somadas). Estimativa a partir da medição. */
export interface ClientCost {
  /** Memória do Gerenciador de Tarefas (working set privado). */
  ramMb: number;
  /** Memória confirmada: o que o Windows reserva (RAM + arquivo de paginação). */
  commitMb: number;
  /** CPU, em threads lógicas. */
  cpuThreads: number;
  /** Memória de vídeo dedicada. */
  vramMb: number;
}

export interface SetupPlan {
  accounts: number;
  preference: SetupPreference;
  /** As contas que levam o nível escolhido (todas, ou todas menos a principal). */
  altAccounts: number;
  /** O nível das alts (de todas, sem conta principal). */
  tier: SetupTier;
  /** A conta principal fora dos cortes; `null` sem principal. */
  main: MainAccountPlan | null;
  /** Memória estimada de uma janela no nível escolhido. */
  perClientMb: number;
  /** Uma janela das alts no nível escolhido: memória, memória confirmada, CPU e vídeo. */
  perClient: ClientCost;
  /** A conta principal, se houver. */
  mainCost: ClientCost | null;
  /** Todas as janelas do plano juntas (a principal incluída). */
  totals: ClientCost;
  /** Threads lógicas do PC (para mostrar a CPU como parte do PC). */
  logicalThreads: number;
  estimate: { source: "measured" | "typical"; clientMb: number };
  /** A RAM do PC (ou os 8 GB supostos, sem leitura). */
  ramTotalMb: number;
  reserveMb: number;
  usableRamMb: number;
  /** A RAM que as janelas do plano usam juntas (a principal incluída). */
  plannedRamMb: number;
  /** RAM por janela: o que sobra dividido pelas contas. */
  budgetMb: number;
  /** Vídeo por janela; `null` sem placa própria. */
  vramBudgetMb: number | null;
  /**
   * As janelas passam da memória de vídeo da placa: abrem, mas o Windows
   * empresta memória do sistema e elas desenham mais devagar.
   */
  videoShort: boolean;
  /** Quantas contas cabem com folga no nível mais leve. */
  comfortableCapacity: number;
  /** As contas pedidas cabem com folga? */
  fits: boolean;
  /** O recurso que acaba primeiro. */
  limitedBy: LimitingResource;
  /** O PC foi lido? Sem leitura, o plano supõe 8 GB e avisa. */
  pcKnown: boolean;
  /** Teto de memória de cada janela (um dos tamanhos da Session); `null` = não vale a pena. */
  memoryLimitMb: number | null;
  /**
   * O teto apara as janelas e o plano conta com isso: a memória por janela
   * (`perClient.ramMb`) é a do Gerenciador com o teto. Só quando o teto roda
   * (`SetupInput.memoryLimitRuns`), fica abaixo do que a janela usa e há
   * medição para o nível.
   */
  memoryLimitTrims: boolean;
  /**
   * O arquivo de paginação como o plano o viu: o tamanho de agora, até onde
   * pode chegar e se o Windows o gerencia (`null` = não deu para saber).
   * `null` = sem leitura (o limite de confirmação não entrou).
   */
  pageFile: PageFileView | null;
  /** Liberar memória das janelas fora de uso. */
  freeBackgroundMemory: boolean;
  /**
   * Prioridade de CPU (peso, nunca teto): a principal alta; as alts no normal,
   * ou baixa só na eficiência extrema (PRO), que a pessoa escolhe sabendo.
   */
  cpu: { main: CpuPriority | null; alts: CpuPriority; tight: boolean };
  /** A janela é menor que o mínimo do Roblox: a grade precisa de células menores. */
  gridSmallWindows: boolean;
  /** Mais de uma conta: Multi Roblox ligado. */
  multiRoblox: boolean;
  /** O que só a pessoa pode mudar no Windows (o app nunca muda). */
  windowsTips: WindowsTip[];
  /** "Ignore the reserve limit" (PRO): o limite de confirmação não entrou na conta. */
  ignoresReserve: boolean;
  /**
   * Com a reserva ignorada, as janelas do plano passam do que o Windows pode
   * reservar (com a folga): quando acabar, ele fecha janelas. A tela avisa.
   */
  pastReserve: boolean;
  /** Quando a reserva limita: o espaço livre do disco ou o tamanho fixo. `null` = nada a dizer. */
  reserveCause: ReserveCause | null;
  /**
   * Quem para as contas é a memória ou a reserva do Windows, a qualidade ficou
   * acima do nível mais leve e descer não abriria conta nenhuma: a tela diz
   * que ela ficou o mais alta possível.
   */
  qualityKept: boolean;
  /**
   * As janelas do plano usam o consumo medido neste PC (PRO): quantas horas de
   * janela e quantas janelas sustentam o número. `null` = o modelo de sempre.
   */
  measuredBasis: { windowHours: number; windows: number } | null;
}

/**
 * O consumo medido **neste PC** para uma configuração (Easy setup › Usage
 * report, PRO; docs/features/usage-report.md): medianas das leituras, com
 * quantas horas de janela e quantas janelas as sustentam. `vramMb` = `null`
 * quando a memória de vídeo não foi lida (fica a do modelo).
 */
export interface MeasuredCost {
  ramMb: number;
  commitMb: number;
  cpuThreads: number;
  vramMb: number | null;
  windowHours: number;
  windows: number;
}

/**
 * Procura o medido para um nível (FPS e gráficos do nível, e se o teto de
 * memória apara). `null` = sem dados suficientes: o plano usa o modelo.
 */
export type MeasuredCostLookup = (query: { fps: number; graphicsLevel: number; trimmed: boolean }) => MeasuredCost | null;

export interface SetupInput {
  pc: PcSpecs;
  accounts: number;
  preference: SetupPreference;
  /** Só na eficiência extrema: há uma conta principal fora dos cortes? (Em "main" sempre há.) */
  withMain?: boolean;
  /** Média medida das janelas neste PC (Session); `null` = nunca mediu. */
  measuredClientMb?: number | null;
  /** Memória das janelas do Roblox abertas agora (para não contar como "outros programas"). */
  runningClientsMb?: number | null;
  /**
   * O teto de memória vai rodar de verdade (build PRO: é ela que aplica e
   * apara). Sem isso o plano não conta com o corte da memória do Gerenciador.
   */
  memoryLimitRuns?: boolean;
  /**
   * "Ignore the reserve limit" (PRO): o limite de confirmação (RAM + arquivo de
   * paginação) não limita o plano; RAM, CPU e vídeo continuam. Quem liga aceita
   * que janelas fechem quando a reserva acabar.
   */
  ignoreCommitLimit?: boolean;
  /**
   * PRO (Usage report): o consumo medido neste PC por configuração. Quando há
   * dados suficientes para um nível, ele vence o modelo da medição de
   * 14/11/2026. Na grátis nunca vem: o plano é o de sempre.
   */
  measuredCosts?: MeasuredCostLookup | null;
}

function validNumber(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function footprint(tier: SetupTier, clientMb: number): number {
  return Math.max(tier.minClientMb ?? EASY_SETUP_MIN_CLIENT_MB, Math.round(clientMb * tier.ramFactor));
}

/**
 * O custo de uma janela do nível, com a memória do cliente típico ou a medida
 * neste PC. `trimmed` = o teto de memória apara a janela: a memória do
 * Gerenciador cai pela fração medida, a reservada (confirmada) não muda.
 * `commitClientMb` = a memória de base para a confirmada (padrão: `clientMb`).
 */
export function tierCost(tier: SetupTier, clientMb: number, opts: { trimmed?: boolean; commitClientMb?: number } = {}): ClientCost {
  const untrimmed = footprint(tier, clientMb);
  const commitBase = footprint(tier, opts.commitClientMb ?? clientMb);
  const ramMb = opts.trimmed && tier.trimmedRamFactor !== undefined ? Math.round(untrimmed * tier.trimmedRamFactor) : untrimmed;
  return { ramMb, commitMb: Math.round(commitBase * tier.commitRatio), cpuThreads: tier.cpuThreads, vramMb: tier.vramMb };
}

/** O teto de memória de uma janela: o menor tamanho da lista da Session ≥ fator × a janela. */
function memoryLimitFor(untrimmedMb: number, factor: number): number {
  return MEMORY_LIMIT_PRESETS_MB.find((mb) => mb >= untrimmedMb * factor) ?? MEMORY_LIMIT_PRESETS_MB[MEMORY_LIMIT_PRESETS_MB.length - 1];
}

/**
 * O que o plano sabe do arquivo de paginação: o tamanho de agora, até onde ele
 * pode chegar e quem o gerencia. Sem leitura do backend (outras plataformas,
 * versão antiga), o tamanho de agora é o teto, como antes.
 */
export interface PageFileView {
  currentMb: number;
  maxMb: number;
  managed: boolean | null;
}

function pageFileView(pc: PcSpecs, ramTotal: number): PageFileView | null {
  if (!validNumber(pc.commitLimitMb)) return null;
  const fromCommit = Math.max(0, (pc.commitLimitMb as number) - ramTotal);
  const currentMb = typeof pc.pageFileCurrentMb === "number" && pc.pageFileCurrentMb >= 0 ? pc.pageFileCurrentMb : fromCommit;
  const managed = typeof pc.pageFileManaged === "boolean" ? pc.pageFileManaged : null;
  const maxRead = typeof pc.pageFileMaxMb === "number" && pc.pageFileMaxMb >= 0 ? pc.pageFileMaxMb : null;
  // Nunca abaixo do que já existe: o limite de agora já vale.
  const maxMb = Math.max(fromCommit, currentMb, maxRead ?? 0);
  return { currentMb, maxMb, managed: maxRead === null ? null : managed };
}

/** O arquivo de paginação é pequeno demais para muitas janelas abaixo disto (metade da RAM, até 8 GB). */
function pageFileTooSmall(mb: number, ramTotal: number): boolean {
  return mb < Math.min(8192, ramTotal / 2);
}
/** Crescimento do arquivo de paginação que vale uma linha de aviso. */
const PAGE_FILE_GROWTH_NOTE_MB = 2048;

/**
 * A margem de segurança do "Find my maximum" (PRO): folga maior na RAM, no
 * vídeo e no limite de confirmação. `null` no perfil = o cálculo de sempre
 * (10%).
 */
export interface PlanSafety {
  /** Folga na RAM, no vídeo e no limite de confirmação (1.2 = 20% sobrando). */
  headroom: number;
}

/** Como o plano é montado para uma preferência. */
export interface PlanProfile {
  /** Do mais leve ao mais bonito. */
  tiers: readonly SetupTier[];
  /** O nível mais bonito que as alts podem ter (índice em `tiers`). */
  ceiling: number;
  /**
   * Um degrau abaixo do que cabe ("Most accounts"), a partir deste índice:
   * abaixo dele (FPS de um dígito) só se desce quando não cabe.
   */
  stepDownFrom: number | null;
  /** Separa a conta principal antes de dividir o resto. */
  withMain: boolean;
  /** Prioridade de CPU das alts (peso, nunca teto). */
  altsCpu: CpuPriority;
  /** Teto de memória: o menor tamanho da lista da Session ≥ fator × a janela. */
  memoryLimitFactor: number;
  /** Teto de memória e liberar memória já com uma conta (não só com 3+). */
  alwaysTrim: boolean;
  safety: PlanSafety | null;
}

const MINIMAL_INDEX = SETUP_TIERS.findIndex((t) => t.id === "minimal");
/** Os níveis de sempre (sem os de FPS de um dígito). */
const STANDARD_TIERS = SETUP_TIERS.slice(MINIMAL_INDEX);

/** O perfil das preferências da build grátis. */
export function standardProfile(preference: StandardPreference): PlanProfile {
  if (preference === "most") {
    return {
      tiers: SETUP_TIERS,
      ceiling: SETUP_TIERS.length - 1,
      stepDownFrom: MINIMAL_INDEX,
      withMain: false,
      altsCpu: "normal",
      memoryLimitFactor: 1.4,
      alwaysTrim: false,
      safety: null,
    };
  }
  const hasMain = preference === "main";
  return {
    tiers: STANDARD_TIERS,
    // Com a principal, as alts param no "balanced": a qualidade vai para quem a pessoa joga.
    ceiling: hasMain ? STANDARD_TIERS.findIndex((t) => t.id === "balanced") : STANDARD_TIERS.length - 1,
    stepDownFrom: null,
    withMain: hasMain,
    altsCpu: "normal",
    memoryLimitFactor: 1.4,
    alwaysTrim: false,
    safety: null,
  };
}

interface Resources {
  ramMb: number;
  /** `null` = sem placa própria (a memória de vídeo sai da RAM, já reservada). */
  vramMb: number | null;
  cpuThreads: number;
  /** Limite de confirmação que sobra; `null` = não se confere (sem leitura). */
  commitMb: number | null;
}

interface Margins {
  /** Folga na RAM, no vídeo e no limite de confirmação. */
  ram: number;
  cpu: number;
}

/**
 * Quantas janelas do nível abrem (memória, limite de confirmação e CPU), o
 * que acaba primeiro, e quantas cabem também na memória de vídeo.
 *
 * A memória de vídeo **não limita** quantas abrem: quando a placa enche, o
 * Windows empresta memória do sistema para ela (memória de GPU compartilhada)
 * e as janelas desenham mais devagar, sem fechar. Contá-la como teto dizia
 * "15 contas" num PC de 64 GB com 12 GB de vídeo (medição de 14/11/2026:
 * ~620 MB de vídeo por janela no nível 1). Ela decide a **qualidade** (o
 * nível escolhido cabe no vídeo quando dá) e vira aviso quando falta.
 */
function capacityOf(cost: ClientCost, res: Resources, m: Margins): { count: number; inVideo: number; limitedBy: LimitingResource } {
  const byRam = Math.floor(Math.max(0, res.ramMb) / (cost.ramMb * m.ram));
  const byVram = res.vramMb === null ? Number.POSITIVE_INFINITY : Math.floor(Math.max(0, res.vramMb) / (cost.vramMb * m.ram));
  const byCpu = Math.floor(Math.max(0, res.cpuThreads) / (cost.cpuThreads * m.cpu));
  const byCommit = res.commitMb === null ? Number.POSITIVE_INFINITY : Math.floor(Math.max(0, res.commitMb) / (cost.commitMb * m.ram));
  const count = Math.min(byRam, byCpu, byCommit);
  const limitedBy: LimitingResource = count === byRam ? "memory" : count === byCommit ? "pageFile" : "cpu";
  return { count, inVideo: Math.min(count, byVram), limitedBy };
}

/** Acima disto (fração da CPU livre) a CPU fica "apertada": a tela sugere o modo de energia. */
const CPU_TIGHT = 0.85;

/**
 * O nível com outro teto de FPS. Memória e confirmada não mudam (medição de
 * 14/11/2026: 1094/1911 MB a 60 FPS, 1081/1911 a 1 FPS); a CPU segue a reta
 * medida do FPS (gráficos 1) ou, acima do nível 1, a parte que depende do FPS
 * cresce na mesma proporção; o corte do teto de memória é o do FPS novo
 * (a 60 FPS a janela volta a crescer mais que a 20).
 */
function withFps(tier: SetupTier, fps: number): SetupTier {
  if (fps === tier.fps) return tier;
  const cpuThreads =
    tier.graphicsLevel <= 1
      ? level1Cpu(fps)
      : Math.round((CPU_BASE_THREADS + (tier.cpuThreads - CPU_BASE_THREADS) * (fps / tier.fps)) * 1000) / 1000;
  return { ...tier, fps, cpuThreads, ...(tier.trimmedRamFactor !== undefined ? { trimmedRamFactor: trimmedFactorAt(fps) } : {}) };
}

/**
 * **Qualidade sem custo** (16/11/2026, pedido do dono: "não terminar com 21
 * contas todas super eficientes à toa"). Os níveis juntam FPS, gráficos e
 * janela; quando quem para as contas é a memória ou a reserva do Windows (não
 * a CPU), o FPS e a janela do nível escolhido não abrem conta nenhuma a mais.
 * Depois de escolher o nível:
 *
 * - **FPS:** sobe, pelos degraus de FPS da própria preferência (nunca acima
 *   do nível mais bonito dela: 60 no *Balanced* e no *Most accounts*, 30 nas
 *   alts do *Quality on my main account*, 1 na eficiência extrema, que é
 *   escolha da pessoa), enquanto as mesmas contas cabem (memória, reserva e
 *   CPU com a folga) e a CPU não fica apertada (85%). *Most accounts* fica um
 *   degrau abaixo do maior que cabe, como na escolha do nível. Com o teto de
 *   memória aparando, a janela a mais FPS mostra mais no Gerenciador: a
 *   conferência usa o corte do FPS novo e a contagem nunca cai.
 * - **Janela:** a do nível de cima, quando a memória de vídeo cobre todas as
 *   janelas (o tamanho não muda o custo na medição).
 *
 * Gráficos ficam os do nível. Quando a CPU limita, nada muda.
 */
function raiseWhereFree(
  tiers: readonly SetupTier[],
  picked: number,
  top: number,
  o: {
    /** Quantas alts têm que continuar cabendo. */
    need: number;
    /** Quantas cabiam na memória de vídeo no nível escolhido. */
    inVideo: number;
    stepDown: boolean;
    limitedBy: LimitingResource;
    altAccounts: number;
    capacity: (tier: SetupTier) => { count: number; inVideo: number };
    cpuLoadOk: (tier: SetupTier) => boolean;
  }
): SetupTier {
  const base = tiers[picked];
  if (o.altAccounts <= 0 || o.limitedBy === "cpu") return base;
  const keeps = (tier: SetupTier) => {
    const cap = o.capacity(tier);
    return cap.count >= o.need && cap.inVideo >= Math.min(o.inVideo, o.need) && o.cpuLoadOk(tier);
  };
  const ceilingFps = Math.max(...tiers.slice(0, top + 1).map((t) => t.fps));
  const ladder = [...new Set(tiers.slice(0, top + 1).map((t) => t.fps))].filter((f) => f >= base.fps && f <= ceilingFps).sort((a, b) => a - b);
  let best = 0;
  for (let i = 1; i < ladder.length && keeps(withFps(base, ladder[i])); i++) best = i;
  if (o.stepDown && best > 0) best -= 1;
  let tier = withFps(base, ladder[best] ?? base.fps);
  if (picked < top) {
    const wider = { ...tier, window: { ...tiers[picked + 1].window } };
    const cap = o.capacity(wider);
    if (cap.count >= o.need && cap.inVideo >= o.need) tier = wider;
  }
  return tier;
}

/** As preferências da build grátis. A eficiência extrema é PRO: `buildSetupPlan` com o perfil dela. */
export function recommendSetup(input: SetupInput & { preference: StandardPreference }): SetupPlan {
  return buildSetupPlan(input, standardProfile(input.preference));
}

/** O plano para `input.accounts` contas com o perfil dado. Puro. */
export function buildSetupPlan(input: SetupInput, profile: PlanProfile): SetupPlan {
  const accounts = Math.min(MAX_ACCOUNTS, Math.max(1, Math.floor(Number.isFinite(input.accounts) ? input.accounts : 1)));
  const { pc, preference } = input;
  const pcKnown = validNumber(pc.ramTotalMb);
  const ramTotal = pcKnown ? (pc.ramTotalMb as number) : FALLBACK_RAM_MB;
  const threads = Math.max(1, Math.floor(pc.logicalThreads || 1));
  const dedicatedVram = validNumber(pc.vramMb) && (pc.vramMb as number) >= 1024 ? (pc.vramMb as number) : null;

  const measured = validNumber(input.measuredClientMb) ? Math.round(input.measuredClientMb as number) : null;
  const clientMb = measured ?? EASY_SETUP_TYPICAL_CLIENT_MB;
  // A memória reservada (confirmada) de uma janela nunca sai abaixo da medição:
  // a média medida neste PC inclui janelas aparadas pelo teto de memória, que
  // mostram pouco no Gerenciador mas reservam o mesmo (medição de 14/11/2026).
  // Antes, 853 MB medidos viravam "1,4 GB reservados" e o dono via 38 contas.
  const commitClientMb = Math.max(clientMb, EASY_SETUP_TYPICAL_CLIENT_MB);

  // O que o Windows e os outros programas usam **agora** (RAM total − livre −
  // as janelas do Roblox já abertas), nunca menos que a reserva fixa: no PC do
  // dono eram ~17 GB em uso parado, e os 3 GB fixos prometiam contas a mais.
  const otherNowMb =
    pcKnown && validNumber(pc.ramFreeMb)
      ? Math.max(0, ramTotal - (pc.ramFreeMb as number) - (validNumber(input.runningClientsMb) ? (input.runningClientsMb as number) : 0))
      : 0;
  const reserveMb = Math.max(EASY_SETUP_RESERVE_MB, otherNowMb) + (dedicatedVram === null ? SHARED_GRAPHICS_RESERVE_MB : 0);
  const usableRamMb = Math.max(0, ramTotal - reserveMb);
  const usableVram = dedicatedVram === null ? null : Math.max(0, dedicatedVram - VRAM_RESERVE_MB);
  // Uma thread fica para o Windows (e para o próprio MultiAlt).
  const usableCpu = Math.max(1, threads - 1);

  const safety = profile.safety;
  const margins: Margins = { ram: safety?.headroom ?? HEADROOM, cpu: HEADROOM };
  // O teto do limite de confirmação: a RAM + o maior tamanho a que o arquivo
  // de paginação pode chegar. Gerenciado pelo Windows, ele cresce sozinho
  // (até 3 × a RAM, limitado pelo disco), e quem acaba é a memória física;
  // fixo (ou sem leitura), o tamanho configurado/atual é o teto. Cada janela
  // reserva ~1,9 GB e mostra ~1,1 GB no Gerenciador (medição de 14/11/2026).
  // A reserva do Windows sai dele também.
  const pageFile = pcKnown ? pageFileView(pc, ramTotal) : null;
  const commitLimit = pageFile === null ? null : ramTotal + pageFile.maxMb;
  const usableCommit = commitLimit === null ? null : Math.max(0, commitLimit - reserveMb);
  // "Ignore the reserve limit" (PRO): a reserva sai da conta de quantas cabem,
  // mas continua calculada para o aviso e para o tamanho de arquivo sugerido.
  const ignoresReserve = input.ignoreCommitLimit === true;

  // O teto de memória apara as janelas (só quando roda, fica abaixo do que a
  // janela usa e há medição do corte para o nível). Com a média medida neste
  // PC, ela já traz o efeito do teto: o corte não entra de novo.
  const trimsAt = (tier: SetupTier, accountsCount: number): boolean => {
    if (input.memoryLimitRuns !== true || tier.trimmedRamFactor === undefined) return false;
    // "Find my maximum" (com margem) conta muitas contas: o teto entra.
    if (!(accountsCount >= 3 || profile.alwaysTrim || profile.safety !== null)) return false;
    // O teto que o plano grava nos níveis 1 é o medido (400 MB): apara sempre que a janela passa dele.
    return MEASURED_MEMORY_LIMIT_MB < footprint(tier, clientMb);
  };
  // PRO: o medido neste PC para o nível, quando há dados suficientes.
  const measuredOf = (tier: SetupTier, accountsCount: number): MeasuredCost | null =>
    input.measuredCosts?.({ fps: tier.fps, graphicsLevel: tier.graphicsLevel, trimmed: trimsAt(tier, accountsCount) }) ?? null;
  const costOf = (tier: SetupTier, accountsCount: number): ClientCost => {
    const model = tierCost(tier, clientMb, { trimmed: trimsAt(tier, accountsCount), commitClientMb });
    const measuredCost = measuredOf(tier, accountsCount);
    if (!measuredCost) return model;
    return {
      ramMb: Math.round(measuredCost.ramMb),
      commitMb: Math.round(measuredCost.commitMb),
      cpuThreads: Math.round(measuredCost.cpuThreads * 1000) / 1000,
      vramMb: measuredCost.vramMb === null ? model.vramMb : Math.round(measuredCost.vramMb),
    };
  };

  const hasMain = profile.withMain;
  const mainRamMb = Math.max(EASY_SETUP_MIN_CLIENT_MB, Math.round(clientMb * MAIN_RAM_FACTOR));
  const mainCost: ClientCost | null = hasMain
    ? { ramMb: mainRamMb, commitMb: Math.round(mainRamMb * TYPICAL_COMMIT_RATIO), cpuThreads: MAIN_CPU_THREADS, vramMb: MAIN_VRAM_MB }
    : null;
  const altAccounts = hasMain ? accounts - 1 : accounts;

  // O limite de confirmação que sobra para as alts depois da principal.
  const altCommitMb = usableCommit === null ? null : usableCommit - (mainCost?.commitMb ?? 0);
  // O que sobra para as alts depois de separar a principal.
  const altResources: Resources = hasMain
    ? {
        ramMb: usableRamMb - mainRamMb,
        vramMb: usableVram === null ? null : usableVram - MAIN_VRAM_MB,
        cpuThreads: usableCpu - MAIN_CPU_THREADS,
        commitMb: ignoresReserve ? null : altCommitMb,
      }
    : { ramMb: usableRamMb, vramMb: usableVram, cpuThreads: usableCpu, commitMb: ignoresReserve ? null : altCommitMb };

  // O nível mais alto em que todas abrem com folga e cabem na memória de vídeo
  // tanto quanto no nível mais leve (quando nem nele cabem, o vídeo não
  // decide: vira aviso).
  const tiers = profile.tiers;
  const top = Math.min(profile.ceiling, tiers.length - 1);
  const caps = tiers.map((tier) => capacityOf(costOf(tier, accounts), altResources, margins));
  const videoGoal = Math.min(altAccounts, caps[0].inVideo);
  let picked = -1;
  for (let i = top; i >= 0; i--) {
    if (altAccounts <= 0 || (caps[i].count >= altAccounts && caps[i].inVideo >= videoGoal)) {
      picked = i;
      break;
    }
  }
  const anyFits = picked >= 0;
  // "O máximo de contas": um degrau abaixo do que cabe, para sobrar espaço —
  // mas não para os níveis de FPS de um dígito (esses só quando não cabe).
  if (anyFits && profile.stepDownFrom !== null && picked > profile.stepDownFrom) picked -= 1;
  // Nenhum nível cabe: o mais bonito entre os que abrem o máximo possível, em
  // toda preferência. Qualidade nunca cai sem comprar conta (16/11/2026): com
  // a reserva do Windows ou a memória acabando, todo nível 1 abre o mesmo
  // tanto (medição de 14/11/2026: FPS e janela quase não mexem nelas) e
  // "Most accounts" caía à toa para 5 FPS e 320 × 240. Quando a CPU limita, os
  // níveis de FPS de um dígito abrem mais e continuam sendo escolhidos.
  if (!anyFits) {
    const best = Math.max(...caps.slice(0, top + 1).map((c) => c.count));
    const reaching = caps.slice(0, top + 1).filter((c) => c.count >= best);
    const bestVideo = Math.max(...reaching.map((c) => c.inVideo));
    picked = 0;
    for (let i = top; i >= 0; i--) {
      if (caps[i].count >= best && caps[i].inVideo >= bestVideo) {
        picked = i;
        break;
      }
    }
  }
  const altCapacity = caps[0];
  const tier = raiseWhereFree(tiers, picked, top, {
    need: anyFits ? altAccounts : caps[picked].count,
    inVideo: caps[picked].inVideo,
    stepDown: anyFits && profile.stepDownFrom !== null,
    limitedBy: altCapacity.limitedBy,
    altAccounts,
    capacity: (t) => capacityOf(costOf(t, accounts), altResources, margins),
    cpuLoadOk: (t) => altAccounts * costOf(t, accounts).cpuThreads + (hasMain ? MAIN_CPU_THREADS : 0) <= usableCpu * CPU_TIGHT,
  });
  // A qualidade ficou acima do nível mais leve e descer não abriria conta
  // nenhuma: quem para as contas é a memória ou a reserva do Windows, não a
  // CPU. A tela diz isso numa linha.
  const qualityKept =
    altAccounts > 0 &&
    altCapacity.limitedBy !== "cpu" &&
    (tier.fps > tiers[0].fps || tier.graphicsLevel > tiers[0].graphicsLevel) &&
    capacityOf(costOf(tier, accounts), altResources, margins).count >= altCapacity.count;
  // Com a margem de segurança, a principal também precisa caber (num PC
  // minúsculo o que sobra para as alts fica negativo).
  const mainFits = !hasMain || safety === null || altResources.ramMb >= 0;
  const comfortableCapacity = mainFits ? Math.max(safety === null ? 1 : 0, altCapacity.count + (hasMain ? 1 : 0)) : 0;
  const fits = accounts <= comfortableCapacity && (altAccounts <= 0 || caps[picked].count >= altAccounts);

  const perClient = costOf(tier, accounts);
  const perClientMb = perClient.ramMb;
  const memoryLimitTrims = trimsAt(tier, accounts);
  const sum = (pick: (c: ClientCost) => number) => altAccounts * pick(perClient) + (mainCost ? pick(mainCost) : 0);
  const totals: ClientCost = {
    ramMb: sum((c) => c.ramMb),
    commitMb: sum((c) => c.commitMb),
    cpuThreads: Math.round(sum((c) => c.cpuThreads) * 1000) / 1000,
    vramMb: sum((c) => c.vramMb),
  };
  const budgetMb = Math.floor(usableRamMb / accounts);
  const vramBudgetMb = usableVram === null ? null : Math.floor(usableVram / accounts);
  // Mais vídeo do que a placa tem: abre, mas desenha mais devagar (aviso).
  const videoShort = usableVram !== null && totals.vramMb > usableVram;

  const trim = accounts >= 3 || profile.alwaysTrim || (safety !== null && accounts >= 3);
  // O teto sai da memória da janela **sem** o corte (o corte é efeito dele).
  const memoryLimitMb = trim
    ? tier.trimmedRamFactor !== undefined && input.memoryLimitRuns === true
      ? MEASURED_MEMORY_LIMIT_MB
      : memoryLimitFor(footprint(tier, clientMb), profile.memoryLimitFactor)
    : null;

  const cpuLoad = altAccounts * perClient.cpuThreads + (hasMain ? MAIN_CPU_THREADS : 0);
  const basis = altAccounts > 0 ? measuredOf(tier, accounts) : null;
  const cpuTight = cpuLoad > usableCpu * CPU_TIGHT;

  // A reserva de verdade (mesmo ignorada na conta): quantas o nível mais leve
  // abre com ela e sem ela. É daqui que saem o aviso, a causa e o tamanho.
  const lightest = costOf(tiers[0], accounts);
  const withReserve = capacityOf(lightest, { ...altResources, commitMb: altCommitMb }, margins);
  const withoutReserve = capacityOf(lightest, { ...altResources, commitMb: null }, margins).count;
  const reserveLimits = altCommitMb !== null && withReserve.limitedBy === "pageFile";
  const pastReserve = ignoresReserve && usableCommit !== null && totals.commitMb * margins.ram > usableCommit;
  const commitPerAlt = lightest.commitMb * margins.ram;
  const mainCommit = mainCost?.commitMb ?? 0;
  /** O arquivo de paginação com que `alts` contas cabem (MB, sem arredondar). */
  const pageFileFor = (alts: number) => alts * commitPerAlt + mainCommit + reserveMb - ramTotal;
  /** Quantas alts cabem com o arquivo de paginação deste tamanho. */
  const altsWith = (pageFileMb: number) => Math.max(0, Math.floor((ramTotal + pageFileMb - reserveMb - mainCommit) / commitPerAlt));
  // As contas que valem a pena: as pedidas (ou, no "Find my maximum", o que a
  // RAM e a CPU deixam), nunca mais do que a RAM e a CPU deixam.
  const wantedAlts = safety === null ? Math.min(altAccounts, withoutReserve) : withoutReserve;
  const reserveShort = reserveLimits && wantedAlts > withReserve.count;

  let reserveCause: ReserveCause | null = null;
  let diskTip: WindowsTip | null = null;
  if (pageFile !== null && reserveShort) {
    const disk = pc.pageFileDisk;
    if (pageFile.managed === true && disk && pageFile.maxMb < disk.capWithoutDiskMb) {
      // Gerenciado, e quem o segura é o espaço livre da unidade: liberar mais
      // deixa ele crescer até o teto do próprio Windows.
      const targetMb = Math.min(pageFileFor(wantedAlts), disk.capWithoutDiskMb);
      const freeUpMb = Math.ceil(Math.max(0, targetMb - pageFile.maxMb) / 1024) * 1024;
      const grown = Math.min(disk.capWithoutDiskMb, pageFile.maxMb + freeUpMb);
      const moreAccounts = Math.min(wantedAlts, altsWith(grown)) - withReserve.count;
      if (freeUpMb > 0 && moreAccounts > 0) {
        reserveCause = { kind: "disk", drive: disk.drive, freeMb: disk.freeMb, freeUpMb, moreAccounts };
        diskTip = { id: "pageFile", pageFileMb: pageFile.maxMb, reason: "diskSpace", drive: disk.drive, diskFreeMb: disk.freeMb, freeUpMb, moreAccounts };
      }
    } else if (pageFile.managed === false && pageFile.maxMb >= 1) {
      reserveCause = { kind: "fixed", sizeMb: pageFile.maxMb };
    }
  }
  // O tamanho fixo que caberia as contas pedidas (modo número, 2+ contas; o
  // disco cheio pede espaço, não tamanho). Arredondado para GB inteiros, até
  // 3 × a RAM; nunca abaixo do que o arquivo já pode chegar.
  let suggestion: { sizeMb: number; accounts: number } | null = null;
  if (pageFile !== null && reserveShort && safety === null && diskTip === null) {
    const capMb = Math.floor(Math.max(4096, ramTotal * 3) / 1024) * 1024;
    const sizeMb = Math.min(capMb, Math.ceil(pageFileFor(wantedAlts) / 1024) * 1024);
    const alts = Math.min(wantedAlts, altsWith(sizeMb));
    const forAccounts = alts + (hasMain ? 1 : 0);
    if (sizeMb > pageFile.maxMb && alts > withReserve.count && forAccounts >= 2) suggestion = { sizeMb, accounts: forAccounts };
  }

  const windowsTips: WindowsTip[] = [];
  if (pageFile !== null) {
    // "Deixe o Windows gerenciar" só quando ele não gerencia; gerenciado e
    // pequeno = o disco está cheio. Pequeno, ou é ele que acaba primeiro
    // (o porquê do número manda olhar aqui embaixo).
    const pageFileLimits = reserveLimits;
    if (diskTip !== null) {
      windowsTips.push(diskTip);
    } else if (pageFile.managed === true) {
      // "O disco está quase cheio" só quando o arquivo não chega nem ao tamanho
      // da RAM: gerenciado e maior que ela, quem o segura é o teto do próprio
      // Windows (disco ÷ 8, 3 × a RAM), não falta de espaço — o caso do dono
      // (119 GB de 1 TB, com 215 GB livres), que limita pela reserva com o teto
      // de memória aparando e não tem o que liberar no disco.
      if ((pageFileLimits && pageFile.maxMb < ramTotal) || pageFileTooSmall(pageFile.maxMb, ramTotal))
        windowsTips.push({ id: "pageFile", pageFileMb: pageFile.maxMb, reason: "diskFull" });
    } else if (pageFile.managed === false) {
      if (pageFileLimits || pageFileTooSmall(pageFile.maxMb, ramTotal))
        windowsTips.push({ id: "pageFile", pageFileMb: pageFile.maxMb, reason: pageFile.maxMb < 1 ? "off" : "custom" });
    } else if (pageFileTooSmall(pageFile.currentMb, ramTotal)) {
      windowsTips.push({ id: "pageFile", pageFileMb: pageFile.currentMb, reason: "small" });
    }
    // É ele que limita as contas pedidas: o tamanho fixo que as cabe, na
    // mesma linha (ou numa nova, quando o motivo não pedia uma).
    if (suggestion !== null) {
      const existing = windowsTips.find((tip) => tip.id === "pageFile");
      if (existing?.id === "pageFile") {
        existing.suggestedMb = suggestion.sizeMb;
        existing.forAccounts = suggestion.accounts;
      } else {
        const reason: PageFileTipReason =
          pageFile.managed === false ? (pageFile.maxMb < 1 ? "off" : "custom") : pageFile.managed === true && pageFile.maxMb < ramTotal ? "diskFull" : "limit";
        windowsTips.push({ id: "pageFile", pageFileMb: pageFile.maxMb, reason, suggestedMb: suggestion.sizeMb, forAccounts: suggestion.accounts });
      }
    }
    // O quanto ele cresce para o plano: o que as janelas reservam passa da RAM
    // e vai para o disco. Só informação (o Windows faz sozinho).
    if (pageFile.managed !== null) {
      const neededMb = totals.commitMb + reserveMb - ramTotal;
      const toMb = Math.min(pageFile.maxMb, neededMb);
      if (toMb - pageFile.currentMb >= PAGE_FILE_GROWTH_NOTE_MB) windowsTips.push({ id: "pageFileGrows", fromMb: pageFile.currentMb, toMb });
    }
  }
  if (validNumber(pc.ramFreeMb) && pcKnown) {
    const robloxNow = validNumber(input.runningClientsMb) ? (input.runningClientsMb as number) : 0;
    const otherProgramsMb = Math.max(0, ramTotal - (pc.ramFreeMb as number) - robloxNow);
    // Contra a reserva fixa, não a de agora: a reserva já é o que eles usam
    // (nunca passaria dela), e fechar o que sobra acima dos 3 GB abre contas.
    if (otherProgramsMb > EASY_SETUP_RESERVE_MB + 1024) windowsTips.push({ id: "closePrograms", otherProgramsMb });
  }
  if (accounts >= 6 || cpuTight) windowsTips.push({ id: "powerMode" });

  return {
    accounts,
    preference,
    altAccounts,
    tier,
    main: hasMain ? { fps: 60, graphics: "auto", window: { width: 1280, height: 720 } } : null,
    perClientMb,
    perClient,
    mainCost,
    totals,
    logicalThreads: threads,
    estimate: { source: measured === null ? "typical" : "measured", clientMb },
    ramTotalMb: ramTotal,
    reserveMb,
    usableRamMb,
    plannedRamMb: totals.ramMb,
    budgetMb,
    vramBudgetMb,
    videoShort,
    comfortableCapacity,
    fits,
    limitedBy: altCapacity.limitedBy,
    pcKnown,
    memoryLimitMb,
    memoryLimitTrims,
    pageFile,
    freeBackgroundMemory: trim,
    // Peso, nunca teto: com CPU sobrando ninguém desacelera, e as alts não
    // "teleportam" para os outros jogadores (docs/features/performance.md).
    cpu: { main: hasMain ? "high" : null, alts: profile.altsCpu, tight: cpuTight },
    gridSmallWindows: tier.window.width < ROBLOX_MIN_WINDOW.width || tier.window.height < ROBLOX_MIN_WINDOW.height,
    multiRoblox: accounts > 1,
    windowsTips,
    ignoresReserve,
    pastReserve,
    reserveCause,
    qualityKept,
    measuredBasis: basis ? { windowHours: basis.windowHours, windows: basis.windows } : null,
  };
}

/**
 * Nome curto de CPU/placa: sem (R), (TM), "CPU @ 3.30GHz" nem "8-Core
 * Processor" — o que a pessoa reconhece ("Intel Core i5-4590").
 */
export function prettyHardwareName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const name = raw
    .replace(/\((R|TM|tm|C)\)|®|™/g, "")
    .replace(/\s+CPU\b/gi, "")
    .replace(/\s*@\s*[\d.]+\s*GHz/gi, "")
    .replace(/\s+\d+-Core Processor$/i, "")
    .replace(/\s+Processor$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return name || null;
}

/** O limite de FPS que o menu do próprio Roblox oferece (30 é o menor). */
export function menuFrameRate(fps: number): number {
  const options = [30, 60, 120, 144, 240];
  let best = options[0];
  for (const option of options) if (option <= fps) best = option;
  return best;
}

/** Uma escrita de setting do INI (`update_setting`). */
export interface SettingWrite {
  section: string;
  key: string;
  value: string;
}

/**
 * As configurações **grátis** do MultiAlt que o plano muda: tamanho da janela
 * (perfil Normal), a grade e o Multi Roblox. É o que a build grátis aplica.
 * Nada de PRO, de conta ou de senha.
 */
export function freeSetupWrites(plan: SetupPlan): SettingWrite[] {
  const writes: SettingWrite[] = [
    { section: "General", key: "OverrideClientWindowSize", value: "true" },
    { section: "General", key: "ClientWindowWidth", value: String(plan.tier.window.width) },
    { section: "General", key: "ClientWindowHeight", value: String(plan.tier.window.height) },
    { section: "General", key: "AutoArrangeGrid", value: "true" },
  ];
  if (plan.gridSmallWindows) writes.push({ section: "General", key: "GridAllowSmallWindows", value: "true" });
  if (plan.multiRoblox) writes.push({ section: "General", key: "EnableMultiRbx", value: "true" });
  return writes;
}
