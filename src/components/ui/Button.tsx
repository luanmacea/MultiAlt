import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

/**
 * O botão do app. O desenho mora nas classes `ui-btn*` (index.css); aqui só se
 * escolhe o papel e o tamanho.
 *
 * - `secondary`: o de todo dia, um degrau acima da superfície;
 * - `ghost`: ação de apoio, sem caixa até o mouse chegar;
 * - `tinted`: destaque leve (Add) — a marca em tom baixo;
 * - `brand`: **só o caminho de jogar** (Choose Game, Play, Launch). É o único
 *   que leva o degradê da marca, para jogar ser sempre o mais óbvio da tela;
 * - `danger` / `success`: ações que apagam ou confirmam.
 *
 * `hero` é o tamanho do Choose Game da barra de baixo.
 */
export type ButtonVariant = "secondary" | "ghost" | "tinted" | "brand" | "danger" | "success";
export type ButtonSize = "sm" | "md" | "lg" | "hero";

export function buttonClass({
  variant = "secondary",
  size = "md",
  iconOnly = false,
  className = "",
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  iconOnly?: boolean;
  className?: string;
} = {}): string {
  return [
    "ui-btn",
    `ui-btn-${variant}`,
    size === "sm" ? "ui-btn-sm" : size === "lg" ? "ui-btn-lg" : size === "hero" ? "ui-btn-hero" : "",
    iconOnly ? "ui-btn-icon" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Só ícone: quadrado. Precisa de `aria-label`. */
  iconOnly?: boolean;
  children?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", iconOnly = false, className = "", type = "button", children, ...rest },
  ref
) {
  return (
    <button ref={ref} type={type} className={buttonClass({ variant, size, iconOnly, className })} {...rest}>
      {children}
    </button>
  );
});
