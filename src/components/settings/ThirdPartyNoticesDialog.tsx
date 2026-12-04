import { invoke } from "@tauri-apps/api/core";
import { Scale } from "lucide-react";
import { useEffect, useState } from "react";
import { useModalClose, type ModalCloseState } from "../../hooks/useModalClose";
import { useTr } from "../../i18n/text.ts";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

type Phase = { kind: "loading" } | { kind: "ready"; text: string } | { kind: "error"; message: string };

/**
 * Settings › App › Open-source licenses (jurídico, 02/12/2026): os avisos de licença de tudo o que vai no app,
 * do jeito que estão dentro do exe (`get_third_party_notices`, o THIRD-PARTY-NOTICES.md gerado por
 * `bun run notices`). As licenças MIT, Apache, BSD, ISC, MPL etc. pedem o aviso em toda cópia distribuída. O texto
 * fica em inglês, como as próprias licenças.
 */
export function ThirdPartyNoticesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { closing, visible, handleClose }: ModalCloseState = useModalClose(open, onClose);
  const t = useTr();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });

  useEffect(() => {
    if (!open) return;
    let live = true;
    setPhase({ kind: "loading" });
    invoke<string>("get_third_party_notices")
      .then((text) => live && setPhase({ kind: "ready", text }))
      .catch((e) => live && setPhase({ kind: "error", message: String(e) }));
    return () => {
      live = false;
    };
  }, [open]);

  if (!visible) return null;

  return (
    <Dialog
      title={t("Open-source licenses")}
      icon={<Scale size={17} strokeWidth={1.9} />}
      size="lg"
      maxHeight={640}
      closing={closing}
      onClose={handleClose}
      testId="third-party-notices-dialog"
      trapFocus
      footer={
        <Button size="sm" onClick={handleClose}>
          {t("Close")}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[12.5px] leading-relaxed theme-muted">
          {t("MultiAlt is free software under the GPL-3.0. It includes the open-source components below, each under its own license.")}
        </p>
        {phase.kind === "loading" ? <p className="text-[12.5px] theme-muted">{t("Loading...")}</p> : null}
        {phase.kind === "error" ? (
          <p className="text-[12.5px] text-red-400">{t("Could not load the licenses: {{error}}", { error: phase.message })}</p>
        ) : null}
        {phase.kind === "ready" ? (
          <textarea
            readOnly
            spellCheck={false}
            aria-label={t("Open-source licenses")}
            value={phase.text}
            data-testid="third-party-notices-text"
            className="theme-input w-full h-96 rounded-lg p-2.5 font-mono text-[11px] leading-relaxed resize-none overflow-auto"
          />
        ) : null}
      </div>
    </Dialog>
  );
}
