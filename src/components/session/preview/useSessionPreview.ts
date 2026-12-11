// Liga a grade do preview da Sessão ao motor DWM (commands/session_preview.rs).
// Ver docs/features/session-preview.md.
//
// - Mede no máximo uma vez por quadro e manda ao backend só as células que
//   ficam ao vivo (px físicos). A que fica de fora congela: a foto de baixa
//   resolução que fica de fundo da célula aparece.
// - Rolando, tudo congela (a miniatura nativa andaria uma ida-e-volta de IPC
//   atrás do WebView e passaria por cima do cabeçalho); volta depois de
//   SCROLL_IDLE_MS sem rolar.
// - Foto que falha mantém a última boa, sem toast (o preview nunca incomoda).
// - Desligado, desmontado ou com a janela escondida: `session_preview_clear`,
//   que devolve as janelas que o preview restaurou.
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { PREVIEW_COVER_SELECTOR, PREVIEW_MODAL_SELECTOR, previewCellMode, toPhysicalCell, type CellMode, type Rect } from "./previewLayout";

export interface PreviewCellState {
  mode: CellMode;
  /** Data URL da última foto boa, ou null se nunca houve uma. */
  snapshot: string | null;
  minimized: boolean;
}

export const SNAPSHOT_REFRESH_MS = 10_000;
export const SNAPSHOT_MAX_WIDTH = 480;
export const SCROLL_IDLE_MS = 150;
/**
 * Enquanto alguma conta está minimizada, a Sessão pergunta de novo ao backend
 * neste ritmo (sem refazer fotos). Antes só voltava a perguntar no refresh de
 * 10 s: o payload igual não chamava o backend, e quem restaurava a janela
 * esperava até 10 s para a miniatura voltar.
 */
export const MINIMIZED_RECHECK_MS = 400;

interface SnapshotReply {
  pngBase64: string;
}

interface SetReply {
  shown: number;
  minimized: number[];
}

