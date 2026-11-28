import { Braces, FolderTree, LayoutDashboard, SquareTerminal } from "lucide-react";
import { useTr } from "../../i18n/text";
import { proFeature } from "../../pro/catalog";
import { ProBadge } from "../../pro/ProBadge";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";

/**
 * The classic JavaScript screen (free build, or PRO without an active license)
 * stays as it was; this strip above it names what the PRO JavaScript workspace
 * adds, each part with the PRO tag, and opens the upgrade dialog. It never hides
 * the classic screen and has none of the PRO code.
 */
export function JsWorkspaceProHint() {
  const t = useTr();
  const info = proFeature("js_editor");
  const parts = [
    { label: "Explorer", Icon: FolderTree },
    { label: "Global functions", Icon: Braces },
    { label: "Dashboard", Icon: LayoutDashboard },
    { label: "Terminal", Icon: SquareTerminal },
  ];
  return (
    <div className="scr-ws-hint" data-testid="js-workspace-pro-hint" role="note">
      <div className="scr-ws-hint-text">
        <span className="scr-ws-hint-title">
          {t(info.title)}
          <ProBadge />
        </span>
        <span className="scr-ws-hint-desc">{t(info.description)}</span>
      </div>
      <div className="scr-ws-hint-parts">
        {parts.map(({ label, Icon }) => (
          <button
            key={label}
            type="button"
            className="scr-ws-hint-part"
            title={t(info.description)}
            onClick={() => openUpgradeDialog("js_editor")}
          >
            <Icon size={13} strokeWidth={1.9} aria-hidden="true" />
            {t(label)}
            <ProBadge />
          </button>
        ))}
      </div>
    </div>
  );
}
