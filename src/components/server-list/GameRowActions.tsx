import type { ReactNode } from "react";
import { Dice5, EyeOff, Play, Server, Star } from "lucide-react";
import { Tooltip } from "../ui/Tooltip";
import { useTr } from "../../i18n/text";

/** Uma ação da linha de um jogo (ver servidores, favoritar, entrar). */
export interface GameRowAction {
  key: string;
  /** Texto em inglês: vira `aria-label` e tooltip. */
  label: string;
  icon: ReactNode;
  onClick: () => void;
  /**
   * A ação de jogar ("Join Game"): botão com texto, o único que acende na cor
   * da marca. Sem o campo, vale a chave `join`.
   */
  primary?: boolean;
}

/**
 * Ações de um jogo — as mesmas em Games, Favorites e Recent, no card e na
 * linha.
 *
 * Ficam **sempre visíveis**. Antes eram `opacity-0 group-hover:opacity-100`,
 * então a ação mais útil da tela (ver os servidores do jogo) era invisível em
 * repouso: quem não passa o mouse por cima nunca descobre que existe.
 *
 * Jogar é a que se destaca: "Join" com texto, no tratamento do caminho de
 * launch (degradê da marca na PRO, blurple chapado na grátis). Em tom baixo
 * ele sumia na grade (revisão do redesign, 13/11/2026). As outras são ícones
 * fantasma.
 *
 * O container corta a propagação do clique: o card inteiro tem a sua própria
 * ação (abrir os servidores; expandir, nos favoritos) e usar um botão não pode
 * disparar as duas coisas.
 */
export function GameRowActions({
  placeId,
  actions,
  layout = "row",
}: {
  placeId: number;
  actions: GameRowAction[];
  /** `card`: embaixo do card, Jogar ocupa a sobra; `row`: no fim da linha. */
  layout?: "card" | "row";
}) {
  const t = useTr();
  if (actions.length === 0) return null;
  return (
    <div
      data-testid={`game-actions-${placeId}`}
      data-layout={layout}
      className="gl-actions"
      onClick={(e) => e.stopPropagation()}
    >
      {actions.map((action) =>
        action.primary ?? action.key === "join" ? (
          <button
            key={action.key}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              action.onClick();
            }}
            aria-label={action.label}
            className="ui-btn ui-btn-sm gl-join"
          >
            <Play size={12} fill="currentColor" strokeWidth={0} aria-hidden="true" />
            <span>{t("Join")}</span>
          </button>
        ) : (
          <Tooltip key={action.key} content={action.label}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                action.onClick();
              }}
              aria-label={action.label}
              className="ui-btn ui-btn-ghost ui-btn-sm ui-btn-icon gl-action"
            >
              {action.icon}
            </button>
          </Tooltip>
        )
      )}
    </div>
  );
}

/** Ícone de "ver servidores" — mesmo desenho nas três listas. */
export const browseServersIcon = <Server size={14} strokeWidth={1.8} />;
/** Ícone de "favoritar". */
export const favoriteIcon = <Star size={14} strokeWidth={1.8} />;
/** Ícone de "entrar" (o botão de jogar desenha o seu; este fica para quem monta a ação). */
export const joinGameIcon = <Play size={12} fill="currentColor" strokeWidth={0} />;
/** Ícone de "servidor aleatório". */
export const randomServerIcon = <Dice5 size={15} strokeWidth={1.8} />;
/** Ícone de "esconder este jogo" (aba Games). */
export const hideGameIcon = <EyeOff size={14} strokeWidth={1.8} />;
