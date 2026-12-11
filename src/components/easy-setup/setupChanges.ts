/**
 * As linhas do resultado do Easy setup: o que muda, para quanto e por quê, em
 * linguagem simples. Só texto (a tradução vem pelo `t` de quem chama, e os
 * literais ficam aqui para o `extract-keys` achar). Quem grava é só o módulo
 * PRO: a build grátis não aplica nada (14/11/2026), só mostra.
 */
import type { TOptions } from "i18next";
import { formatMemoryMb } from "../../utils/memoryLimit";
import type { SetupPlan } from "../../utils/easySetup";
import type { ProFeatureCode } from "../../pro/catalog";

type Translate = (text: string, options?: TOptions) => string;

export interface SetupChange {
  id: string;
  title: string;
  /** O valor novo, curto ("800 × 450", "30 FPS"). */
  value: string;
  /** Por quê, numa frase. */
  why: string;
  /** Onde a pessoa muda isso à mão (a grátis não aplica nada sozinha). */
  where?: string;
  /** Linha de uma função PRO: leva o selo sempre, com ou sem licença (regra de 14/11/2026). */
  proFeature?: ProFeatureCode;
  /** A função PRO não vale agora (sem licença ativa): aparece travada e nada é gravado. */
  proLocked?: boolean;
}

function size(w: number, h: number): string {
  return `${w} × ${h}`;
}

/** As configurações grátis do MultiAlt que o plano muda (o PRO as aplica junto do resto). */
export function multiAltFreeChanges(plan: SetupPlan, t: Translate): SetupChange[] {
  const { width, height } = plan.tier.window;
  const rows: SetupChange[] = [
    {
      id: "window",
      title: t("Window size"),
      value: size(width, height),
      why: t("Smaller windows fit side by side and draw fewer pixels. Memory and video memory barely change with the size."),
    },
    {
      id: "grid",
      title: t("Arrange new windows in a grid"),
      value: plan.gridSmallWindows ? t("On, smaller cells allowed") : t("On"),
      why: plan.gridSmallWindows
        ? t("Each window gets its own spot on the screen. {{size}} is under Roblox's minimum window, so the grid may use smaller cells.", {
            size: size(width, height),
          })
        : t("Each window gets its own spot on the screen, so none hides behind another."),
    },
  ];
  if (plan.multiRoblox) {
    rows.push({
      id: "multiRoblox",
      title: t("Multi Roblox"),
      value: t("On"),
      why: t("Lets more than one Roblox window run at the same time."),
    });
  }
  return rows;
}

/**
 * Build grátis: o que a pessoa ajusta **à mão** no MultiAlt, e onde (regra do
 * dono de 14/11/2026: o Easy setup da grátis não aplica nada sozinho). Janela,
 * grade e Multi Roblox, mais o teto de FPS e a qualidade gráfica do perfil de
 * otimização — grátis, vieram do projeto original.
 */
export function manualMultiAltChanges(plan: SetupPlan, t: Translate): SetupChange[] {
  const where: Record<string, string> = {
    window: t("Window management › Window size"),
    grid: t("Window management › Grid"),
    multiRoblox: t("Settings › Launch › Multi Roblox"),
  };
  const rows: SetupChange[] = multiAltFreeChanges(plan, t).map((row) => ({ ...row, where: where[row.id] }));
  rows.push(
    {
      id: "fps",
      title: t("Frame rate cap"),
      value: t("{{fps}} FPS", { fps: plan.tier.fps }),
      why: t("The biggest processor saving: fewer frames, less CPU. Alts standing in a game don't need more."),
      where: t("Settings › Optimization › Unlock FPS and Max FPS"),
    },
    {
      id: "graphics",
      title: t("Graphics quality"),
      value: t("Level {{level}} of 10", { level: plan.tier.graphicsLevel }),
      why: t("Level 1 needs about a third less video memory than Roblox's automatic quality. Memory barely changes."),
      where: t("Settings › Optimization › Set the graphics level"),
    }
  );
  return rows;
}

