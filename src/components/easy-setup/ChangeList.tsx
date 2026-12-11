import type { ReactNode } from "react";
import type { SetupChange } from "./setupChanges";
import { ProBadge } from "../../pro/ProBadge";

/**
 * Uma lista de mudanças do Easy setup, no desenho das linhas de Settings: o
 * nome e o porquê à esquerda, o valor novo à direita. Sem caixa em volta (as
 * linhas ficam no chão da página, separadas por fio).
 */
/**
 * O valor borrado da grátis (regra C): o formato aparece, os números e as
 * letras não — trocados por zeros e "x" antes de borrar, para o valor de
 * verdade não ficar nem no HTML.
 */
export function maskedValue(value: string): string {
  return value.replace(/\p{N}/gu, "0").replace(/\p{L}/gu, "x");
}

export function ChangeList({
  heading,
  intro,
  rows,
  locked = false,
  blurred = false,
  tone = "accent",
  footer,
  testId,
}: {
  heading: ReactNode;
  intro?: ReactNode;
  rows: readonly SetupChange[];
  /** Linhas do PRO na build grátis: o valor aparece, mas apagado. */
  locked?: boolean;
  /** Recomendação PRO na grátis: o valor vem mascarado e borrado (regra C). */
  blurred?: boolean;
  /** `neutral`: recomendação que só a pessoa faz (Windows), sem a cor de "vai mudar". */
  tone?: "accent" | "neutral";
  footer?: ReactNode;
  testId?: string;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="es-changes" data-testid={testId}>
      <h3 className="es-changes-heading">{heading}</h3>
      {intro ? <p className="es-changes-intro">{intro}</p> : null}
      <ul className="es-change-list">
        {rows.map((row) => (
          <li key={row.id} className="es-change" data-change={row.id}>
            <div className="es-change-text">
              <div className="es-change-title">
                {row.title}
                {row.proFeature ? <ProBadge feature={row.proFeature} className="ms-1.5" /> : null}
              </div>
              <p className="es-change-why">{row.why}</p>
              {row.where ? <p className="es-change-why es-change-where">{row.where}</p> : null}
            </div>
            {blurred ? (
              <div className="es-change-value es-change-value-locked es-change-value-blurred" data-testid="easy-setup-blurred-value">
                <span aria-hidden="true">{maskedValue(row.value)}</span>
              </div>
            ) : (
              <div className={locked || row.proLocked || tone === "neutral" ? "es-change-value es-change-value-locked" : "es-change-value"}>{row.value}</div>
            )}
          </li>
        ))}
      </ul>
      {footer ? <div className="es-changes-foot">{footer}</div> : null}
    </section>
  );
}
