import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { ChevronRight } from "lucide-react";
import { useTr } from "../../i18n/text";
import { fitToViewport, revealItem } from "../ui/fitToViewport";
import { HOVER_CLOSE_DELAY_MS, isHeadingToward, type Point, type Rect } from "../ui/hoverClose";

/**
 * Uma entrada do menu da conta (e do menu da página Scripts). Quem chama monta
 * a lista dentro de um contêiner `role="menu"`.
 *
 * Submenus ficam sempre no DOM; a classe `submenu-open` os abre (pelo mouse
 * ou pelo teclado). Pelo mouse, o submenu não fecha na hora em que o ponteiro
 * sai do item (dono, 07/12/2026): fecha `HOVER_CLOSE_DELAY_MS` depois, e voltar
 * ao item ou entrar no submenu cancela. Indo na diagonal até um item lá de
 * baixo do submenu, o ponteiro passa por cima de outros itens do menu pai:
 * enquanto ele vai na direção do submenu (`isHeadingToward`), esses itens não
 * o fecham nem abrem o submenu deles. Um submenu aberto por vez em cada nível
 * (`MenuLevel`).
 *
 * Lista longa (muitos grupos): o painel cabe na janela pelo `fitToViewport`
 * (sobe e ganha teto) e quem rola é a lista interna `.ui-menu-scroll`, nunca o
 * painel — senão a ponte de hover (`::before`, fora do painel) seria cortada e
 * o submenu fecharia no caminho do mouse. O invólucro não é `relative`: o
 * painel se posiciona pelo `.ui-menu` de fora, e assim escapa da lista que
 * rola do menu pai.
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

// ---------------------------------------------------------------------------
// Um nível do menu: quem está com o submenu aberto pelo mouse
// ---------------------------------------------------------------------------

interface SubmenuHandle {
  /** Fecha o submenu aberto pelo mouse, sem esperar. */
  closeNow: () => void;
  /** Abre pelo mouse, se o ponteiro ainda estiver no item. */
  openIfHovered: () => void;
  panelRect: () => Rect | null;
  side: () => "left" | "right";
}

class MenuLevel {
  active: SubmenuHandle | null = null;
  pending: SubmenuHandle | null = null;
  /** Onde o ponteiro saiu do submenu aberto (a ponta do triângulo). */
  exit: Point | null = null;

  /** O ponteiro está num item deste nível (`me`: o submenu dele, se tiver). Pode tomar a vez? */
  claim(me: SubmenuHandle | null, at: Point): boolean {
    const active = this.active;
    if (!active || active === me) {
      this.pending = null;
      return true;
    }
    const panel = active.panelRect();
    if (this.exit && panel && isHeadingToward(this.exit, at, panel, active.side())) {
      // A caminho do submenu aberto: este item espera a vez.
      this.pending = me;
      return false;
    }
    active.closeNow();
    this.pending = null;
    return true;
  }

  /** O submenu aberto fechou pelo tempo: quem esperava a vez abre agora. */
  released(me: SubmenuHandle) {
    if (this.active !== me) return;
    this.active = null;
    this.exit = null;
    const next = this.pending;
    this.pending = null;
    next?.openIfHovered();
  }

  forget(me: SubmenuHandle) {
    if (this.active === me) {
      this.active = null;
      this.exit = null;
    }
    if (this.pending === me) this.pending = null;
  }
}

/** O nível de cima (só um menu de contexto aberto por vez); cada submenu cria o seu. */
const rootLevel = new MenuLevel();
const MenuLevelContext = createContext<MenuLevel>(rootLevel);

const pointOf = (event: MouseEvent): Point => ({ x: event.clientX, y: event.clientY });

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
      revealItem(target);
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
  const level = useContext(MenuLevelContext);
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
    <div
      role="menuitem"
      tabIndex={0}
      className={itemClasses(item)}
      onClick={run}
      onKeyDown={onKeyDown}
      onMouseEnter={(event) => level.claim(null, pointOf(event))}
      onMouseMove={(event) => level.claim(null, pointOf(event))}
    >
      <ItemBody item={item} />
    </div>
  );
}

