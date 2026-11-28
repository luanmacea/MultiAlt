import type { ReactNode } from "react";

/**
 * Uma linha da seção "Checks" do painel da conta (banimento, Account status,
 * termos): ícone, o resultado e as ações. As ações descem para baixo do texto
 * no painel estreito e sobem para a direita quando ele é alargado (container
 * query em index.css, `.acct-pcheck*`) — o texto nunca é espremido ao lado de um
 * botão.
 */
export function PanelCheckRow({
  icon,
  label,
  children,
  actions,
  testId,
  stackActions = false,
}: {
  icon: ReactNode;
  label?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  testId?: string;
  /** Ações sempre embaixo (mais de um botão, ou texto longo como o do Account status). */
  stackActions?: boolean;
}) {
  return (
    <div className="acct-pcheck" data-testid={testId} data-stack={stackActions ? "true" : undefined}>
      <span className="acct-pcheck-icon" aria-hidden="true">
        {icon}
      </span>
      <div className="acct-pcheck-text">
        {label && <div className="acct-pcheck-label">{label}</div>}
        {children}
      </div>
      {actions && <div className="acct-pcheck-actions">{actions}</div>}
    </div>
  );
}
