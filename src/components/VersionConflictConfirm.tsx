import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { useConfirm } from "../hooks/usePrompt";
import { useTr } from "../i18n/text";

/** O que o launch manda (`VersionConflictQuestion`, launch_shared.rs). */
interface VersionConflictQuestion {
  /** A versão em que esta conta abre (`canal:hash`, ou "system install"). */
  target: string;
  /** As versões já abertas que não são a desta conta, em ordem. */
  blocking: string[];
}

/** O nome que o backend dá à instalação normal do Roblox. */
const SYSTEM_INSTALL = "system install";

/**
 * "Outra versão do Roblox está aberta: abrir mesmo assim?"
 * (`version-conflict-confirm`). Decisão D1 do B02 (17/11/2026): a guarda de
 * versão não recusa mais o launch; quem decide é a pessoa. "Cancelar" pula só
 * esta conta — na fila, as outras seguem. Não renderiza nada: a pergunta usa
 * o `useConfirm` do app.
 */
export function VersionConflictConfirm() {
  const confirm = useConfirm();
  const t = useTr();

  useEffect(() => {
    const readable = (version: string) => (version === SYSTEM_INSTALL ? t("the regular Roblox install") : version);
    const stop = listen<VersionConflictQuestion>("version-conflict-confirm", async ({ payload }) => {
      const message = t(
        "Another Roblox version is open ({{versions}}). This account opens on {{target}}. Open it anyway?",
        { versions: payload.blocking.map(readable).join(", "), target: readable(payload.target) }
      );
      const allow = await confirm(message, false, {
        confirmLabel: t("Open anyway"),
        note: t("Cancel skips only this account; the other accounts in the queue still open."),
      });
      await invoke("answer_version_conflict_confirm", { allow }).catch(() => {});
    });
    return () => {
      void stop.then((unlisten) => unlisten());
    };
  }, [confirm, t]);

  return null;
}