/**
 * O que só o PRO faz: na grátis, a lista aparece com os valores borrados
 * (regra C do dono: dá para ver que existe, não para copiar à mão). Sem o FPS
 * e os gráficos, que a grátis ajusta à mão (`manualMultiAltChanges`), e com a
 * linha das FastFlags de desempenho, que a grátis não lista uma a uma.
 */
export function proOnlyChangesForFree(plan: SetupPlan, t: Translate, lang: string): SetupChange[] {
  return [
    ...proChanges(plan, t, lang, null).filter((row) => row.id !== "fps" && row.id !== "graphics"),
    {
      id: "fastFlags",
      title: t("Performance FastFlags"),
      // Mascarado e borrado na tela: o número de FastFlags depende do plano e
      // o cálculo é do pedaço PRO (easySetupMax.ts).
      value: t("Picked for this PC"),
      why: t("A small extra: lighter graphics settings Roblox reads at launch, picked for this PC."),
    },
  ];
}

/** O que só o PRO aplica sozinho (a grátis mostra a lista com o botão travado). */
export function proChanges(plan: SetupPlan, t: Translate, lang: string, mainName: string | null): SetupChange[] {
  const main = plan.main ? (mainName ?? t("your main account")) : null;
  const rows: SetupChange[] = [
    {
      id: "fps",
      title: t("Frame rate cap"),
      value: t("{{fps}} FPS", { fps: plan.tier.fps }),
      why: main
        ? t("The biggest processor saving: fewer frames, less CPU. Alts standing in a game don't need more. {{name}} is left out.", { name: main })
        : t("The biggest processor saving: fewer frames, less CPU. Alts standing in a game don't need more."),
    },
    {
      id: "graphics",
      title: t("Graphics quality"),
      value: t("Level {{level}} of 10", { level: plan.tier.graphicsLevel }),
      why: t("Level 1 needs about a third less video memory than Roblox's automatic quality. Memory barely changes. Set before each launch, no Roblox menu needed."),
    },
  ];
  if (plan.memoryLimitMb !== null) {
    rows.push({
      id: "memoryLimit",
      title: t("Memory limit per window"),
      value: formatMemoryMb(plan.memoryLimitMb, lang),
      why: main
        ? t("A window that grows past this gives memory back to Windows first, so Task Manager shows less. What Windows sets aside for it stays the same. MultiAlt never closes it for this. {{name}} has no limit.", { name: main })
        : t("A window that grows past this gives memory back to Windows first, so Task Manager shows less. What Windows sets aside for it stays the same. MultiAlt never closes it for this."),
    });
  }
  if (plan.freeBackgroundMemory) {
    rows.push({
      id: "freeBackground",
      title: t("Free memory from the windows you're not using"),
      value: t("On"),
      why: t("The windows you're not looking at give unused memory back. They keep running normally."),
    });
  }
  if (plan.main && main) {
    rows.push(
      {
        id: "cpuMain",
        title: t("CPU priority"),
        value: t("{{name}}: high", { name: main }),
        why: t("When the PC runs out of CPU, your main account gets it first. With CPU to spare, nobody slows down, and the alts are never limited."),
      },
      {
        id: "mainQuality",
        title: t("{{name}} keeps its quality", { name: main }),
        value: t("{{fps}} FPS, automatic graphics, {{size}}", {
          fps: plan.main.fps,
          size: size(plan.main.window.width, plan.main.window.height),
        }),
        why: t("Your main account is left out of every cut above."),
      }
    );
  }
  return rows;
}

/** "C:" — ou "its drive" quando o backend não soube a letra. */
export function driveLabel(drive: string | null, t: Translate): string {
  return drive ? `${drive}:` : t("its drive");
}

/** "Free about 13 GB on C: for about 7 more accounts." */
export function freeUpSentence(drive: string, freeUpMb: number, moreAccounts: number, t: Translate, lang: string): string {
  const size = formatMemoryMb(freeUpMb, lang);
  return moreAccounts === 1
    ? t("Free about {{size}} on {{drive}} for about 1 more account.", { size, drive })
    : t("Free about {{size}} on {{drive}} for about {{count}} more accounts.", { size, drive, count: moreAccounts });
}

