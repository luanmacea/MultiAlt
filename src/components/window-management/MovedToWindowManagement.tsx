import { ArrowRight, LayoutGrid } from "lucide-react";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import { Button } from "../ui/Button";

/**
 * O aviso que fica onde as opções de janela moravam (Console, Settings ›
 * Optimization, Settings › Watcher), para quem já as conhecia achar o lugar
 * novo. `what`: o que mudou de lugar, já traduzido.
 */
export function MovedToWindowManagement({ what }: { what: string }) {
  const t = useTr();
  const store = useStore();
  return (
    <div className="wm-moved" role="note" data-testid="moved-to-window-management">
      <LayoutGrid size={15} strokeWidth={1.8} aria-hidden="true" className="wm-moved-icon" />
      <p className="wm-moved-text">{t("{{what}} moved to Window management.", { what })}</p>
      <Button size="sm" variant="ghost" onClick={() => store.setActivePage("windows")}>
        {t("Open")}
        <ArrowRight size={13} strokeWidth={2} aria-hidden="true" />
      </Button>
    </div>
  );
}
