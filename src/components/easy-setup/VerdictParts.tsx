/**
 * Pedaços do resultado do Easy setup usados nos dois modos (número e "Find my
 * maximum"): o selo do limite logo abaixo do título e o "Why?" fechado com a
 * explicação longa. Pedido do dono (16/11/2026): o limite tem que ser achado
 * num relance, e o texto longo não pode ficar à vista por padrão.
 */
import { useId, useState, type ReactNode } from "react";
import type { TOptions } from "i18next";
import { ChevronDown, Gauge } from "lucide-react";
import type { LimitingResource } from "../../utils/easySetup";

type Translate = (text: string, options?: TOptions) => string;

/** A linha da tabela de uso (PlanUsage) que corresponde a cada limite. */
export const LIMIT_USAGE_ROW: Record<LimitingResource, "ram" | "commit" | "cpu"> = {
  memory: "ram",
  pageFile: "commit",
  cpu: "cpu",
};

export function limitName(limitedBy: LimitingResource, t: Translate): string {
  return limitedBy === "memory"
    ? t("memory")
    : limitedBy === "cpu"
      ? t("processor")
      : t("Windows reserve (memory + page file)");
}

/**
 * "Limit reached: memory" (o número parou nele) ou "First to run out: memory"
 * (tudo cabe; é o que acabaria primeiro com mais contas). Uma linha só.
 */
export function LimitBadge({ limitedBy, reached, t }: { limitedBy: LimitingResource; reached: boolean; t: Translate }) {
  return (
    <p className="es-limit" data-testid="easy-setup-limit" data-limit={limitedBy} data-reached={reached}>
      <span className={`ui-chip ${reached ? "ui-chip-warn" : "ui-chip-accent"} es-limit-chip`}>
        <Gauge size={14} aria-hidden="true" />
        <span>{reached ? t("Limit reached") : t("First to run out")}:</span>{" "}
        <b>{limitName(limitedBy, t)}</b>
      </span>
    </p>
  );
}

/** "Why?": a explicação longa, fechada por padrão (fica no DOM, escondida). */
export function WhyDisclosure({ children, t }: { children: ReactNode; t: Translate }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="es-why" data-open={open}>
      <button
        type="button"
        className="es-why-toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        data-testid="easy-setup-why-toggle"
      >
        {t("Why?")}
        <ChevronDown size={14} aria-hidden="true" className="es-why-chevron" />
      </button>
      <div id={id} className="es-why-body" hidden={!open} data-testid="easy-setup-why">
        {children}
      </div>
    </div>
  );
}
