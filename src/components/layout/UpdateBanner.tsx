import { useSyncExternalStore } from "react";
import { useStore } from "../../store.tsx";
import { useTr } from "../../i18n/text.ts";
import { isUpdateVersionSkipped, onUpdateVersionSkipped } from "../../updateSkip";
import { updateTrack } from "../../updateTrack";
import { Button } from "../ui/Button";

/**
 * Faixa fina acima do conteúdo enquanto houver uma atualização conhecida na
 * sessão; "View Update" reabre a janela. Some quando a pessoa pula a versão.
 */
export function UpdateBanner() {
  const { updateInfo, setUpdateDialogOpen } = useStore();
  const t = useTr();
  const skipped = useSyncExternalStore(onUpdateVersionSkipped, () =>
    updateInfo ? isUpdateVersionSkipped(updateInfo) : false
  );

  if (!updateInfo || skipped) return null;
  // Versão de teste e stable de uma versão de teste têm texto próprio (docs/pro/beta-testers.md).
  const track = updateTrack(updateInfo.currentVersion ?? "", updateInfo.version);
  const text =
    track === "test"
      ? t("Test version v{{version}} available", { version: updateInfo.version })
      : track === "stable-of-test"
        ? t("Stable version v{{version}} available", { version: updateInfo.version })
        : t("v{{version}} available", { version: updateInfo.version });

  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-sky-400/20 bg-sky-500/10 px-4 py-1.5 text-xs text-sky-100">
      <span>{text}</span>
      <Button variant="ghost" size="sm" onClick={() => setUpdateDialogOpen(true)}>
        {t("View Update")}
      </Button>
    </div>
  );
}
