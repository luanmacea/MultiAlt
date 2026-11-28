import { useTr } from "../../i18n/text";
import { proFeature } from "../../pro/catalog";
import { ProBadge } from "../../pro/ProBadge";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";

/**
 * Free build: the plain text box stays exactly as it was, and this one line
 * under it names what PRO adds to the script editor. It opens the upgrade
 * dialog; it is a quiet hint, not a wall.
 */
export function JsEditorProHint() {
  const t = useTr();
  const info = proFeature("js_editor");
  return (
    <button
      type="button"
      data-testid="js-editor-pro-hint"
      className="scr-pro-hint"
      title={t(info.description)}
      onClick={() => openUpgradeDialog("js_editor")}
    >
      <ProBadge />
      <span>{t(info.title)}</span>
    </button>
  );
}