function toRect(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

function sameState(a: PreviewCellState | undefined, b: PreviewCellState): boolean {
  return !!a && a.mode === b.mode && a.snapshot === b.snapshot && a.minimized === b.minimized;
}

function touchesCover(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  return (
    node.matches(PREVIEW_COVER_SELECTOR) ||
    node.querySelector(PREVIEW_COVER_SELECTOR) !== null ||
    node.matches(PREVIEW_MODAL_SELECTOR) ||
    node.querySelector(PREVIEW_MODAL_SELECTOR) !== null
  );
}

export function useSessionPreview(opts: {
  enabled: boolean;
  cells: ReadonlyMap<number, HTMLElement>;
  viewport: () => Rect | null;
  /** `Session.LiveMinimized`: ao mudar, o backend é consultado na hora. */
  liveMinimized?: boolean;
}): ReadonlyMap<number, PreviewCellState> {
  const { enabled, cells } = opts;
  const [state, setState] = useState<ReadonlyMap<number, PreviewCellState>>(() => new Map());
  const viewportRef = useRef(opts.viewport);
  viewportRef.current = opts.viewport;
  const cellsRef = useRef(cells);
  cellsRef.current = cells;
  const stateRef = useRef<Map<number, PreviewCellState>>(new Map());
  const scheduleRef = useRef<(force?: boolean, recheck?: boolean) => void>(() => {});

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let frame: ReturnType<typeof setTimeout> | number | null = null;
    const nextFrame = (cb: () => void) =>
      typeof requestAnimationFrame === "function" ? requestAnimationFrame(cb) : setTimeout(cb, 16);
    const cancelFrame = (id: ReturnType<typeof setTimeout> | number) => {
      if (typeof cancelAnimationFrame === "function" && typeof id === "number") cancelAnimationFrame(id);
      else clearTimeout(id as ReturnType<typeof setTimeout>);
    };
    let forceNext = false;
    let recheckNext = false;
    let scrolling = false;
    let scrollTimer: ReturnType<typeof setTimeout> | null = null;
    let lastPayload: string | null = null;
    const shotAt = new Map<number, number>();
    const inFlight = new Set<number>();

    const commit = (next: Map<number, PreviewCellState>) => {
      const prev = stateRef.current;
      let changed = prev.size !== next.size;
      if (!changed) {
        for (const [id, s] of next) {
          if (!sameState(prev.get(id), s)) {
            changed = true;
            break;
          }
        }
      }
      stateRef.current = next;
      if (changed && alive) setState(next);
    };

    const patch = (userId: number, change: Partial<PreviewCellState>) => {
      const cur = stateRef.current.get(userId);
      if (!cur) return;
      const next = new Map(stateRef.current);
      next.set(userId, { ...cur, ...change });
      commit(next);
    };

    const takeSnapshot = (userId: number) => {
      if (inFlight.has(userId)) return;
      inFlight.add(userId);
      shotAt.set(userId, Date.now());
      invoke<SnapshotReply>("window_snapshot", { userId, maxWidth: SNAPSHOT_MAX_WIDTH })
        .then((shot) => {
          if (alive && shot?.pngBase64) patch(userId, { snapshot: `data:image/png;base64,${shot.pngBase64}` });
        })
        .catch((e: unknown) => {
          // Fica a última foto boa. A janela minimizada não se fotografa.
          if (alive && String(e).toLowerCase().includes("minimized")) patch(userId, { minimized: true });
        })
        .finally(() => inFlight.delete(userId));
    };

    const measure = (force: boolean, recheck: boolean) => {
      if (!alive) return;
      const vp = viewportRef.current();
      const covers = Array.from(document.querySelectorAll(PREVIEW_COVER_SELECTOR)).map(toRect);
      const next = new Map<number, PreviewCellState>();
      const live: { userId: number; x: number; y: number; width: number; height: number }[] = [];
      const scale = window.devicePixelRatio || 1;
      // Modal aberto: o fundo escurecido cobre tudo, então nada fica ao vivo.
      const modalOpen = document.querySelector(PREVIEW_MODAL_SELECTOR) !== null;
      for (const [userId, el] of cellsRef.current) {
        const rect = toRect(el);
        let mode: CellMode = vp ? previewCellMode(rect, vp, covers) : "hidden";
        if ((scrolling || modalOpen) && mode === "live") mode = "frozen";
        const prev = stateRef.current.get(userId);
        next.set(userId, { mode, snapshot: prev?.snapshot ?? null, minimized: prev?.minimized ?? false });
        if (mode === "live") live.push(toPhysicalCell(userId, rect, scale));
      }
      commit(next);
      const payload = JSON.stringify(live);
      const now = Date.now();
      const refreshShots = (minimized: ReadonlySet<number>) => {
        for (const [userId, s] of stateRef.current) {
          if (s.mode === "hidden" || minimized.has(userId)) continue;
          const at = shotAt.get(userId);
          if (at === undefined || force || now - at >= SNAPSHOT_REFRESH_MS) takeSnapshot(userId);
        }
      };
      if (!force && !recheck && payload === lastPayload) {
        const minimized = new Set([...stateRef.current].filter(([, s]) => s.minimized).map(([id]) => id));
        refreshShots(minimized);
        return;
      }
      lastPayload = payload;
      invoke<SetReply>("session_preview_set", { cells: live })
        .then((reply) => {
          if (!alive) return;
          const minimized = new Set(reply?.minimized ?? []);
          const after = new Map(stateRef.current);
          for (const [id, s] of after) {
            // Só quem foi mandado sabe se está minimizado; o resto fica como estava.
            const sent = live.some((c) => c.userId === id);
            if (sent) after.set(id, { ...s, minimized: minimized.has(id) });
          }
          commit(after);
          const skip = new Set([...stateRef.current].filter(([, s]) => s.minimized).map(([id]) => id));
          refreshShots(skip);
        })
        .catch(() => {
          // O preview é só leitura: falha não incomoda ninguém, a foto fica.
          lastPayload = null;
        });
    };

    const schedule = (force = false, recheck = false) => {
      forceNext = forceNext || force;
      recheckNext = recheckNext || recheck;
      if (frame !== null) return;
      frame = nextFrame(() => {
        frame = null;
        const f = forceNext;
        const r = recheckNext;
        forceNext = false;
        recheckNext = false;
        measure(f, r);
      });
    };
    scheduleRef.current = schedule;

    const clear = () => {
      lastPayload = null;
      void invoke("session_preview_clear").catch(() => {});
    };

    const onScroll = () => {
      scrolling = true;
      if (scrollTimer) clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        scrolling = false;
        scrollTimer = null;
        schedule();
      }, SCROLL_IDLE_MS);
      schedule();
    };
    const onResize = () => schedule();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") clear();
      else schedule(true);
    };

    window.addEventListener("resize", onResize);
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("animationend", onResize, true);
    document.addEventListener("transitionend", onResize, true);
    document.addEventListener("visibilitychange", onVisibility);

    const mutations =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver((records) => {
            for (const r of records) {
              if ([...r.addedNodes, ...r.removedNodes].some(touchesCover)) {
                schedule();
                return;
              }
            }
          });
    mutations?.observe(document.body, { childList: true, subtree: true });

    const refresh = setInterval(() => schedule(true), SNAPSHOT_REFRESH_MS);
    // Alguém minimizado: confere de novo logo, para a volta não esperar o refresh.
    const recheckTimer = setInterval(() => {
      for (const s of stateRef.current.values()) {
        if (s.minimized) {
          schedule(false, true);
          return;
        }
      }
    }, MINIMIZED_RECHECK_MS);

    schedule();
    return () => {
      alive = false;
      scheduleRef.current = () => {};
      if (frame !== null) cancelFrame(frame);
      if (scrollTimer) clearTimeout(scrollTimer);
      clearInterval(refresh);
      clearInterval(recheckTimer);
      mutations?.disconnect();
      window.removeEventListener("resize", onResize);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("animationend", onResize, true);
      document.removeEventListener("transitionend", onResize, true);
      document.removeEventListener("visibilitychange", onVisibility);
      clear();
    };
  }, [enabled]);

  // Ligar/desligar "mostrar minimizadas": o backend lê a opção a cada chamada,
  // mas o payload igual não chamaria; força uma consulta.
  const liveMinimizedRef = useRef(opts.liveMinimized);
  useEffect(() => {
    if (liveMinimizedRef.current === opts.liveMinimized) return;
    liveMinimizedRef.current = opts.liveMinimized;
    scheduleRef.current(false, true);
  }, [opts.liveMinimized]);

  // Contas que entram ou saem da grade (e o tamanho de cada célula) remedem.
  useEffect(() => {
    if (!enabled) return;
    scheduleRef.current();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => scheduleRef.current());
    for (const el of cells.values()) ro.observe(el);
    return () => ro.disconnect();
  }, [enabled, cells]);

  return state;
}
