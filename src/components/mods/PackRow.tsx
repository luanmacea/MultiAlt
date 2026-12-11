import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { useTr } from "../../i18n/text";
import { Button } from "../ui/Button";
import { formatBytes, type ModsPack } from "./modsView";

/**
 * Uma linha da lista de pacotes: interruptor, nome, autor, tamanho e as setas
 * de ordem (o pacote mais abaixo vence quando dois mexem no mesmo arquivo).
 */
export function PackRow({
  pack,
  first,
  last,
  busy,
  onToggle,
  onMove,
  onRemove,
}: {
  pack: ModsPack;
  first: boolean;
  last: boolean;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}) {
  const t = useTr();
  const name = pack.meta.name || t("Unnamed pack");
  const details = [
    pack.meta.author ? t("by {{author}}", { author: pack.meta.author }) : "",
    pack.meta.version ? `v${pack.meta.version}` : "",
    t("{{count}} files", { count: pack.files }),
    formatBytes(pack.bytes),
  ].filter(Boolean);

  return (
    <li className="group flex items-center gap-3 border-b border-zinc-800/70 px-3 py-2 transition-colors last:border-b-0 hover:bg-zinc-800/30">
      <button
        type="button"
        role="switch"
        aria-checked={pack.enabled}
        aria-label={name}
        disabled={busy}
        onClick={() => onToggle(!pack.enabled)}
        className="shrink-0 disabled:opacity-50"
      >
        <span className="ui-switch" aria-hidden="true" data-on={pack.enabled ? "true" : "false"} />
      </button>
      <div className="min-w-0 flex-1">
        <div className={`truncate text-sm ${pack.enabled ? "text-zinc-100" : "text-zinc-500"}`}>{name}</div>
        <div className="truncate text-xs text-zinc-500">{details.join(" · ")}</div>
        {pack.meta.description ? (
          <div className="truncate text-xs text-zinc-600" title={pack.meta.description}>
            {pack.meta.description}
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1 opacity-70 transition-opacity group-hover:opacity-100">
        <Button size="sm" variant="ghost" iconOnly disabled={busy || first} onClick={() => onMove(-1)} aria-label={t("Move up")} title={t("Move up")}>
          <ArrowUp size={14} />
        </Button>
        <Button size="sm" variant="ghost" iconOnly disabled={busy || last} onClick={() => onMove(1)} aria-label={t("Move down")} title={t("Move down")}>
          <ArrowDown size={14} />
        </Button>
        <Button size="sm" variant="ghost" iconOnly disabled={busy} onClick={onRemove} aria-label={t("Delete pack")} title={t("Delete pack")}>
          <Trash2 size={14} />
        </Button>
      </div>
    </li>
  );
}
