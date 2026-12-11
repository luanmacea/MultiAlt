import { useCallback, useRef, useState, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { useTr } from "../../i18n/text";
import { useModalClose } from "../../hooks/useModalClose";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import type { PreviewChange } from "../../utils/changePreview";

/**
 * "Review the changes" (dono, 05/12/2026): antes de aplicar uma otimização ou
 * um padrão de FastFlags, a lista de tudo o que muda, valor antigo → valor
 * novo (`previewChanges`, utils/changePreview.ts). "Apply" confirma; "Cancel",
 * o X, o fundo e o Escape não mudam nada. Quem chama só grava depois do "Apply".
 */
export function ConfirmChangesDialog({
  open,
  title,
  intro,
  changes,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  intro?: ReactNode;
  changes: readonly PreviewChange[];
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useTr();
  const { closing, visible, handleClose } = useModalClose(open, onCancel);
  if (!visible) return null;
  // `null` = sem valor; `""` = gravado vazio (o aplicar distingue os dois, a prévia também).
  // Interruptores aparecem como On/Off, na língua da pessoa; FastFlags ficam como estão.
  const shown = (change: PreviewChange, value: string | null) => {
    if (value === null) return <em className="theme-muted">{t("not set")}</em>;
    if (value === "") return <em className="theme-muted">""</em>;
    if (change.scope !== "fastFlag" && (value === "true" || value === "false")) return value === "true" ? t("On") : t("Off");
    return value;
  };

  return (
    <Dialog
      title={title}
      size="md"
      maxHeight={600}
      closing={closing}
      onClose={handleClose}
      testId="confirm-changes-dialog"
      footer={
        <>
          <Button variant="secondary" onClick={handleClose} data-testid="confirm-changes-cancel">
            {t("Cancel")}
          </Button>
          <Button variant="tinted" onClick={onConfirm} disabled={changes.length === 0} data-testid="confirm-changes-apply">
            {confirmLabel ?? t("Apply")}
          </Button>
        </>
      }
    >
      {intro ? <p className="es-changes-intro">{intro}</p> : null}
      {changes.length === 0 ? (
        <p className="es-changes-intro" data-testid="confirm-changes-empty">
          {t("Nothing to change: everything is already set this way.")}
        </p>
      ) : (
        <ul className="es-change-list" aria-label={t("Changes")} data-testid="confirm-changes-list">
          {changes.map((change) => (
            <li key={change.id} className="es-change" data-change={change.id}>
              <div className="es-change-text">
                <div className="es-change-title" title={change.key}>
                  {change.scope === "fastFlag" ? change.label : t(change.label)}
                </div>
                {change.account ? (
                  <p className="es-change-why">{t("Account: {{name}}", { name: change.account })}</p>
                ) : null}
              </div>
              <div className="es-change-value" data-testid="confirm-changes-value">
                <span data-testid="confirm-changes-before">{shown(change, change.before)}</span>
                <ArrowRight size={12} strokeWidth={2} aria-label={t("becomes")} className="mx-1 inline align-[-1px]" />
                <span data-testid="confirm-changes-after">{shown(change, change.after)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

interface Pending {
  title: string;
  intro?: ReactNode;
  confirmLabel?: string;
  changes: readonly PreviewChange[];
}

/**
 * Pergunta com a prévia e espera a resposta: `await ask(...)` é `true` só com o
 * "Apply". `dialog` vai no JSX de quem chama.
 */
export function useConfirmChanges() {
  const [pending, setPending] = useState<Pending | null>(null);
  const [open, setOpen] = useState(false);
  const settle = useRef<((ok: boolean) => void) | null>(null);

  const answer = useCallback((ok: boolean) => {
    const done = settle.current;
    settle.current = null;
    setOpen(false);
    done?.(ok);
  }, []);

  const ask = useCallback((question: Pending) => {
    settle.current?.(false);
    return new Promise<boolean>((resolve) => {
      settle.current = resolve;
      setPending(question);
      setOpen(true);
    });
  }, []);

  const dialog = pending ? (
    <ConfirmChangesDialog
      open={open}
      title={pending.title}
      intro={pending.intro}
      confirmLabel={pending.confirmLabel}
      changes={pending.changes}
      onConfirm={() => answer(true)}
      onCancel={() => answer(false)}
    />
  ) : null;

  return { ask, dialog };
}