function SubmenuItem({ item, close }: { item: MenuItem; close: () => void }) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const level = useContext(MenuLevelContext);
  const childLevel = useMemo(() => new MenuLevel(), []);
  const [expanded, setExpanded] = useState(false);
  const [hovered, setHovered] = useState(false);
  const open = expanded || hovered;
  const [side, setSide] = useState<"left" | "right">("right");
  const sideRef = useRef(side);
  sideRef.current = side;
  const focusFirstPending = useRef(false);
  const pointerInside = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopCloseTimer = () => {
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };

  // Identidade fixa: o nível guarda a alça entre renders.
  const handleRef = useRef<SubmenuHandle | null>(null);
  if (handleRef.current === null) {
    const self: SubmenuHandle = {
      closeNow: () => {
        stopCloseTimer();
        setHovered(false);
        level.forget(self);
      },
      openIfHovered: () => {
        if (pointerInside.current) openByPointer();
      },
      panelRect: () => panelRef.current?.getBoundingClientRect() ?? null,
      side: () => sideRef.current,
    };
    handleRef.current = self;
  }
  const handle = handleRef.current;

  useEffect(
    () => () => {
      stopCloseTimer();
      level.forget(handle);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  function openByPointer() {
    stopCloseTimer();
    measureSide();
    level.active = handle;
    level.exit = null;
    setHovered(true);
  }

  const onPointerEnter = (event: MouseEvent<HTMLDivElement>) => {
    pointerInside.current = true;
    stopCloseTimer();
    if (level.active === handle) {
      level.exit = null;
      return;
    }
    if (level.claim(handle, pointOf(event))) openByPointer();
  };

  const onPointerMove = (event: MouseEvent<HTMLDivElement>) => {
    // Esperando a vez (outro submenu aberto, ponteiro a caminho dele): mexer aqui pode liberar.
    if (level.active === handle || !pointerInside.current) return;
    if (level.claim(handle, pointOf(event))) openByPointer();
  };

  const onPointerLeave = (event: MouseEvent<HTMLDivElement>) => {
    pointerInside.current = false;
    if (level.pending === handle) level.pending = null;
    if (level.active !== handle) return;
    level.exit = pointOf(event);
    stopCloseTimer();
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      setHovered(false);
      level.released(handle);
    }, HOVER_CLOSE_DELAY_MS);
  };

  const measureSide = () => {
    const trigger = triggerRef.current ?? null;
    if (!trigger) return;
    const right = trigger.getBoundingClientRect().right;
    setSide(right + SUBMENU_WIDTH + SUBMENU_MARGIN > window.innerWidth ? "left" : "right");
  };

  const fit = () => {
    const panel = panelRef.current;
    if (!panel) return;
    fitToViewport(panel, {
      anchor: triggerRef.current,
      placement: "side-top",
      scroller: listRef.current,
      // O menu da conta (z-50, na raiz) e o da página Scripts (portal) ficam por cima da barra de título.
      belowTitleBar: false,
    });
  };

  // Já aberto (classe aplicada), mede e cabe na janela; o menu pai rolando ou a
  // janela mudando de tamanho medem de novo. Rolar a própria lista não conta.
  useLayoutEffect(() => {
    if (!open) return;
    fit();
    const onScroll = (event: Event) => {
      const panel = panelRef.current;
      if (panel && event.target instanceof Node && panel.contains(event.target)) return;
      fit();
    };
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", fit);
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", fit);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, side]);

  useEffect(() => {
    if (!expanded || !focusFirstPending.current) return;
    focusFirstPending.current = false;
    const first = panelRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus();
    revealItem(first);
  }, [expanded]);

  const openFromKeyboard = () => {
    measureSide();
    focusFirstPending.current = true;
    if (expanded) {
      // Já aberto: o efeito não roda de novo, então foca aqui.
      focusFirstPending.current = false;
      const first = panelRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
      first?.focus();
      revealItem(first);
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
    <div
      ref={wrapperRef}
      className="submenu-trigger"
      onMouseEnter={onPointerEnter}
      onMouseMove={onPointerMove}
      onMouseLeave={onPointerLeave}
    >
      <div
        ref={triggerRef}
        role="menuitem"
        tabIndex={0}
        aria-haspopup="menu"
        aria-expanded={open}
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
        className={`ui-menu ui-menu-sub submenu-panel ${open ? "submenu-open" : "hidden"}`}
        onKeyDown={onPanelKeyDown}
      >
        <div ref={listRef} role="none" className="ui-menu-scroll">
          <MenuLevelContext.Provider value={childLevel}>
            {(item.submenu ?? []).map((child, index) => (
              <MenuItemView key={`${index}-${child.label}`} item={child} close={close} />
            ))}
          </MenuLevelContext.Provider>
        </div>
      </div>
    </div>
  );
}

export function MenuItemView({ item, close }: { item: MenuItem; close: () => void }) {
  if (item.separator) return <div role="separator" className="ui-menu-sep" />;
  if (item.submenu) return <SubmenuItem item={item} close={close} />;
  return <LeafItem item={item} close={close} />;
}
