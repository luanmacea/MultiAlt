import { createContext, useContext, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { useStore, type StoreValue } from "../../store";
import { carriedIds, originTarget, resolveDropTarget, sameTarget, type DragView, type DropTarget } from "./accountDrag";
import { readDropGeometry } from "./dropGeometry";
import { createDragGhost, type DragGhost } from "./dragGhost";
import { tr } from "../../i18n/text";
import { captureFlip, playFlip } from "./listFlip";
import { lockedGroupIn } from "../../utils/accountListPrefs";
import { groupLabel } from "../../types";

/**
 * O arraste de contas da lista (grade e linhas), feito à mão com pointer
 * events. Desenho: o modo Avançado do AutoClicker (docs/features/ui-layout.md,
 * "Arrastar"). Regras puras em accountDrag.ts; a geometria em dropGeometry.ts.
 *
 * - Pegar: o mouse desce numa conta (o card inteiro; na linha, a alça e a
 *   célula do nome) e passa de `DRAG_THRESHOLD`; abaixo disso o gesto é o
 *   clique de sempre, que seleciona. Com Ctrl/Shift/Alt o mouse só mexe na
 *   seleção (e a caixa de seleção continua começando dali).
 * - O que vai: a conta pega — ou, se ela é uma das selecionadas, todas.
 * - Durante: as levadas somem do lugar, as outras deslizam (FLIP) e o vão de
 *   encaixe mostra onde elas cairiam; perto da borda a lista rola sozinha.
 * - Soltar aplica o destino do último movimento; fora da lista, ou Esc,
 *   desiste e tudo desliza de volta.
 */

export const DRAG_THRESHOLD = 4;
/** Faixa da borda de cima/de baixo que rola a lista, e a velocidade (px por quadro). */
const EDGE = 48;
const MIN_STEP = 1;
const MAX_STEP = 12;

export interface DragPreview {
  carried: ReadonlySet<number>;
  grabbedId: number;
  /** null: o cursor está fora da lista — soltar agora desiste (o vão volta à origem). */
  target: DropTarget | null;
  origin: DropTarget;
  /** Altura do vão: a da conta pega. */
  slotHeight: number;
}

export interface AccountDragActions {
  /** pointerdown numa conta: arma o arraste, que só começa depois do limiar. */
  armDrag(e: ReactPointerEvent<HTMLElement>, userId: number): void;
  /** Roda uma mudança de ordem e faz quem mudou de lugar deslizar até o lugar novo. */
  animateLayout(update: () => void): void;
}

const NO_ACTIONS: AccountDragActions = {
  armDrag: () => {},
  animateLayout: (update) => update(),
};

const ActionsContext = createContext<AccountDragActions>(NO_ACTIONS);
const PreviewContext = createContext<DragPreview | null>(null);

export function useAccountDragActions(): AccountDragActions {
  return useContext(ActionsContext);
}

export function useAccountDragPreview(): DragPreview | null {
  return useContext(PreviewContext);
}

export function AccountDragProvider({
  actions,
  preview,
  children,
}: {
  actions: AccountDragActions;
  preview: DragPreview | null;
  children: ReactNode;
}) {
  return (
    <ActionsContext.Provider value={actions}>
      <PreviewContext.Provider value={preview}>{children}</PreviewContext.Provider>
    </ActionsContext.Provider>
  );
}

/** O que fica entre o pointerdown e o limiar. */
interface Pending {
  pointerId: number;
  x: number;
  y: number;
  userId: number;
  el: HTMLElement;
}

interface Session {
  pointerId: number;
  grabbedId: number;
  carried: number[];
  carriedSet: Set<number>;
  ghost: DragGhost;
  target: DropTarget | null;
  origin: DropTarget;
  x: number;
  y: number;
  scrollFrame: number;
}

const INTERACTIVE = "button, a, input, textarea, select, [role='checkbox'], [data-no-drag]";

/** O clique que o navegador manda depois de soltar não pode selecionar nem limpar nada. */
function swallowNextClick() {
  const swallow = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
}

export function useAccountDragController(listRef: RefObject<HTMLDivElement | null>, view: DragView) {
  const store = useStore();
  const storeRef = useRef<StoreValue>(store);
  storeRef.current = store;
  const viewRef = useRef(view);
  viewRef.current = view;

  const [preview, setPreview] = useState<DragPreview | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const sessionRef = useRef<Session | null>(null);
  // As funções abaixo se chamam entre si e moram em listeners de `window`:
  // ficam num objeto estável criado uma vez.
  const engine = useRef<ReturnType<typeof makeEngine> | null>(null);
  if (!engine.current) engine.current = makeEngine();

  function makeEngine() {
    const animate = (update: () => void, skip?: ReadonlySet<string>) => {
      const root = listRef.current;
      if (!root) {
        flushSync(update);
        return;
      }
      const first = captureFlip(root);
      flushSync(update);
      playFlip(root, first, skip);
    };

    const clearPending = () => {
      pendingRef.current = null;
      window.removeEventListener("pointermove", onPendingMove);
      window.removeEventListener("pointerup", clearPending);
      window.removeEventListener("pointercancel", clearPending);
    };

    function onPendingMove(ev: PointerEvent) {
      const pending = pendingRef.current;
      if (!pending || ev.pointerId !== pending.pointerId) return;
      if (ev.buttons === 0) {
        clearPending();
        return;
      }
      if (Math.abs(ev.clientX - pending.x) < DRAG_THRESHOLD && Math.abs(ev.clientY - pending.y) < DRAG_THRESHOLD) return;
      clearPending();
      begin(pending, ev);
    }

    function begin(pending: Pending, ev: PointerEvent) {
      const root = listRef.current;
      const s = storeRef.current;
      if (!root || !pending.el.isConnected) return;
      const carried = carriedIds(s.groups, pending.userId, s.selectedIds);
      // Grupo trancado (só tela): as contas dele não saem nem mudam de lugar.
      const lockedFrom = lockedGroupIn(s.accounts, carried, s.lockedGroups ?? new Set());
      if (lockedFrom) {
        s.addToast(tr("{{group}} is locked. Unlock it in its header to move accounts.", { group: groupLabel(lockedFrom, tr) }));
        return;
      }
      const carriedSet = new Set(carried);
      const origin = originTarget(s.groups, pending.userId, carriedSet);
      if (!origin) return;

      const rect = pending.el.getBoundingClientRect();
      const grab = { x: pending.x - rect.left, y: pending.y - rect.top };
      const vars: Record<string, string> = {};
      const holder = root.parentElement ?? root;
      for (const name of ["--acct-cols", "--acct-sbw"]) vars[name] = getComputedStyle(holder).getPropertyValue(name).trim();
      const ghost = createDragGhost(pending.el, grab, carried.length, vars, tr("{{count}} accounts", { count: carried.length }));

      sessionRef.current = {
        pointerId: pending.pointerId,
        grabbedId: pending.userId,
        carried,
        carriedSet,
        ghost,
        target: origin,
        origin,
        x: ev.clientX,
        y: ev.clientY,
        scrollFrame: 0,
      };

      animate(() => {
        // Pegar uma conta fora da seleção a seleciona (como no Explorer): o
        // painel e a barra passam a falar da conta que está andando.
        if (!s.selectedIds.has(pending.userId)) s.selectSingle(pending.userId);
        setPreview({ carried: carriedSet, grabbedId: pending.userId, target: origin, origin, slotHeight: rect.height });
      });

      document.documentElement.classList.add("acct-dragging");
      window.getSelection?.()?.removeAllRanges();
      try {
        root.setPointerCapture(pending.pointerId);
      } catch {
        // Sem captura (teste, ponteiro já solto): os listeners de window bastam.
      }
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancelEvent);
      window.addEventListener("keydown", onKey, { capture: true });
      window.addEventListener("blur", onCancelEvent);
      root.addEventListener("scroll", onScroll, { passive: true });
      sessionRef.current.scrollFrame = requestAnimationFrame(autoScroll);

      ghost.move(ev.clientX, ev.clientY);
      hitTest();
    }

    function hitTest() {
      const session = sessionRef.current;
      const root = listRef.current;
      if (!session || !root) return;
      // Até 3 rodadas: entre grupos da grade, o vão que sai de um grupo de cima
      // pode levar uma fileira e o de baixo sobe — a segunda rodada assenta o
      // vão sob o cursor antes de a tela pintar (accountDrag.test, "converge").
      for (let round = 0; round < 3; round++) {
        const geometry = readDropGeometry(root, session.x, session.y);
        const target = geometry.inside
          ? resolveDropTarget(geometry.groups, geometry.point, viewRef.current, session.target)
          : null;
        if (sameTarget(target, session.target)) return;
        session.target = target;
        animate(() => setPreview((prev) => (prev ? { ...prev, target } : prev)));
      }
    }

    function onMove(ev: PointerEvent) {
      const session = sessionRef.current;
      if (!session || ev.pointerId !== session.pointerId) return;
      if (ev.buttons === 0) {
        // O botão foi solto onde a janela não viu (fora dela): desiste.
        finish(false);
        return;
      }
      session.x = ev.clientX;
      session.y = ev.clientY;
      session.ghost.move(ev.clientX, ev.clientY);
      hitTest();
    }

    function onUp(ev: PointerEvent) {
      const session = sessionRef.current;
      if (!session || ev.pointerId !== session.pointerId) return;
      swallowNextClick();
      finish(true);
    }

    function onCancelEvent() {
      finish(false);
    }

    function onKey(ev: KeyboardEvent) {
      if (ev.key !== "Escape" || !sessionRef.current) return;
      // Antes da pilha de Escape (que limparia a seleção): o Esc aqui só desiste.
      ev.preventDefault();
      ev.stopImmediatePropagation();
      finish(false);
    }

    function onScroll() {
      hitTest();
    }

    function autoScroll() {
      const session = sessionRef.current;
      const root = listRef.current;
      if (!session || !root) return;
      const rect = root.getBoundingClientRect();
      let step = 0;
      if (session.x >= rect.left && session.x <= rect.right) {
        const fromTop = session.y - rect.top;
        const fromBottom = rect.bottom - session.y;
        const speed = (d: number) => Math.min(MAX_STEP, MIN_STEP + ((EDGE - d) / EDGE) * (MAX_STEP - MIN_STEP));
        if (fromTop < EDGE) step = -speed(Math.max(0, fromTop));
        else if (fromBottom < EDGE) step = speed(Math.max(0, fromBottom));
      }
      if (step !== 0) {
        const before = root.scrollTop;
        root.scrollTop = before + step;
        // O destino é recalculado no mesmo ponto da tela (o listener de scroll faz isso).
      }
      session.scrollFrame = requestAnimationFrame(autoScroll);
    }

    function teardown(session: Session) {
      cancelAnimationFrame(session.scrollFrame);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancelEvent);
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("blur", onCancelEvent);
      listRef.current?.removeEventListener("scroll", onScroll);
      try {
        listRef.current?.releasePointerCapture(session.pointerId);
      } catch {
        // já solto
      }
      document.documentElement.classList.remove("acct-dragging");
    }

    /** Solta (`commit`) ou desiste; nos dois casos o fantasma pousa onde a conta ficou. */
    function finish(commit: boolean) {
      const session = sessionRef.current;
      if (!session) return;
      sessionRef.current = null;
      teardown(session);
      const s = storeRef.current;
      const lockedInto =
        commit && session.target ? lockedGroupIn(s.accounts, [], s.lockedGroups ?? new Set(), session.target.group) : null;
      if (lockedInto) s.addToast(tr("{{group}} is locked. Unlock it in its header to move accounts.", { group: groupLabel(lockedInto, tr) }));
      const target = commit && !lockedInto ? session.target : null;
      const grabbedKey = new Set([`a:${session.grabbedId}`]);

      animate(() => {
        setPreview(null);
        if (target) void s.placeAccounts(session.carried, target.group === "__all__" ? null : target.group, target.beforeId);
      }, grabbedKey);

      const root = listRef.current;
      const el = root?.querySelector<HTMLElement>(`[data-account-row='true'][data-user-id='${session.grabbedId}']`) ?? null;
      const rect = el?.getBoundingClientRect();
      const box = root?.getBoundingClientRect();
      const visible =
        !!rect && !!box && rect.height > 0 && rect.bottom > box.top && rect.top < box.bottom;
      // A conta escondida perdeu o foco no caminho: o teclado volta para ela
      // (ou para a lista, se ela foi para um grupo fechado).
      const refocus = (node: HTMLElement | null | undefined) => {
        const active = document.activeElement;
        if (active && active !== document.body) return;
        node?.focus({ preventScroll: true });
      };
      if (el && rect && visible) {
        el.style.visibility = "hidden";
        session.ghost.settle(rect, () => {
          el.style.visibility = "";
          refocus(el);
        });
        return;
      }
      refocus(root);
      // Foi para um grupo fechado: o fantasma afunda no cabeçalho dele.
      const groupKey = target?.group ?? session.origin.group;
      const header = [...(root?.querySelectorAll<HTMLElement>("[data-dnd-group]") ?? [])]
        .find((g) => g.dataset.dndGroup === groupKey)
        ?.querySelector<HTMLElement>("[data-group-header]");
      const h = header?.getBoundingClientRect();
      if (h && h.height > 0) session.ghost.sink(h.left + Math.min(80, h.width / 2), h.top + h.height / 2, () => {});
      else session.ghost.remove();
    }

    const actions: AccountDragActions = {
      armDrag(e, userId) {
        if (e.button !== 0 || e.ctrlKey || e.shiftKey || e.metaKey || e.altKey) return;
        if (pendingRef.current || sessionRef.current) return;
        const el = e.currentTarget;
        const target = e.target as Element;
        const interactive = target.closest(INTERACTIVE);
        if (interactive && el.contains(interactive)) return;
        const source = target.closest("[data-drag-source='true']");
        if (!source || !el.contains(source)) return;
        pendingRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, userId, el };
        window.addEventListener("pointermove", onPendingMove);
        window.addEventListener("pointerup", clearPending);
        window.addEventListener("pointercancel", clearPending);
      },
      animateLayout(update) {
        animate(update);
      },
    };

    const dispose = () => {
      clearPending();
      const session = sessionRef.current;
      if (session) {
        sessionRef.current = null;
        teardown(session);
        session.ghost.remove();
      }
    };

    return { actions, dispose };
  }

  useEffect(() => () => engine.current?.dispose(), []);

  const actions = useMemo(() => engine.current!.actions, []);
  return { preview, actions };
}
