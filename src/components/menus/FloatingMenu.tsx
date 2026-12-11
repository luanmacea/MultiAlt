import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { revealItem } from "../ui/fitToViewport";

/**
 * Menu flutuante de botão direito (jogos, favoritos, servidores, aba Webview).
 * Vai num portal no `<body>`, cabe na janela, fecha com Escape (pela pilha),
 * com um clique fora, e devolve o foco a quem o tinha. Não fecha sozinho ao
 * escolher um item: quem chama decide (os menus da Server List embrulham cada
 * escolha num "escolher e fechar").
 *
 * Tem teto de altura (a janela menos as margens) e rola por dentro: em janela
 * baixa ou com zoom do Windows, os itens de baixo continuam alcançáveis.
 */
export type MenuTone = "primary" | "danger" | "warn";

const EDGE = 8;
const FALLBACK_WIDTH = 200;
const FALLBACK_HEIGHT = 160;
const ITEM_SELECTOR = "button.ui-menu-item:not([disabled])";

/** Setas, Home e End entre os botões habilitados do menu (`currentTarget`). */
export function moveFocusWithArrows(event: KeyboardEvent<HTMLElement>) {
  const { key } = event;
  if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(ITEM_SELECTOR));
  if (items.length === 0) return;
  event.preventDefault();
  const last = items.length - 1;
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  let next: number;
  if (key === "Home") next = 0;
  else if (key === "End") next = last;
  else if (key === "ArrowDown") next = at === -1 || at === last ? 0 : at + 1;
  else next = at <= 0 ? last : at - 1;
  items[next].focus();
  revealItem(items[next]);
}

function fitInside(start: number, size: number, room: number): number {
  return Math.max(EDGE, Math.min(start, room - size - EDGE));
}

export function FloatingMenu({
  x,
  y,
  onClose,
  testId,
  children,
}: {
  x: number;
  y: number;
  onClose: () => void;
  testId?: string;
  children: ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState({ left: x, top: y });

  useEscapeStack(true, onClose);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const width = menu?.offsetWidth || FALLBACK_WIDTH;
    const height = menu?.offsetHeight || FALLBACK_HEIGHT;
    setSpot({
      left: fitInside(x, width, window.innerWidth),
      top: fitInside(y, height, window.innerHeight),
    });
  }, [x, y]);

  // Foco: entra no menu ao abrir; ao fechar, volta para quem tinha — a não ser
  // que o item escolhido tenha levado o foco para outro lugar (um prompt).
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const before = document.activeElement;
    menu?.focus({ preventScroll: true });
    return () => {
      const now = document.activeElement;
      const lost = !now || now === document.body || (menu !== null && menu.contains(now));
      if (lost && before instanceof HTMLElement && before.isConnected && before !== document.body) {
        before.focus({ preventScroll: true });
      }
    };
  }, []);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const onPress = (event: MouseEvent) => {
      const menu = menuRef.current;
      if (menu && event.target instanceof Node && menu.contains(event.target)) return;
      closeRef.current();
    };
    document.addEventListener("mousedown", onPress);
    return () => document.removeEventListener("mousedown", onPress);
  }, []);

  return createPortal(
    <div
      ref={menuRef}
      tabIndex={-1}
      data-testid={testId}
      className="ui-menu ui-menu-floating fixed z-[60] animate-scale-in"
      style={{ left: spot.left, top: spot.top, maxHeight: `calc(100vh - ${2 * EDGE}px)`, overflowY: "auto" }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={moveFocusWithArrows}
    >
      {children}
    </div>,
    document.body
  );
}

export function MenuButton({
  icon,
  label,
  title,
  tone,
  shortcut,
  disabled = false,
  onSelect,
}: {
  icon?: ReactNode;
  /** Já traduzido por quem chama. */
  label: string;
  title?: string;
  tone?: MenuTone;
  shortcut?: string;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className="ui-menu-item"
      data-tone={tone}
      title={title}
      disabled={disabled}
      aria-keyshortcuts={shortcut}
      onClick={onSelect}
    >
      <span className="ui-menu-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="ui-menu-label">{label}</span>
      {shortcut && (
        <kbd className="ui-menu-kbd" aria-hidden="true">
          {shortcut}
        </kbd>
      )}
    </button>
  );
}

export function MenuSeparator() {
  return <div role="separator" className="ui-menu-sep" />;
}
