import { useTr } from "../../i18n/text";
import { useEffect, useRef, useState } from "react";
import { useStore } from "../../store";
import { invoke } from "@tauri-apps/api/core";
import { Minus, Plus } from "lucide-react";
import { IS_PRO_BUILD } from "../../pro/edition";
import { monitorLabelNumber, type GridPreviewData } from "./windowTypes";

/** As configurações que mudam a grade: qualquer uma mudou, a prévia refaz. */
const PLAN_KEYS: readonly string[] = [
  "GridMonitors",
  "GridGap",
  "GridAlign",
  "GridAllowSmallWindows",
  "OverrideClientWindowSize",
  "ClientWindowWidth",
  "ClientWindowHeight",
  // "Best size" é PRO: a chave não vai para a build grátis (pro-canary).
  ...(IS_PRO_BUILD ? ["GridAutoFit"] : []),
];

/** Células desenhadas no máximo: além disso a prévia vira poeira. */
const MAX_DRAWN_CELLS = 96;

const MIN_PREVIEW = 1;
const MAX_PREVIEW = 40;

/**
 * Prévia da grade: os monitores (com a área útil) e as células que o botão
 * "Arrange in grid" usaria agora, para N janelas. Vem de `plan_window_grid`,
 * a mesma conta do `windowing.rs` — a prévia não inventa outra grade. Só lê:
 * nada se move.
 *
 * `refreshKey`: muda depois de arrumar, para a prévia contar as janelas de
 * novo.
 */
export function GridPreview({ refreshKey = 0 }: { refreshKey?: number }) {
  const t = useTr();
  const store = useStore();
  const general = store.settings?.General;
  const [count, setCount] = useState<number | null>(null);
  const [data, setData] = useState<GridPreviewData | null>(null);
  const [failed, setFailed] = useState(false);
  const signature = PLAN_KEYS.map((k) => general?.[k] ?? "").join("|");
  const requestId = useRef(0);

  useEffect(() => {
    const id = ++requestId.current;
    const timer = setTimeout(() => {
      invoke<GridPreviewData>("plan_window_grid", { windows: count ?? undefined })
        .then((res) => {
          if (id !== requestId.current || !res || !Array.isArray(res.monitors)) return;
          setData(res);
          setFailed(false);
        })
        .catch(() => {
          if (id === requestId.current) setFailed(true);
        });
    }, 120);
    return () => clearTimeout(timer);
  }, [signature, count, refreshKey]);

  const shown = count ?? data?.plan.count ?? 1;
  const step = (delta: number) => setCount(Math.max(MIN_PREVIEW, Math.min(MAX_PREVIEW, shown + delta)));

  if (failed && !data) {
    return <p className="set-row-hint px-3 py-2">{t("The preview is not available right now.")}</p>;
  }
  if (!data || data.monitors.length === 0) {
    return <div className="wm-preview wm-preview-loading" aria-hidden="true" />;
  }

  const { monitors, plan } = data;
  const left = Math.min(...monitors.map((m) => m.bounds.x));
  const top = Math.min(...monitors.map((m) => m.bounds.y));
  const right = Math.max(...monitors.map((m) => m.bounds.x + m.bounds.w));
  const bottom = Math.max(...monitors.map((m) => m.bounds.y + m.bounds.h));
  const width = Math.max(1, right - left);
  const height = Math.max(1, bottom - top);
  // Cantos e rótulos em unidades da tela (~1/60 da largura total); os traços
  // são em pixels da tela (`vector-effect: non-scaling-stroke` no CSS).
  const unit = width / 60;
  const cells = plan.slots.slice(0, MAX_DRAWN_CELLS);
  const fitting = Math.min(plan.slots.length, plan.count);

  let summary: string;
  if (!plan.fits) {
    summary = t("Only {{fit}} of {{count}} windows fit. The rest would go on top of others.", {
      fit: plan.slots.length,
      count: plan.count,
    });
  } else if (plan.shrunk) {
    summary = t("{{count}} windows fit at {{w}} × {{h}}, smaller than your size so none overlap.", {
      count: plan.count,
      w: plan.cell.w,
      h: plan.cell.h,
    });
  } else {
    summary = t("{{count}} windows of {{w}} × {{h}}. Room for {{room}} in total.", {
      count: plan.count,
      w: plan.cell.w,
      h: plan.cell.h,
      room: plan.slots.length,
    });
  }

  return (
    <div className="wm-preview-wrap" data-testid="grid-preview">
      <svg
        className="wm-preview"
        viewBox={`${left} ${top} ${width} ${height}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={summary}
      >
        {monitors.map((m) => {
          const inGrid = plan.monitors.includes(m.index);
          return (
            <g key={m.index} className={inGrid ? "wm-mon wm-mon-on" : "wm-mon"}>
              <rect
                x={m.bounds.x + unit * 0.3}
                y={m.bounds.y + unit * 0.3}
                width={Math.max(1, m.bounds.w - unit * 0.6)}
                height={Math.max(1, m.bounds.h - unit * 0.6)}
                rx={unit * 0.8}
                className="wm-mon-frame"
              />
              <text
                x={m.bounds.x + m.bounds.w / 2}
                y={m.bounds.y + m.bounds.h / 2}
                fontSize={Math.min(m.bounds.h / 3, unit * 6)}
                className="wm-mon-number"
                textAnchor="middle"
                dominantBaseline="central"
              >
                {monitorLabelNumber(m)}
              </text>
            </g>
          );
        })}
        {cells.map((cell, i) => {
          const used = i < fitting;
          return (
            <rect
              key={`${cell.rect.x}:${cell.rect.y}`}
              x={cell.rect.x}
              y={cell.rect.y}
              width={cell.rect.w}
              height={cell.rect.h}
              rx={unit * 0.35}
              className={used ? "wm-cell wm-cell-used" : "wm-cell"}
            />
          );
        })}
      </svg>
      <div className="wm-preview-foot">
        <p className={plan.fits ? "wm-preview-summary" : "wm-preview-summary wm-preview-summary-warn"} aria-live="polite">
          {summary}
        </p>
        <div className="wm-stepper" role="group" aria-label={t("Windows in the preview")}>
          <button
            type="button"
            className="ui-btn ui-btn-ghost ui-btn-sm ui-btn-icon"
            aria-label={t("One window less")}
            disabled={shown <= MIN_PREVIEW}
            onClick={() => step(-1)}
          >
            <Minus size={14} strokeWidth={2} aria-hidden="true" />
          </button>
          <span className="wm-stepper-value tabular-nums" data-testid="grid-preview-count">
            {t("{{count}} windows", { count: shown })}
          </span>
          <button
            type="button"
            className="ui-btn ui-btn-ghost ui-btn-sm ui-btn-icon"
            aria-label={t("One window more")}
            disabled={shown >= MAX_PREVIEW}
            onClick={() => step(1)}
          >
            <Plus size={14} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
