import { useStore } from "../../store";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent } from "react";
import { useTr } from "../../i18n/text";
import { Plus, Users } from "lucide-react";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { AccountLiveStateProvider } from "../../hooks/useAccountLiveState";
import { COOKIE_PATTERN } from "../../utils/cookies.ts";
import { AddAccountDialog } from "../dialogs/AddAccountDialog";
import { AccountListHeader, accountListTemplate } from "./AccountListHeader";
import { GroupSection } from "./GroupSection";
import { USAGE_COLUMNS, fitAccountListColumns, useAccountListColumns } from "./accountListColumns";
import type { UsageKind } from "./AccountUsage";
import { useAccountListView } from "./accountListView";
import { AccountDragProvider, useAccountDragController } from "./useAccountDrag";

/** Quanto o mouse anda antes de o clique virar caixa de seleção. */
const MARQUEE_THRESHOLD = 4;

/** Os cookies de um texto solto na lista, na ordem em que aparecem. */
function cookiesIn(text: string): string[] {
  const finder = new RegExp(COOKIE_PATTERN.source, "g");
  return Array.from(text.matchAll(finder), (match) => match[0]);
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Marquee {
  originX: number;
  originY: number;
  base: Set<number>;
  active: boolean;
}

function touches(a: Box, b: Box): boolean {
  return a.left <= b.right && b.left <= a.right && a.top <= b.bottom && b.top <= a.bottom;
}

/** A lista de contas: grupos, teclado, seleção por caixa e o drop de cookies. */
export function AccountList() {
  const store = useStore();
  const t = useTr();
  const [view] = useAccountListView();
  const [chosenColumns, setColumnVisible] = useAccountListColumns();
  const [addOpen, setAddOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { preview, actions } = useAccountDragController(scrollRef, view === "list" ? "list" : "grid");

  const storeRef = useRef(store);
  storeRef.current = store;

  // Largura útil e barra de rolagem: decidem as colunas que cabem e o recuo
  // do cabeçalho de colunas (que fica fora da rolagem).
  const [listWidth, setListWidth] = useState(0);
  const [scrollbar, setScrollbar] = useState(0);
  // O contêiner só existe quando há lista: guardado também em estado para o
  // observador de tamanho começar quando ele aparece.
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const attachScroll = (node: HTMLDivElement | null) => {
    scrollRef.current = node;
    setScrollEl(node);
  };
  useLayoutEffect(() => {
    if (!scrollEl) return;
    const measure = () => {
      setListWidth(scrollEl.clientWidth);
      setScrollbar(Math.max(0, scrollEl.offsetWidth - scrollEl.clientWidth));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, [scrollEl]);
  const fittedColumns = useMemo(() => fitAccountListColumns(chosenColumns, listWidth), [chosenColumns, listWidth]);
  // Grade de cards: as colunas de uso ligadas viram uma linha no card (sem leitura nova).
  const cardUsage = useMemo(
    () => USAGE_COLUMNS.filter((column) => chosenColumns.has(column)) as UsageKind[],
    [chosenColumns]
  );

  // Escape limpa a seleção. Fica na base da pilha (registrada ao montar), não
  // reage a Escape dentro de campos nem ao Voltar do mouse.
  useEscapeStack(true, () => storeRef.current.deselectAll(), { ignoreFromFields: true, closesOnBack: false });

  // ---- Seleção por caixa ----
  const marqueeRef = useRef<Marquee | null>(null);
  const swallowClickRef = useRef(false);
  const [marqueeBox, setMarqueeBox] = useState<Box | null>(null);

  const contentPoint = (clientX: number, clientY: number) => {
    const el = scrollRef.current!;
    const frame = el.getBoundingClientRect();
    return { x: clientX - frame.left + el.scrollLeft, y: clientY - frame.top + el.scrollTop };
  };

  const contentBox = (node: Element): Box => {
    const el = scrollRef.current!;
    const frame = el.getBoundingClientRect();
    const r = node.getBoundingClientRect();
    const left = r.left - frame.left + el.scrollLeft;
    const top = r.top - frame.top + el.scrollTop;
    return { left, top, right: left + r.width, bottom: top + r.height };
  };

  const finishMarquee = (keepClick: boolean) => {
    const current = marqueeRef.current;
    marqueeRef.current = null;
    setMarqueeBox(null);
    if (keepClick && current?.active) swallowClickRef.current = true;
  };

  useEffect(() => {
    const onMove = (event: globalThis.MouseEvent) => {
      const current = marqueeRef.current;
      const el = scrollRef.current ?? null;
      if (!current || !el) return;
      if ((event.buttons & 1) === 0) {
        finishMarquee(false);
        return;
      }
      const point = contentPoint(event.clientX, event.clientY);
      const dx = Math.abs(point.x - current.originX);
      const dy = Math.abs(point.y - current.originY);
      if (!current.active && dx <= MARQUEE_THRESHOLD && dy <= MARQUEE_THRESHOLD) return;
      current.active = true;
      const box: Box = {
        left: Math.min(point.x, current.originX),
        top: Math.min(point.y, current.originY),
        right: Math.max(point.x, current.originX),
        bottom: Math.max(point.y, current.originY),
      };
      const s = storeRef.current;
      const listed = new Set(s.orderedUserIds);
      const picked = new Set(current.base);
      for (const node of el.querySelectorAll<HTMLElement>("[data-account-row='true']")) {
        const id = Number(node.dataset.userId);
        if (listed.has(id) && touches(box, contentBox(node))) picked.add(id);
      }
      for (const head of el.querySelectorAll<HTMLElement>("[data-group-header='true']")) {
        const region = head.closest("[data-dnd-group]");
        if (region?.getAttribute("data-dnd-collapsed") !== "true") continue;
        if (!touches(box, contentBox(head))) continue;
        const group = s.groups.find((g) => g.key === head.dataset.groupKey);
        group?.accounts.forEach((account) => picked.add(account.UserID));
      }
      s.setSelectedIds(picked);
      setMarqueeBox(box);
    };
    const onUp = () => {
      if (marqueeRef.current) finishMarquee(true);
    };
    const onCancel = () => {
      if (marqueeRef.current) finishMarquee(false);
    };
    document.addEventListener("mousemove", onMove, false);
    document.addEventListener("mouseup", onUp);
    document.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onCancel);
    return () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onCancel);
    };
    // As funções acima só leem refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startMarquee = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    swallowClickRef.current = false;
    const container = event.currentTarget;
    const target = event.target as HTMLElement;
    const withModifier = event.ctrlKey || event.metaKey || event.shiftKey;
    if (target.closest("[draggable='true']")) return;
    if (target !== container && target.closest("button, a, input, textarea, select, [role='checkbox']")) return;
    if (!withModifier && target.closest("[data-drag-source]")) return;
    const onBackground =
      target === container ||
      target.getAttribute("data-account-row") === "true" ||
      Boolean(target.closest("[data-row-marquee-surface]"));
    if (!onBackground) return;
    event.preventDefault();
    container.focus({ preventScroll: true });
    const origin = contentPoint(event.clientX, event.clientY);
    marqueeRef.current = {
      originX: origin.x,
      originY: origin.y,
      base: event.ctrlKey || event.metaKey ? new Set(store.selectedIds) : new Set(),
      active: false,
    };
  };

  // ---- Teclado ----
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !event.altKey) {
      event.preventDefault();
      store.navigateSelection(event.key === "ArrowUp" ? "up" : "down", event.shiftKey);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      store.selectAll();
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      const ids = store.orderedUserIds;
      if (ids.length === 0) return;
      event.preventDefault();
      store.selectSingle(event.key === "Home" ? ids[0] : ids[ids.length - 1]);
    }
  };

  // ---- Fundo da lista ----
  const onBackgroundClick = (event: MouseEvent<HTMLDivElement>) => {
    if (swallowClickRef.current) {
      swallowClickRef.current = false;
      return;
    }
    if (event.target === event.currentTarget) store.deselectAll();
  };
  const onBackgroundContext = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    store.deselectAll();
    store.openContextMenu(event.clientX, event.clientY);
  };

  // ---- Texto solto (cookies) ----
  const onDragOver = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
  };
  const onDrop = async (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    const text = event.dataTransfer?.getData("text/plain") ?? "";
    for (const cookie of cookiesIn(text)) {
      await store.addAccountByCookie(cookie);
    }
  };

  if (store.accounts.length === 0 && !store.searchQuery) {
    return (
      <div
        data-tour="accounts-list"
        onDragOver={onDragOver}
        onDrop={(e) => void onDrop(e)}
        className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center"
      >
        <Users size={36} strokeWidth={1.4} aria-hidden="true" className="theme-muted" />
        <p className="text-[15px] font-semibold text-[color:var(--panel-fg)]">{t("The list is empty")}</p>
        <p className="inline-flex flex-wrap items-center justify-center gap-1.5 text-[13px] theme-muted">
          <span>{t("Click")}</span>
          <button
            type="button"
            data-tour="empty-add"
            onClick={() => setAddOpen(true)}
            className="ui-btn ui-btn-tinted ui-btn-sm inline-flex items-center gap-1"
          >
            <Plus size={13} aria-hidden="true" />
            {t("Add")}
          </button>
          <span>{t("or drag a cookie in here")}</span>
        </p>
        <AddAccountDialog open={addOpen} onClose={() => setAddOpen(false)} />
      </div>
    );
  }

  if (store.groups.length === 0 && store.searchQuery) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-[13px] theme-muted">
        <p>
          {t("Nothing matches")} <span className="text-[color:var(--panel-fg)]">{`“${store.searchQuery}”`}</span>
        </p>
      </div>
    );
  }

  const frameStyle = {
    "--acct-cols": accountListTemplate(fittedColumns),
    "--acct-sbw": `${scrollbar}px`,
  } as CSSProperties;

  return (
    <div className="flex min-h-0 flex-1 flex-col" style={frameStyle}>
      {view === "list" ? (
        <AccountListHeader columns={fittedColumns} chosen={chosenColumns} onToggleColumn={setColumnVisible} />
      ) : null}
      <div
        ref={attachScroll}
        role="listbox"
        aria-multiselectable="true"
        aria-label={t("Accounts")}
        tabIndex={0}
        data-tour="accounts-list"
        data-view={view === "list" ? "list" : "grid"}
        onKeyDown={onKeyDown}
        onMouseDown={startMarquee}
        onClick={onBackgroundClick}
        onContextMenu={onBackgroundContext}
        onDragOver={onDragOver}
        onDrop={(e) => void onDrop(e)}
        className="acct-scroll relative min-h-0 flex-1 overflow-y-auto pt-3 pb-6 outline-none"
      >
        <AccountLiveStateProvider>
          <AccountDragProvider actions={actions} preview={preview}>
            {store.groups.map((group) => (
              <GroupSection
                key={group.key}
                group={group}
                collapsed={store.collapsedGroups.has(group.key)}
                onToggle={() => store.toggleGroup(group.key)}
                columns={fittedColumns}
                cardUsage={cardUsage}
              />
            ))}
          </AccountDragProvider>
        </AccountLiveStateProvider>
        {marqueeBox ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute z-20 rounded-sm border border-[var(--accent-color)] bg-[var(--accent-color)]/15"
            style={{
              left: marqueeBox.left,
              top: marqueeBox.top,
              width: marqueeBox.right - marqueeBox.left,
              height: marqueeBox.bottom - marqueeBox.top,
            }}
          />
        ) : null}
      </div>
    </div>
  );
}
