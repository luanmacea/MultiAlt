import { useState, useRef, useLayoutEffect, useEffect, type ReactNode } from "react";
import { useTr } from "../../i18n/text";
import { createPortal } from "react-dom";
import { Crosshair, MoreHorizontal, PowerOff } from "lucide-react";
import { useEscapeStack } from "../../hooks/useEscapeStack";

/** Item a mais no topo do menu (07/12/2026: Try now / Stop / Dismiss da reconexão). */
export interface RowMenuItem {
  key: string;
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  title?: string;
  /** Nome acessível, quando o texto à vista não basta ("Dismiss alpha"). */
  ariaLabel?: string;
  disabled?: boolean;
}

/**
 * Menu "⋯" no fim de cada linha da lista "Em jogo": Focus e Close. Antes eram
 * dois botões de texto que comiam ~140 px da linha e deixavam o nome cortado.
 *
 * "Close" mantém o clique duplo da linha: o primeiro clique só arma o item
 * ("Close?", menu aberto) e o segundo fecha o cliente. Fechar o menu (Escape,
 * clique fora, Tab) desarma. Teclado: Enter/Espaço/seta abrem; setas, Home e End
 * andam; Escape fecha e devolve o foco ao botão.
 */
export function RowActionsMenu({
  name,
  closeArmed,
  closeDisabled = false,
  onFocusClient,
  onArmClose,
  onConfirmClose,
  onDismiss,
  extraItems = [],
}: {
  name: string;
  closeArmed: boolean;
  closeDisabled?: boolean;
  onFocusClient: () => void;
  onArmClose: () => void;
  onConfirmClose: () => void;
  /** O menu fechou: a linha desarma o "Close?". */
  onDismiss: () => void;
  /** Ações do estado da linha, antes de Focus e Close (separadas por um fio). */
  extraItems?: RowMenuItem[];
}) {
  const t = useTr();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  function close(returnFocus = true) {
    setOpen(false);
    onDismiss();
    if (returnFocus) buttonRef.current?.focus();
  }

  useEscapeStack(open, () => close());

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      close(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const anchor = buttonRef.current?.getBoundingClientRect();
      const menu = menuRef.current?.getBoundingClientRect();
      if (!anchor) return;
      const width = menu?.width || 170;
      const height = menu?.height || 0;
      const margin = 8;
      const left = Math.min(window.innerWidth - margin - width, Math.max(margin, anchor.right - width));
      const below = anchor.bottom + 4;
      const top = below + height > window.innerHeight - margin ? Math.max(margin, anchor.top - 4 - height) : below;
      setPos({ top, left });
    }
    place();
    const raf = requestAnimationFrame(place);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  // Abre com o foco no primeiro item. Só depois de posicionado: enquanto o menu
  // está `visibility: hidden` (antes do `place()`), o navegador recusa o foco.
  const positioned = pos !== null;
  useEffect(() => {
    if (!open || !positioned) return;
    menuRef.current?.querySelector<HTMLButtonElement>("[role='menuitem']")?.focus();
  }, [open, positioned]);

  function onMenuKey(e: React.KeyboardEvent) {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("[role='menuitem']") ?? [])];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = e.key === "ArrowDown" ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
      items[next]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      items[e.key === "Home" ? 0 : items.length - 1]?.focus();
    } else if (e.key === "Tab") {
      close(false);
    }
  }

  const itemClass =
    "flex w-full min-h-[28px] items-center gap-2 rounded-md px-2 text-start text-[12px] hover:bg-[var(--row-hover)] focus:bg-[var(--row-hover)] outline-none disabled:opacity-50 disabled:cursor-not-allowed";

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={t("More actions for {{name}}", { name })}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t("More actions")}
        data-testid="row-actions"
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className="session-row-btn !px-0 w-7 justify-center shrink-0"
      >
        <MoreHorizontal size={15} strokeWidth={2} aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={t("Actions for {{name}}", { name })}
            onKeyDown={onMenuKey}
            className="theme-modal-scope theme-panel fixed z-[999] min-w-[170px] max-w-[260px] rounded-lg border theme-border p-1 shadow-xl animate-scale-in"
            // Teto da janela e rolagem por dentro (regra em ui/fitToViewport.ts).
            style={
              pos
                ? { top: pos.top, left: pos.left, maxHeight: "calc(100vh - 16px)", overflowY: "auto" }
                : { top: 0, left: 0, visibility: "hidden" }
            }
          >
            {extraItems.map((item) => (
              <button
                key={item.key}
                type="button"
                role="menuitem"
                title={item.title}
                aria-label={item.ariaLabel}
                disabled={item.disabled}
                onClick={() => {
                  close();
                  item.onSelect();
                }}
                className={`${itemClass} text-[var(--panel-fg)]`}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
            {extraItems.length > 0 && <div role="separator" className="my-1 border-t theme-border" />}
            <button
              type="button"
              role="menuitem"
              title={t("Bring this client's window to the front")}
              onClick={() => {
                close();
                onFocusClient();
              }}
              className={`${itemClass} text-[var(--panel-fg)]`}
            >
              <Crosshair size={13} strokeWidth={1.5} aria-hidden="true" className="shrink-0 theme-muted" />
              {t("Focus")}
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={closeDisabled}
              title={closeArmed ? t("Click again to close this client") : t("Close this account's Roblox client")}
              onClick={() => {
                if (closeArmed) {
                  close();
                  onConfirmClose();
                } else {
                  onArmClose();
                }
              }}
              className={`${itemClass} ${closeArmed ? "bg-[#dc2626] text-white hover:!bg-[#dc2626] focus:!bg-[#dc2626]" : "text-red-400"}`}
            >
              <PowerOff size={13} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
              {closeArmed ? t("Close?") : t("Close")}
            </button>
          </div>,
          document.body
        )}
    </>
  );
}
