import type { MouseEvent, ReactNode } from "react";
import { Gamepad2, Play } from "lucide-react";
import { Tooltip } from "../ui/Tooltip";
import type { GameRowAction } from "./GameRowActions";

/**
 * Um jogo em formato de card — a arte grande, o nome e os números embaixo —,
 * como as fileiras do roblox.com ("Recommended For You") e a biblioteca da
 * Steam. Usado nas fileiras da aba Games e Recent e na grade dos Favorites
 * (Choose Game e Server List).
 *
 * O card inteiro é o clique principal (abrir os servidores / escolher o jogo).
 * As ações rápidas aparecem **por cima da arte** ao passar o mouse (pedido do
 * dono, 13/11/2026): Jogar no centro, os atalhos no canto
 * de cima (favoritar, esconder, servidor aleatório) e "Browse servers"
 * embaixo. O teclado chega nelas do mesmo jeito: o foco no card (ou num botão
 * dele) acende a camada (`:focus-within`), e o botão direito continua com o
 * menu completo. O desenho mora nas classes `gl-*` do index.css.
 */
export interface GameCardProps {
  placeId: number;
  name: string;
  iconUrl: string | null;
  /** Linha pequena embaixo do nome (aprovação e jogadores, há 44m, ID). */
  subtitle?: ReactNode;
  /** Selo no canto da arte (VIPs salvos, nos favoritos). */
  badge?: ReactNode;
  onOpen: () => void;
  onContextMenu?: (e: MouseEvent<HTMLDivElement>) => void;
  /**
   * As ações do card. `join` (ou `primary`) vira o Jogar do centro, `servers`
   * o botão de baixo, e o resto os atalhos redondos do canto.
   */
  actions: GameRowAction[];
  testId?: string;
  /** `rail` = largura fixa para a fileira; `grid` = ocupa a coluna da grade. */
  variant?: "rail" | "grid";
  /** Destaque (favorito aberto). */
  active?: boolean;
  fallbackIcon?: ReactNode;
}

export function GameCard({
  placeId,
  name,
  iconUrl,
  subtitle,
  badge,
  onOpen,
  onContextMenu,
  actions,
  testId,
  variant = "rail",
  active = false,
  fallbackIcon,
}: GameCardProps) {
  const play = actions.find((a) => a.primary ?? a.key === "join");
  const servers = actions.find((a) => a !== play && a.key === "servers");
  const quick = actions.filter((a) => a !== play && a !== servers);

  const fire = (action: GameRowAction) => (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    action.onClick();
  };

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={testId}
      data-variant={variant}
      data-active={active || undefined}
      className="gl-card"
      aria-label={name}
      onClick={onOpen}
      onContextMenu={onContextMenu}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (["Enter", " "].includes(e.key)) {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="gl-thumb">
        {iconUrl ? (
          <img src={iconUrl} alt="" loading="lazy" draggable={false} />
        ) : (
          <div className="gl-thumb-empty" aria-hidden="true">
            {fallbackIcon ?? <Gamepad2 size={28} strokeWidth={1.5} />}
          </div>
        )}
        {badge ? <div className="gl-badge">{badge}</div> : null}

        {actions.length > 0 && (
          // A camada cobre a arte inteira quando aparece: o clique no fundo
          // dela **é** o clique no card (abre o card). Até 13/11/2026 ela cortava
          // a propagação e o card só abria clicando no nome — foi assim que o
          // balão dos favoritos, com o "Add VIP Server", sumiu. Quem não pode
          // abrir o card junto são os botões, e cada um corta por si (`fire`).
          <div data-testid={`game-actions-${placeId}`} className="gl-art-actions">
            <div className="gl-art-top">
              {quick.map((action) => (
                <Tooltip key={action.key} content={action.label}>
                  <button
                    type="button"
                    onClick={fire(action)}
                    aria-label={action.label}
                    className="gl-art-btn"
                    data-action={action.key}
                  >
                    {action.icon}
                  </button>
                </Tooltip>
              ))}
            </div>
            {play ? (
              <Tooltip content={play.label} anchor="contents">
                <button
                  type="button"
                  onClick={fire(play)}
                  aria-label={play.label}
                  className="gl-art-play gl-join"
                >
                  <Play size={18} fill="currentColor" strokeWidth={0} aria-hidden="true" />
                </button>
              </Tooltip>
            ) : (
              <span />
            )}
            {servers ? (
              <button type="button" onClick={fire(servers)} className="gl-art-servers">
                {servers.icon}
                <span>{servers.label}</span>
              </button>
            ) : (
              <span />
            )}
          </div>
        )}
      </div>
      <div className="gl-card-text">
        <div className="gl-card-name">{name}</div>
        {subtitle ? <div className="gl-card-meta">{subtitle}</div> : null}
      </div>
    </div>
  );
}

/** Lugar de um card enquanto o jogo ainda não chegou (mesmo tamanho, sem texto). */
export function GameCardSkeleton({ variant = "grid" }: { variant?: "rail" | "grid" }) {
  return (
    <div className="gl-card gl-card-skeleton" data-variant={variant} aria-hidden="true">
      <div className="gl-thumb gl-shimmer" />
      <div className="gl-card-text">
        <div className="gl-bar gl-shimmer" />
        <div className="gl-bar gl-bar-short gl-shimmer" />
      </div>
    </div>
  );
}

/** Grade de cards que se ajusta à largura: quanto mais larga a tela, mais colunas. */
export const GAME_CARD_GRID = "gl-grid";
