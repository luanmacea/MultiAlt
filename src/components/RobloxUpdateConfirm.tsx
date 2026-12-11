import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { useModalClose } from "../hooks/useModalClose";
import { useTr } from "../i18n/text";
import { useStore } from "../store";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";

interface UpdateQuestion {
  current: string | null;
  installed: string | null;
  clientsOpen: boolean;
}

interface UnsupportedQuestion {
  userId: number;
  version: string;
  current: string | null;
  certain: boolean;
  clientsOpen: boolean;
}

/**
 * Item 17 (dono, 06/12/2026; docs/features/launch.md, "Atualizar o Roblox?").
 * Duas perguntas que o launch clicado espera (commands/launch_shared.rs), com
 * 30 s de prazo do lado do backend — sem resposta, ele atualiza como hoje:
 * - `roblox-update-confirm`: saiu build nova; Yes atualiza, No abre a versão
 *   instalada. "Don't ask again" lembra a escolha;
 * - `roblox-build-unsupported`: a versão mantida pode não ser mais aceita.
 * Esc, o fundo ou fechar valem No (e sem "não perguntar de novo"). Nenhuma das
 * respostas fecha conta aberta.
 */
export function RobloxUpdateConfirm() {
  const [update, setUpdate] = useState<UpdateQuestion | null>(null);
  const [unsupported, setUnsupported] = useState<UnsupportedQuestion | null>(null);

  useEffect(() => {
    const offUpdate = listen<UpdateQuestion>("roblox-update-confirm", (event) => setUpdate(event.payload));
    const offUnsupported = listen<UnsupportedQuestion>("roblox-build-unsupported", (event) =>
      setUnsupported(event.payload)
    );
    return () => {
      void offUpdate.then((fn) => fn());
      void offUnsupported.then((fn) => fn());
    };
  }, []);

  return (
    <>
      <UpdateDialog
        question={update}
        onAnswer={(yes, dontAsk) => {
          setUpdate(null);
          void invoke("answer_roblox_update_confirm", { yes, dontAsk }).catch(() => {});
        }}
      />
      <UnsupportedDialog
        question={unsupported}
        onAnswer={(yes) => {
          setUnsupported(null);
          void invoke("answer_roblox_build_unsupported", { yes }).catch(() => {});
        }}
      />
    </>
  );
}

function UpdateDialog({
  question,
  onAnswer,
}: {
  question: UpdateQuestion | null;
  onAnswer: (yes: boolean, dontAsk: boolean) => void;
}) {
  const t = useTr();
  const [dontAsk, setDontAsk] = useState(false);
  const open = question !== null;
  const { visible, closing, handleClose } = useModalClose(open, () => onAnswer(false, false));

  useEffect(() => {
    if (open) setDontAsk(false);
  }, [open]);

  if (!visible) return null;
  const message = t("A new Roblox version is out. Update now?");
  return (
    <Dialog
      role="alertdialog"
      ariaLabel={message}
      size="sm"
      layer="prompt"
      closing={closing}
      onClose={handleClose}
      testId="roblox-update-confirm"
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={() => onAnswer(false, dontAsk)}>
            {t("No")}
          </Button>
          <Button size="sm" variant="brand" onClick={() => onAnswer(true, dontAsk)} autoFocus>
            {t("Yes")}
          </Button>
        </>
      }
    >
      <div>
        <p className="prm-message">{message}</p>
        <p className="prm-note">{t("No opens the Roblox version you already have, without updating.")}</p>
        <label className="prm-optout">
          <input type="checkbox" checked={dontAsk} onChange={(e) => setDontAsk(e.target.checked)} />
          {t("Don't ask again")}
        </label>
      </div>
    </Dialog>
  );
}

function UnsupportedDialog({
  question,
  onAnswer,
}: {
  question: UnsupportedQuestion | null;
  onAnswer: (yes: boolean) => void;
}) {
  const t = useTr();
  const { accounts } = useStore();
  const open = question !== null;
  const { visible, closing, handleClose } = useModalClose(open, () => onAnswer(false));
  // Guarda a última pergunta para o texto não sumir durante a animação de saída.
  const [shown, setShown] = useState<UnsupportedQuestion | null>(question);
  if (question && question !== shown) setShown(question);

  if (!visible || !shown) return null;
  const message = shown.certain
    ? t("This Roblox version is no longer supported. Update?")
    : t("This Roblox version may no longer be supported. Update?");
  const account = accounts.find((a) => a.UserID === shown.userId);
  const name = account ? account.Alias || account.Username : String(shown.userId);
  return (
    <Dialog
      role="alertdialog"
      ariaLabel={message}
      size="sm"
      layer="prompt"
      closing={closing}
      onClose={handleClose}
      testId="roblox-build-unsupported"
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={() => onAnswer(false)}>
            {t("No")}
          </Button>
          <Button size="sm" variant="brand" onClick={() => onAnswer(true)} autoFocus>
            {t("Yes")}
          </Button>
        </>
      }
    >
      <div>
        <p className="prm-message">{message}</p>
        <p className="prm-note">
          <span className="font-medium text-[var(--ink)]">{name}</span>
        </p>
        <p className="prm-note">{t("Updating never closes your open accounts.")}</p>
      </div>
    </Dialog>
  );
}
