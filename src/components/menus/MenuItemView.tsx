import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { useTr } from "../../i18n/text";

/**
 * Uma entrada do menu da conta (e do menu da página Scripts). Quem chama monta
 * a lista dentro de um contêiner `role="menu"`.
 *
 * Submenus ficam sempre no DOM: o CSS os abre no hover do invólucro
 * (`.submenu-trigger:hover > .submenu-panel`) e a classe `submenu-open` os
 * abre pelo teclado.
 */
export interface MenuItem {
  label: string;
  /** Pode ser assíncrona; o retorno é ignorado e o menu fecha na hora. */
  action?: () => void;
  separator?: boolean;
  submenu?: MenuItem[];
  /** Quem monta a lista filtra (só com o modo dev); aqui não muda nada. */
  devOnly?: boolean;
  icon?: ReactNode;
  tone?: "danger" | "warn";
  shortcut?: string;
  /** Legado; prefira `tone`. */
  className?: string;
}

const SUBMENU_WIDTH = 220;
const SUBMENU_MARGIN = 8;

function itemClasses(item: MenuItem): string {
  return [
    "ui-menu-item",
    item.tone === "danger" ? "ui-menu-danger" : "",
    item.tone === "warn" ? "ui-menu-warn" : "",
    item.className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** O alvo de foco de um irmão da lista: o item, ou o gatilho de um submenu. */
function focusTargetOf(node: Element): HTMLElement | null {
  if (node.getAttribute("role") === "menuitem") return node as HTMLElement;
  if (node.classList.contains("submenu-trigger")) {
    const trigger = node.firstElementChild;
    return trigger instanceof HTMLElement ? trigger : null;
  }
  return null;
}

/** Foco no próximo/anterior irmão navegável; nas pontas, fica onde está. */
function focusSibling(from: Element, direction: "next" | "previous") {
  let node = direction === "next" ? from.nextElementSibling : from.previousElementSibling;
  while (node) {
    const target = focusTargetOf(node);
    if (target) {
      target.focus();
      return;
    }
    node = direction === "next" ? node.nextElementSibling : node.previousElementSibling;
  }
}

function ItemBody({ item, children }: { item: MenuItem; children?: ReactNode }) {
  const t = useTr();
  return (
    <>
      <span className="ui-menu-icon" aria-hidden="true">
        {item.icon}
      </span>
      <span className="ui-menu-label">{t(item.label)}</span>
      {item.shortcut && (
        <kbd className="ui-menu-kbd" aria-hidden="true">
          {item.shortcut}
        </kbd>
      )}
      {children}
    </>
  );
}

function LeafItem({ item, close }: { item: MenuItem; close: () => void }) {
  const run = () => {
    void item.action?.();
    close();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case "Enter":
      case " ":
        event.preventDefault();
        run();
        break;
      case "ArrowDown":
      case "ArrowUp":
        event.preventDefault();
        focusSibling(event.currentTarget, event.key === "ArrowDown" ? "next" : "previous");
        break;
    }
  };

  return (
    <div role="menuitem" tabIndex={0} className={itemClasses(item)} onClick={run} onKeyDown={onKeyDown}>
      <ItemBody item={item} />
    </div>
  );
}

function SubmenuItem({ item, close }: { item: MenuItem; close: () => void }) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [side, setSide] = useState<"left" | "right">("right");
  const focusFirstPending = useRef(false);

  const measureSide = () => {
    const trigger = triggerRef.current ?? null;
    if (!trigger) return;
    const right = trigger.getBoundingClientRect().right;
    setSide(right + SUBMENU_WIDTH + SUBMENU_MARGIN > window.innerWidth ? "left" : "right");
  };

  useEffect(() => {
    if (!expanded || !focusFirstPending.current) return;
    focusFirstPending.current = false;
    const first = panelRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus();
  }, [expanded]);

  const openFromKeyboard = () => {
    measureSide();
    focusFirstPending.current = true;
    if (expanded) {
      // Já aberto: o efeito não roda de novo, então foca aqui.
      focusFirstPending.current = false;
      panelRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
      return;
    }
    setExpanded(true);
  };

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case "Enter":
      case " ":
      case "ArrowRight":
        event.preventDefault();
        openFromKeyboard();
        break;
      case "ArrowDown":
      case "ArrowUp":
        event.preventDefault();
        if (wrapperRef.current) focusSibling(wrapperRef.current, event.key === "ArrowDown" ? "next" : "previous");
        break;
    }
  };

  const onPanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft") return;
    event.stopPropagation();
    setExpanded(false);
    triggerRef.current?.focus();
  };

  return (
    <div ref={wrapperRef} className="submenu-trigger relative" onMouseEnter={measureSide}>
      <div
        ref={triggerRef}
        role="menuitem"
        tabIndex={0}
        aria-haspopup="menu"
        aria-expanded={expanded}
        className={itemClasses(item)}
        onKeyDown={onTriggerKeyDown}
      >
        <ItemBody item={item}>
          <ChevronRight size={14} aria-hidden="true" className="ui-menu-chevron" />
        </ItemBody>
      </div>
      <div
        ref={panelRef}
        role="menu"
        data-side={side}
        className={`ui-menu ui-menu-sub submenu-panel ${expanded ? "submenu-open" : "hidden"}`}
        onKeyDown={onPanelKeyDown}
      >
        {(item.submenu ?? []).map((child, index) => (
          <MenuItemView key={`${index}-${child.label}`} item={child} close={close} />
        ))}
      </div>
    </div>
  );
}

export function MenuItemView({ item, close }: { item: MenuItem; close: () => void }) {
  if (item.separator) return <div role="separator" className="ui-menu-sep" />;
  if (item.submenu) return <SubmenuItem item={item} close={close} />;
  return <LeafItem item={item} close={close} />;
}
