import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useTr } from "../../i18n/text";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../store";
import { Button } from "../ui/Button";
import { useConfirm } from "../../hooks/usePrompt";

/**
 * "Clear history" das abas History e Drop report (pedido do dono,
 * 14/11/2026: "um botão de apagar o histórico, para eu resetar o relatório").
 * Zera o `RAMSessionHistory.jsonl` inteiro pelo `clear_session_history` —
 * sessões, quedas, reconexões — depois de a pessoa confirmar o que sai. As
 * duas builds: apagar é sempre da pessoa. Quem está em jogo agora continua com
 * a sessão aberta (o backend recria o começo dela).
 */
export function ClearHistoryButton() {
  const t = useTr();
  const store = useStore();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);

  const clear = async () => {
    const ok = await confirm(t("Clear the whole session history?"), true, {
      confirmLabel: t("Clear history"),
      note: t(
        "Deletes every saved game session, drop and reconnect of all accounts (the file RAMSessionHistory.jsonl), so the History, this drop report and the History in each account's panel start over. Accounts in game now keep their current session. Nothing else is deleted. This cannot be undone."
      ),
    });
    if (!ok) return;
    setBusy(true);
    try {
      await invoke<number>("clear_session_history");
      store.addToast(t("Session history cleared"), "info");
    } catch {
      store.addToast(t("Could not clear the session history"), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      size="sm"
      variant="ghost"
      data-testid="session-history-clear"
      className="session-clear-history"
      disabled={busy}
      onClick={() => void clear()}
    >
      <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
      {t("Clear history")}
    </Button>
  );
}