/** O que só a pessoa muda no Windows. O MultiAlt nunca mexe nisto. */
export function windowsChanges(plan: SetupPlan, t: Translate, lang: string): SetupChange[] {
  return plan.windowsTips.map((tip): SetupChange => {
    switch (tip.id) {
      case "pageFile":
        // O espaço livre da unidade segura o arquivo gerenciado (16/11/2026):
        // a unidade, quanto está livre e quantas contas liberar mais dá.
        if (tip.reason === "diskSpace" && tip.freeUpMb !== undefined && tip.moreAccounts !== undefined) {
          const drive = driveLabel(tip.drive ?? null, t);
          return {
            id: "pageFile",
            title: t("Page file"),
            value: t("{{size}} free on {{drive}}", { size: formatMemoryMb(tip.diskFreeMb ?? 0, lang), drive }),
            why: `${t("Windows manages its size, but it only grows into free space on {{drive}}. Settings › System › Storage.", { drive })} ${freeUpSentence(drive, tip.freeUpMb, tip.moreAccounts, t, lang)}`,
          };
        }
        // É ele que limita: o tamanho fixo que cabe as contas pedidas.
        if (tip.suggestedMb !== undefined && tip.forAccounts !== undefined) {
          const size = formatMemoryMb(tip.suggestedMb, lang);
          const before =
            tip.reason === "custom"
              ? `${t("The fixed size set in Windows is the limit.")} `
              : tip.reason === "off"
                ? `${t("The page file is off, and that is the limit.")} `
                : "";
          const after = tip.reason === "diskFull" ? ` ${t("Its drive is nearly full, so free up that much space there first: Settings › System › Storage.")}` : "";
          return {
            id: "pageFile",
            title: t("Page file"),
            value: t("Set to {{size}}", { size }),
            why: `${before}${t("Set a custom size of {{size}} (initial and maximum) for {{count}} accounts: System › About › Advanced system settings › Performance › Advanced › Virtual memory. It only costs disk space: Windows sets it aside, but most of it is never written to.", { size, count: tip.forAccounts })}${after}`,
          };
        }
        // Gerenciado pelo Windows e pequeno: o disco está cheio. Nunca "deixe
        // o Windows gerenciar" para quem já deixa (o caso do dono, 14/11/2026).
        if (tip.reason === "diskFull") {
          return {
            id: "pageFile",
            title: t("Page file"),
            value: t("Can grow to {{size}}", { size: formatMemoryMb(tip.pageFileMb, lang) }),
            why: t("Windows manages its size, but the drive it's on is nearly full, so it can't grow much. Free up space on that drive: Settings › System › Storage."),
          };
        }
        return {
          id: "pageFile",
          title: t("Page file"),
          value: tip.pageFileMb < 512 ? t("Off or very small") : t("{{size}} now", { size: formatMemoryMb(tip.pageFileMb, lang) }),
          why: t("Let Windows manage its size: System › About › Advanced system settings › Performance › Advanced › Virtual memory. Without room there, Roblox windows close when memory runs out."),
        };
      case "pageFileGrows":
        return {
          id: "pageFileGrows",
          title: t("Page file"),
          value: t("Grows to about {{size}}", { size: formatMemoryMb(Math.round(tip.toMb / 1024) * 1024, lang) }),
          why: t("Nothing to change: Windows grows it by itself as the windows open, using disk space. With this much set aside, a window that sat idle may take a moment to respond when you switch to it."),
        };
      case "closePrograms":
        return {
          id: "closePrograms",
          title: t("Heavy programs"),
          value: t("{{size}} in use", { size: formatMemoryMb(tip.otherProgramsMb, lang) }),
          why: t("Browsers, Discord and other programs are using this much memory right now. Close what you don't need before opening many accounts."),
        };
      case "powerMode":
        return {
          id: "powerMode",
          title: t("Power mode"),
          value: t("Best performance"),
          why: t("Settings › System › Power & battery. On a laptop, keep it plugged in."),
        };
    }
  });
}
