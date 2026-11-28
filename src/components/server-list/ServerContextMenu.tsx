import { Copy, MapPin, Play } from "lucide-react";
import { useTr } from "../../i18n/text";
import { FloatingMenu, MenuButton, MenuSeparator } from "../menus/FloatingMenu";
import type { ServerData } from "./types";

interface ServerContextMenuProps {
  x: number;
  y: number;
  server: ServerData;
  onClose: () => void;
  onJoin: () => void;
  onCopyJobId: () => void;
  onLoadRegion: () => void;
}

/** Right-click menu of a row in the dialog's server table. Every item closes it. */
export function ServerContextMenu({ x, y, onClose, onJoin, onCopyJobId, onLoadRegion }: ServerContextMenuProps) {
  const t = useTr();
  const pick = (action: () => void) => () => {
    action();
    onClose();
  };
  return (
    <FloatingMenu x={x} y={y} onClose={onClose} testId="server-context-menu">
      <MenuButton
        tone="primary"
        icon={<Play size={15} strokeWidth={0} fill="currentColor" />}
        label={t("Join Server")}
        onSelect={pick(onJoin)}
      />
      <MenuButton icon={<Copy size={15} strokeWidth={1.8} />} label={t("Copy the Job ID")} onSelect={pick(onCopyJobId)} />
      <MenuSeparator />
      <MenuButton icon={<MapPin size={15} strokeWidth={1.8} />} label={t("Load Region")} onSelect={pick(onLoadRegion)} />
    </FloatingMenu>
  );
}
