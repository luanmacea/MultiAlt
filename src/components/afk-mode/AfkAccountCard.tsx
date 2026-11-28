import type { HTMLAttributes, MouseEvent, ReactNode } from "react";
import { Check } from "lucide-react";
import type { Account } from "../../types";
import type { AccountStatusTone } from "../../utils/accountStatus";
import { AccountAvatar } from "../accounts/AccountAvatar";

/**
 * O cartão de uma conta no Modo AFK: o mesmo desenho do cartão da tela de
 * Contas (`acct-card`, o padrão que o dono adotou), com a parte de cima sendo o
 * botão de marcar a conta e, embaixo, as ações dela (fora do botão: botão
 * dentro de botão não existe).
 *
 * O nome acessível do botão é só o da conta (`aria-label`): relógio e avisos
 * mudam a cada segundo e tornariam o botão impossível de achar por nome.
 */
export function AfkAccountCard({
  account,
  name,
  picked,
  onToggle,
  rowProps,
  tone,
  ring,
  status,
  foot,
  disabled = false,
}: {
  account: Account;
  name: string;
  picked: boolean;
  onToggle: (e: MouseEvent<HTMLButtonElement>) => void;
  /** Os eventos de arrastar para marcar vários (`useListSelection`). */
  rowProps?: HTMLAttributes<HTMLElement>;
  tone: AccountStatusTone;
  ring: boolean;
  /** A linha embaixo do nome. */
  status: ReactNode;
  /** As ações da conta, embaixo de uma linha fina. */
  foot?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <div className="afk-card acct-card" data-picked={picked ? "true" : "false"} data-ingame={ring ? "true" : undefined}>
      <button
        type="button"
        {...rowProps}
        onClick={onToggle}
        aria-pressed={picked}
        aria-label={name}
        disabled={disabled}
        className="afk-card-hit"
      >
        <span className={`acct-check ${picked ? "is-checked" : ""}`} aria-hidden>
          {picked ? <Check size={12} strokeWidth={3.2} /> : null}
        </span>
        <span className="mb-[9px]">
          <AccountAvatar account={account} size="card" tone={tone} ring={ring} />
        </span>
        <span className="acct-card-name max-w-full truncate" title={name}>
          {name}
        </span>
        <span className="afk-card-status">{status}</span>
      </button>
      {foot ? <div className="afk-card-foot">{foot}</div> : null}
    </div>
  );
}
