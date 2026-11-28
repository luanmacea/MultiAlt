import type { ReactNode } from "react";
import { trNode, useTr } from "../../i18n/text";
import { Button } from "./Button";

/** Botão pequeno das ferramentas de conta. */
const VARIANT = {
  default: "secondary",
  danger: "danger",
  success: "success",
} as const;

export function UtilButton({
  children,
  onClick,
  disabled,
  variant = "default",
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  variant?: "default" | "danger" | "success";
}) {
  const t = useTr();
  return (
    <Button type="button" size="sm" variant={VARIANT[variant]} disabled={disabled} onClick={() => onClick()}>
      {trNode(children, t)}
    </Button>
  );
}
