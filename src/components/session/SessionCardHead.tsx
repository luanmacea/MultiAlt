import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

/**
 * Cabeçalho único dos cartões da aba Session settings (06/12/2026): ícone,
 * título e, opcional, uma ação à direita. Antes cada cartão montava o seu — um
 * com bolinha de status, dois com ícone, dois sem nada (dono: "inaceitável").
 *
 * `active` pinta o ícone na cor de "em jogo": é o lugar do antigo ponto de
 * status do "Keep accounts in game", agora com a mesma forma dos outros.
 */
export function SessionCardHead({
  icon: Icon,
  title,
  active,
  action,
}: {
  icon: LucideIcon;
  title: ReactNode;
  /** `true`/`false` liga o tom de status; `undefined` deixa o ícone neutro. */
  active?: boolean;
  action?: ReactNode;
}) {
  return (
    <div className="session-card-head">
      <span
        aria-hidden="true"
        className="session-card-icon"
        data-active={active === undefined ? undefined : String(active)}
      >
        <Icon size={14} strokeWidth={1.8} />
      </span>
      <h2 className="session-card-title">{title}</h2>
      {action ? <div className="session-card-head-action">{action}</div> : null}
    </div>
  );
}
