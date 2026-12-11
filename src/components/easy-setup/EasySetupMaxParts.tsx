/**
 * O cálculo do "Find my maximum" e da "Extreme efficiency" e os pedaços de tela
 * que só eles mostram — o título "This PC runs up to N accounts comfortably"
 * com o porquê do número, e o aviso da eficiência extrema. Grátis nas duas
 * builds desde 07/12/2026 (a página o carrega com `import()`).
 */
import type { ReactNode, RefObject } from "react";
import type { TOptions } from "i18next";
import { formatMemoryMb } from "../../utils/memoryLimit";
import type { SetupPlan } from "../../utils/easySetup";
import { createProPlanner, type MaxResult, type ProPlanner } from "./easySetupMax";
import { LimitBadge, WhyDisclosure } from "./VerdictParts";

export type { MaxResult, ProPlanner };

/** O cálculo com os números do app (`EASY_SETUP_MAX_DATA`; até 07/12/2026 vinham do servidor). */
export async function loadProPlanner(): Promise<ProPlanner | null> {
  return createProPlanner();
}

type Translate = (text: string, options?: TOptions) => string;

/** "About 1 GB", não "about 1017 MB": a conta é estimativa. */
function roundedSize(mb: number, lang: string): string {
  return formatMemoryMb(mb >= 900 ? Math.round(mb / 102.4) * 102.4 : Math.round(mb / 10) * 10, lang);
}

/** O título do "Find my maximum": o número seguro, o porquê e o caminho até ele. */
export function MaxVerdict({
  result,
  resultRef,
  headingId,
  lang,
  t,
  moreWhy,
}: {
  result: MaxResult;
  resultRef: RefObject<HTMLHeadingElement | null>;
  headingId: string;
  lang: string;
  t: Translate;
  /** O que a página põe junto no "Why?" (qualidade mantida, nota da reserva). */
  moreWhy?: ReactNode;
}) {
  const { max, plan } = result;
  // Reserva ignorada e o número passa dela: mais fechamentos são esperados,
  // então nada de "comfortably" (16/11/2026, pedido do dono).
  const title =
    max === 0
      ? t("Not even 1 account fits with room to spare on this PC")
      : plan.pastReserve
        ? result.capped
          ? t("This PC can open {{count}} accounts or more, past the safe limit", { count: max })
          : max === 1
            ? t("This PC can open up to 1 account, past the safe limit")
            : t("This PC can open up to {{count}} accounts, past the safe limit", { count: max })
        : result.capped
          ? t("This PC runs {{count}} accounts or more comfortably", { count: max })
          : max === 1
            ? t("This PC runs up to 1 account comfortably")
            : t("This PC runs up to {{count}} accounts comfortably", { count: max });
  // O porquê nomeia o limite de verdade. "Deixe o Windows gerenciar o arquivo
  // de paginação" só quando ele não gerencia: gerenciado, quem trava é o disco.
  const why =
    result.limitedBy === "memory"
      ? plan.memoryLimitTrims
        ? t("Why this number: memory runs out first. With the memory limit, each window uses about {{size}} in Task Manager, and a tenth of the memory stays free so nothing closes when a game needs more.", {
            size: roundedSize(plan.perClientMb, lang),
          })
        : t("Why this number: memory runs out first. Each window uses about {{size}}, and a tenth of the memory stays free so nothing closes when a game needs more.", {
            size: roundedSize(plan.perClientMb, lang),
          })
      : result.limitedBy === "cpu"
        ? t("Why this number: the processor runs out first. Past this, every account slows down.")
        : plan.pageFile?.managed === true
          ? t("Why this number: each Roblox window makes Windows set aside about {{size}} (memory plus the page file on disk), even though it only uses about {{ram}} of memory. On this PC Windows can set aside up to about {{total}}, so this is the safe maximum. Opening more makes crashes more likely: when that runs out, Windows starts closing programs and Roblox windows.", {
              size: roundedSize(plan.perClient.commitMb, lang),
              ram: roundedSize(plan.perClientMb, lang),
              total: roundedSize(plan.ramTotalMb + plan.pageFile.maxMb, lang),
            })
          : t("Why this number: each Roblox window makes Windows set aside about {{size}} (memory plus the page file on disk), even though it only uses about {{ram}} of memory, and that runs out before the memory does. Opening more makes crashes more likely: when it runs out, Windows starts closing programs and Roblox windows. Let Windows manage the page file size (In Windows, below) and this number goes up.", {
              size: roundedSize(plan.perClient.commitMb, lang),
              ram: roundedSize(plan.perClientMb, lang),
            });
  const { width, height } = plan.tier.window;
  return (
    <>
      <h2 id={headingId} ref={resultRef} tabIndex={-1} className="es-verdict-title" data-fits={max > 0} data-testid="easy-setup-max-verdict">
        <span
          aria-hidden="true"
          className="ui-dot es-verdict-dot"
          style={{ ["--dot" as string]: max > 0 ? "var(--status-ingame)" : "var(--status-launching)" }}
        />
        {title}
      </h2>
      <LimitBadge limitedBy={result.limitedBy} reached t={t} />
      {max > 0 ? (
        <p className="es-verdict-text" data-testid="easy-setup-verdict-short">
          {t("To get there: {{size}} windows at {{fps}} FPS, graphics level {{level}}, with the settings below.", {
            size: `${width} × ${height}`,
            fps: plan.tier.fps,
            level: plan.tier.graphicsLevel,
          })}
        </p>
      ) : null}
      <WhyDisclosure t={t}>
        <p className="es-verdict-text">{why}</p>
        {result.stretch !== null ? (
          <p className="es-verdict-text es-verdict-stretch" data-testid="easy-setup-max-stretch">
            {t("Up to {{count}} may open with less room to spare, but a heavier game or a program opened later can close windows. MultiAlt doesn't count on that.", {
              count: result.stretch,
            })}
          </p>
        ) : null}
        {moreWhy}
      </WhyDisclosure>
    </>
  );
}

