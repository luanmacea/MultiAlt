import type { ReactNode } from "react";
import { buttonClass } from "../ui/Button";

/**
 * A barra de comando de cada aba do Modo AFK: diz **se o modo está ligado**,
 * resume a receita em fichas (o que manda, de quanto em quanto, para quantas
 * contas) e traz os botões de ligar/parar, sempre à vista (fica fora da área
 * que rola).
 *
 * Existe por uma queixa concreta: o Auto Rejoin ligava num clique pelo "Em
 * jogo" e a pessoa não achava onde ver que estava rodando, nem onde parar.
 *
 * Direção B (dono, 21/11/2026): quando o botão de ligar está travado, o motivo
 * fica **ao lado dele** (`reason`), não embaixo do título do outro lado da tela.
 */
export function ModeStatusBar({
  running,
  title,
  facts,
  chips,
  actions,
  reason,
  message,
  testId,
  dataTour,
}: {
  running: boolean;
  title: string;
  /** Linhas curtas embaixo do título (descrição, há quanto tempo, envios...). */
  facts?: ReactNode[];
  /** A receita em fichas (`StatusChip`). */
  chips?: ReactNode[];
  actions: ReactNode;
  /**
   * Por que o botão de ligar não liga: aparece embaixo dos botões. O `id` vai
   * no `aria-describedby` do botão travado, para o leitor de tela dizer junto.
   */
  reason?: { id: string; text: string } | null;
  /** Linha de baixo: a parada de emergência ou o erro do último Start. */
  message?: { text: string; tone: "muted" | "warn" | "error" } | null;
  testId?: string;
  /** Âncora do tutorial da página (ver components/tour/tours.ts). */
  dataTour?: string;
}) {
  const shownFacts = (facts ?? []).filter((f) => f !== null && f !== undefined && f !== false && f !== "");
  const shownChips = (chips ?? []).filter((c) => c !== null && c !== undefined && c !== false && c !== "");
  return (
    <section
      data-testid={testId}
      data-tour={dataTour}
      data-running={running ? "true" : "false"}
      aria-live="polite"
      className="afk-bar"
    >
      <div className="afk-bar-main">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <span className="afk-state-dot" data-on={running ? "true" : "false"} aria-hidden />
            <h2 className="afk-bar-title">{title}</h2>
          </div>
          {shownFacts.length > 0 ? (
            <div className="afk-bar-facts">
              {shownFacts.map((fact, index) => (
                <div key={index} className="flex min-w-0 items-center gap-1.5">
                  {fact}
                </div>
              ))}
            </div>
          ) : null}
        </div>
        <div className="afk-bar-side">
          <div className="afk-bar-actions">{actions}</div>
          {reason ? (
            <p id={reason.id} className="afk-bar-reason">
              {reason.text}
            </p>
          ) : null}
        </div>
      </div>
      {/* A receita na largura toda da barra: na coluna do título, estreita a
          1100 px, cada ficha ia para uma linha. */}
      {shownChips.length > 0 ? <div className="afk-bar-chips">{shownChips}</div> : null}
      {message ? (
        <div
          role={message.tone === "error" ? "alert" : undefined}
          className={`mt-2.5 text-[12px] leading-4 break-words ${
            message.tone === "error"
              ? "text-[var(--status-invalid-ink)]"
              : message.tone === "warn"
                ? "text-[var(--status-launching-ink)]"
                : "theme-muted"
          }`}
        >
          {message.text}
        </div>
      ) : null}
    </section>
  );
}

/** Uma ficha da receita na barra ("every 15 s", "3 of 6 accounts"). */
export function StatusChip({
  children,
  tone = "plain",
  icon,
}: {
  children: ReactNode;
  tone?: "plain" | "ok" | "warn";
  icon?: ReactNode;
}) {
  return (
    <span className="afk-chip" data-tone={tone}>
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** Ligar o modo: o "jogar" desta página, no botão da marca (chapado na grátis). */
export const TURN_ON_ACTION = buttonClass({ variant: "brand" });
/** Parar sem fechar nada, "agora" e ações de apoio da barra. */
export const BAR_ACTION = buttonClass({ variant: "secondary" });
/** Ação que fecha cliente (ou desliga com o vermelho de parar): sempre com confirmação antes quando fecha. */
export const BAR_DANGER_ACTION = buttonClass({ variant: "danger" });

/** Botão principal fora da barra (Groups, Save recording): a cor de destaque do tema. */
export const PRIMARY_ACTION =
  "sidebar-btn-sm theme-accent-bg theme-accent theme-accent-border font-medium px-4 disabled:opacity-50 disabled:cursor-not-allowed";
/** Parar sem fechar nada. */
export const NEUTRAL_ACTION =
  "sidebar-btn-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed";
/** Ação que fecha cliente: vermelho, sempre com confirmação antes. */
export const DANGER_ACTION =
  "sidebar-btn-sm text-red-200 border-red-400/40 hover:bg-red-500/15 disabled:opacity-50 disabled:cursor-not-allowed";
