import { useState, type FormEvent } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import { useModalClose } from "../../hooks/useModalClose";
import { Dialog } from "../ui/Dialog";
import { Button } from "../ui/Button";

/** A frase em inglês vale sempre, além da que a tela mostra no idioma dela. */
const ENGLISH_PHRASE = "START OVER";

function samePhrase(typed: string, phrase: string): boolean {
  return typed.trim().toLocaleUpperCase() === phrase.trim().toLocaleUpperCase();
}

/**
 * "Forgot password? Start over" da tela de senha. A senha não se recupera (não
 * há chave mestra, de propósito); o recomeço **renomeia** o cofre trancado no
 * backend (`start_over_forgotten_password`) e o app volta à tela de proteção
 * do primeiro uso. A confirmação é forte: o botão só liga com a frase digitada.
 * Ver "Esqueci a senha" em docs/features/accounts.md.
 */
export function ForgotPasswordDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTr();
  const store = useStore();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    if (busy) return;
    setTyped("");
    setError(null);
    onClose();
  };
  const { visible, closing, handleClose } = useModalClose(open, close);

  const phrase = t("START OVER");
  const confirmed = samePhrase(typed, phrase) || samePhrase(typed, ENGLISH_PHRASE);

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!confirmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await store.startOverForgottenPassword();
    } catch (reason) {
      setError(String(reason));
      setBusy(false);
    }
  }

  if (!visible) return null;

  return (
    <Dialog
      role="alertdialog"
      layer="prompt"
      size="md"
      trapFocus
      closing={closing}
      onClose={handleClose}
      icon={<RotateCcw size={16} />}
      title={t("Start over without your accounts?")}
      footer={
        <>
          <Button variant="ghost" onClick={handleClose} disabled={busy}>
            {t("Cancel")}
          </Button>
          <Button variant="danger" type="submit" form="forgot-password-form" disabled={!confirmed || busy}>
            {busy ? t("Starting over...") : t("Start over without my accounts")}
          </Button>
        </>
      }
    >
      <form id="forgot-password-form" className="flex flex-col gap-3 text-[13px] leading-relaxed" onSubmit={(e) => void submit(e)}>
        <p>
          {t(
            "The password cannot be recovered. MultiAlt has no master key, on purpose: without the password nobody can open this file, not even us."
          )}
        </p>
        <p>
          {t("The accounts saved in this file will not open. You start with an empty list and can add your accounts again.")}
        </p>
        <p>
          {t(
            "Nothing is deleted. The locked file is kept in the same folder as {{name}}. If you remember the password later, rename it back to AccountData.json to open it again.",
            { name: "AccountData.locked-<date>.json" }
          )}
        </p>
        <p>{t("Settings, themes and history stay as they are.")}</p>

        <label className="flex flex-col gap-1.5">
          <span className="font-semibold">{t("Type {{phrase}} to confirm", { phrase })}</span>
          <input
            className="ui-field"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            value={typed}
            disabled={busy}
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>

        {error ? (
          <div role="alert" className="vault-alert">
            <AlertTriangle size={14} strokeWidth={2} aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}
      </form>
    </Dialog>
  );
}