/** O aviso da eficiência extrema: 1 FPS serve para alt parada, não para jogar. */
export function ExtremeWarning({ plan, lang, t }: { plan: SetupPlan; lang: string; t: Translate }) {
  return (
    <div className="es-warning" role="note" data-testid="easy-setup-extreme-warning">
      <span aria-hidden="true" className="ui-dot" style={{ ["--dot" as string]: "var(--status-launching)" }} />
      <div className="es-warning-text">
        <p className="es-warning-title">{t("Extreme efficiency is for alts standing still")}</p>
        <p>
          {plan.main
            ? t("At {{fps}} FPS the alts are fine AFK, but not for playing: they move in jumps, other players may see them lag, and they get the CPU last when the PC is busy. Your main account keeps its quality.", {
                fps: plan.tier.fps,
              })
            : t("At {{fps}} FPS the alts are fine AFK, but not for playing: they move in jumps, other players may see them lag, and they get the CPU last when the PC is busy.", {
                fps: plan.tier.fps,
              })}
        </p>
        <p className="es-warning-note">
          {plan.estimate.source === "measured"
            ? t("About {{size}} of memory per window, {{total}} for all {{count}}, worked out from what Roblox windows used on this PC. 1 FPS saves processor, not memory.", {
                size: roundedSize(plan.perClientMb, lang),
                total: roundedSize(plan.plannedRamMb, lang),
                count: plan.accounts,
              })
            : t("About {{size}} of memory per window, {{total}} for all {{count}}, is an estimate. 1 FPS saves processor, not memory. Open a few accounts and MultiAlt measures your own.", {
                size: roundedSize(plan.perClientMb, lang),
                total: roundedSize(plan.plannedRamMb, lang),
                count: plan.accounts,
              })}
        </p>
      </div>
    </div>
  );
}
