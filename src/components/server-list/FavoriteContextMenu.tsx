import { Code2, Copy, Pencil, Play, Repeat, Server, Trash2 } from "lucide-react";
import { useTr } from "../../i18n/text";
import { FloatingMenu, MenuButton, MenuSeparator } from "../menus/FloatingMenu";

interface FavoriteContextMenuProps {
  x: number;
  y: number;
  onClose: () => void;
  onJoin: () => void;
  onRename: () => void;
  onRemove: () => void;
  onCopyPlaceId: () => void;
  onBrowseServers?: () => void;
  onBotting?: () => void;
  onScripts?: () => void;
}

const ICON_SIZE = 15;

/**
 * Right-click menu of a favorite (dialog grid and Choose Game rail). Items
 * whose callback is missing are left out; every item closes the menu.
 */
export function FavoriteContextMenu({
  x,
  y,
  onClose,
  onJoin,
  onRename,
  onRemove,
  onCopyPlaceId,
  onBrowseServers,
  onBotting,
  onScripts,
}: FavoriteContextMenuProps) {
  const t = useTr();
  const pick = (action: () => void) => () => {
    action();
    onClose();
  };
  const hasGameTools = Boolean(onBrowseServers || onBotting || onScripts);
  return (
    <FloatingMenu x={x} y={y} onClose={onClose} testId="favorite-context-menu">
      <MenuButton
        tone="primary"
        icon={<Play size={ICON_SIZE} strokeWidth={0} fill="currentColor" />}
        label={t("Join Game")}
        onSelect={pick(onJoin)}
      />
      <MenuButton icon={<Pencil size={ICON_SIZE} strokeWidth={1.8} />} label={t("Rename")} onSelect={pick(onRename)} />
      {hasGameTools && <MenuSeparator />}
      {onBrowseServers && (
        <MenuButton
          icon={<Server size={ICON_SIZE} strokeWidth={1.8} />}
          label={t("Browse servers")}
          onSelect={pick(onBrowseServers)}
        />
      )}
      {onBotting && (
        <MenuButton icon={<Repeat size={ICON_SIZE} strokeWidth={1.8} />} label={t("Auto Rejoin")} onSelect={pick(onBotting)} />
      )}
      {onScripts && (
        <MenuButton icon={<Code2 size={ICON_SIZE} strokeWidth={1.8} />} label={t("Scripts")} onSelect={pick(onScripts)} />
      )}
      <MenuSeparator />
      <MenuButton
        icon={<Copy size={ICON_SIZE} strokeWidth={1.8} />}
        label={t("Copy the Place ID")}
        onSelect={pick(onCopyPlaceId)}
      />
      <MenuButton
        tone="danger"
        icon={<Trash2 size={ICON_SIZE} strokeWidth={1.8} />}
        label={t("Remove")}
        onSelect={pick(onRemove)}
      />
    </FloatingMenu>
  );
}
