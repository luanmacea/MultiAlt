import type { RefObject } from "react";
import { AlertTriangle, Check, LoaderCircle, X } from "lucide-react";
import { useTr } from "../../i18n/text";

/** Como uma tarefa terminou: `ok` ganha o visto, `warn` o aviso e `problem` o X. */
export type TaskResult = "ok" | "warn" | "problem";

export interface TaskStep {
  id: string;
  label: string;
  /** O veredito da tarefa, quando já se sabe. Sem ele, a tarefa feita vira `ok`. */
  result?: TaskResult;
}

export type TaskState = "pending" | "active" | "done" | "warn" | "problem";

/**
 * A lista de tarefas marcadas uma a uma (pedido do dono, 14/11/2026): a
 * "análise" do Easy setup e as checagens de Settings › Checks e do checkup de
 * janelas. A de agora gira; as feitas ganham o visto, o aviso ou o X. Quem usa
 * decide o ritmo (`current`); aqui é só apresentação.
 *
 * O leitor de tela ouve só a tarefa de agora (`aria-live`); com `showProgress`
 * a mesma frase fica à vista, em cima da lista.
 */
export function TaskChecklist({
  steps,
  current,
  failedAt,
  columns = 1,
  showProgress = false,
  ariaLabel,
  testId,
  ref,
  className,
}: {
  steps: TaskStep[];
  /** Índice da tarefa de agora; `steps.length` = todas feitas. */
  current: number;
  /** A tarefa que parou com erro (a checagem nem terminou): ganha o X e a lista pára nela. */
  failedAt?: number;
  /** Easy setup usa duas colunas lidas de cima para baixo; as checagens, uma. */
  columns?: 1 | 2;
  showProgress?: boolean;
  ariaLabel: string;
  testId?: string;
  ref?: RefObject<HTMLElement | null>;
  className?: string;
}) {
  const t = useTr();
  const index = Math.min(current, steps.length - 1);
  const now = steps[index];
  const progress = now ? t("Step {{step}} of {{total}}: {{task}}", { step: index + 1, total: steps.length, task: now.label }) : null;

  const stateOf = (step: TaskStep, i: number): TaskState => {
    if (failedAt !== undefined && i === failedAt) return "problem";
    if (i < current) return step.result && step.result !== "ok" ? step.result : "done";
    return i === current ? "active" : "pending";
  };

  return (
    <section ref={ref} className={`ui-checklist${className ? ` ${className}` : ""}`} aria-label={ariaLabel} data-testid={testId}>
      <p className={showProgress ? "ui-checklist-progress" : "sr-only"} aria-live="polite">
        {progress}
      </p>
      <ol className="ui-checklist-list" data-columns={columns} style={{ ["--rows" as string]: Math.ceil(steps.length / columns) }}>
        {steps.map((step, i) => {
          const state = stateOf(step, i);
          return (
            <li key={step.id} className="ui-checklist-item" data-state={state}>
              <span className="ui-checklist-mark" aria-hidden="true">
                {state === "done" ? (
                  <Check size={12} strokeWidth={2.8} />
                ) : state === "warn" ? (
                  <AlertTriangle size={12} strokeWidth={2.4} />
                ) : state === "problem" ? (
                  <X size={12} strokeWidth={2.8} />
                ) : state === "active" ? (
                  <LoaderCircle size={15} strokeWidth={2.2} className="ui-checklist-spin" />
                ) : null}
              </span>
              <span className="ui-checklist-label">{step.label}</span>
              {state === "warn" || state === "problem" ? (
                <span className="sr-only">{state === "warn" ? t("Warning") : t("Problem")}</span>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
