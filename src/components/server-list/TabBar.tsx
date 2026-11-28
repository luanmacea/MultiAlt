import { Clock, Gamepad2, Server, Star, type LucideIcon } from "lucide-react";
import { useTr } from "../../i18n/text";
import type { TabId } from "./types";

/** The dialog's tabs, in the order they are shown. */
const DIALOG_TABS: { id: TabId; label: string; Icon: LucideIcon }[] = [
  { id: "servers", label: "Servers", Icon: Server },
  { id: "games", label: "Games", Icon: Gamepad2 },
  { id: "favorites", label: "Favorites", Icon: Star },
  { id: "recent", label: "Recent", Icon: Clock },
];

/**
 * The Server List dialog's tab strip. A plain group of toggle buttons
 * (`aria-pressed`): the dialog mounts only the active tab.
 */
export function TabBar({ activeTab, onTabChange }: { activeTab: TabId; onTabChange: (id: TabId) => void }) {
  const t = useTr();
  return (
    <div role="group" aria-label={t("Server List")} className="ui-seg sl-tabs">
      {DIALOG_TABS.map(({ id, label, Icon }) => {
        const pressed = id === activeTab;
        return (
          <button
            key={id}
            type="button"
            aria-pressed={pressed}
            onClick={() => onTabChange(id)}
            className="ui-seg-item sl-tab inline-flex items-center gap-1.5"
          >
            <Icon size={14} strokeWidth={1.8} aria-hidden="true" />
            {t(label)}
          </button>
        );
      })}
    </div>
  );
}
