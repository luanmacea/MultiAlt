/**
 * O que o plano usa, **por conta e para o grupo inteiro**, dizendo quantas
 * contas (regra do dono: sempre os dois números e quantas contas). Os números
 * por janela saem da medição de 14/11/2026 (`CLIENT_MEASUREMENT` em
 * utils/easySetup.ts), feita num jogo só: a nota embaixo diz isso.
 * Nas duas builds: é diagnóstico, não aplica nada.
 */
import type { TOptions } from "i18next";
import { CLIENT_MEASUREMENT, type ClientCost, type LimitingResource, type SetupPlan } from "../../utils/easySetup";
import { LIMIT_USAGE_ROW } from "./VerdictParts";
import { formatMemoryMb } from "../../utils/memoryLimit";

type Translate = (text: string, options?: TOptions) => string;

/** "about 1.1 GB": os números são estimativa, sem dezenas de MB de falsa precisão. */
function memory(mb: number, lang: string): string {
  return formatMemoryMb(mb >= 1024 ? mb : Math.round(mb / 10) * 10, lang);
}

/** CPU como parte do PC inteiro (como o Gerenciador de Tarefas mostra). */
export function cpuShare(threads: number, logicalThreads: number, lang: string): string {
  const pct = (threads / Math.max(1, logicalThreads)) * 100;
  const digits = pct < 1 ? 2 : pct < 10 ? 1 : 0;
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: digits }).format(pct)}%`;
}

export function PlanUsage({
  plan,
  limitedBy = plan.limitedBy,
  lang,
  t,
}: {
  plan: SetupPlan;
  /** O que acaba primeiro: a linha dele ganha o selo "Limit" (16/11/2026). */
  limitedBy?: LimitingResource;
  lang: string;
  t: Translate;
}) {
  const limitRow = LIMIT_USAGE_ROW[limitedBy];
  const each: ClientCost = plan.perClient;
  const all: ClientCost = plan.totals;
  const showVideo = plan.vramBudgetMb !== null;
  const rows: { id: string; label: string; hint?: string; each: string; all: string }[] = [
    { id: "ram", label: t("Memory (Task Manager)"), each: memory(each.ramMb, lang), all: memory(all.ramMb, lang) },
    {
      id: "commit",
      label: t("Memory Windows sets aside"),
      hint: t("RAM plus page file. This runs out first on most PCs, and no setting lowers it."),
      each: memory(each.commitMb, lang),
      all: memory(all.commitMb, lang),
    },
    {
      id: "cpu",
      label: t("Processor (share of this PC)"),
      each: cpuShare(each.cpuThreads, plan.logicalThreads, lang),
      all: cpuShare(all.cpuThreads, plan.logicalThreads, lang),
    },
  ];
  if (showVideo) {
    rows.push({
      id: "vram",
      label: t("Video memory"),
      // Passou da placa: abre, mas desenha mais devagar (o vídeo não limita quantas abrem).
      hint: plan.videoShort
        ? t("More than the graphics card has. Windows lends it system memory, so the windows draw slower but keep running.")
        : undefined,
      each: memory(each.vramMb, lang),
      all: memory(all.vramMb, lang),
    });
  }

  const eachHeading = plan.main ? t("Each alt") : t("Each account");
  const allHeading = plan.accounts === 1 ? t("1 account") : t("All {{count}} accounts", { count: plan.accounts });
  return (
    <div className="es-usage" data-testid="easy-setup-usage">
      <table className="es-usage-table">
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">{t("Resource")}</span>
            </th>
            <th scope="col">{eachHeading}</th>
            <th scope="col">{allHeading}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              data-testid={`easy-setup-usage-${row.id}`}
              data-limit={row.id === limitRow}
              className={row.id === limitRow ? "es-usage-limit" : undefined}
            >
              <th scope="row">
                <span className="es-usage-label">
                  {row.label}
                  {row.id === limitRow ? <span className="ui-chip ui-chip-warn es-usage-tag">{t("Limit")}</span> : null}
                </span>
                {row.hint ? <span className="es-usage-hint">{row.hint}</span> : null}
              </th>
              <td>{row.each}</td>
              <td>{row.all}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="es-usage-note">
        {plan.main && plan.mainCost
          ? t("The total includes your main account, about {{size}} of memory on its own.", { size: memory(plan.mainCost.ramMb, lang) }) + " "
          : null}
        {plan.measuredBasis
          ? t("Memory, reserve and processor per account were measured on this PC; video memory is still the built-in estimate.")
          : plan.estimate.source === "measured"
          ? t("Memory measured on this PC. The rest was measured in one game ({{game}}) and varies by game.", { game: CLIENT_MEASUREMENT.game })
          : t("Measured in one game ({{game}}). Other games use more or less.", { game: CLIENT_MEASUREMENT.game })}
      </p>
    </div>
  );
}
