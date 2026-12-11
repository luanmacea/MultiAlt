import { SectionLabel } from "../ui/SectionLabel";
import { useEffect, useId, useState } from "react";
import { Toggle } from "../ui/Toggle";
import { invoke } from "@tauri-apps/api/core";
import { Check } from "lucide-react";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import { SessionCache } from "../../utils/sessionCache";
import { GridPreview } from "./GridPreview";
import { WINDOWS_ARRANGED_EVENT, gridSelection, parseGap } from "./arrange";
import { monitorLabelNumber } from "./windowTypes";

/**
 * `index`: a posição da esquerda para a direita — é o que `GridMonitors` grava,
 * e continua assim para as seleções salvas valerem para o mesmo monitor.
 * `display`: o número que o Windows dá ao monitor (Configurações › Tela), só
 * para o nome na tela. No PC do dono (13/11/2026) o principal, à direita,
 * aparecia como "Monitor 2 (main)" e o Windows o chama de 1.
 */
export type MonitorInfo = { index: number; display: number | null; width: number; height: number; primary: boolean };

/**
 * Últimos monitores detectados. A grade voltava com "No monitors detected"
 * piscando até a consulta responder; agora ela nasce com isto e a consulta só
 * confirma.
 */
const monitorsCache = new SessionCache<MonitorInfo[]>(1);

/** Para os testes: esquece os monitores da sessão. */
export function clearMonitorsCache(): void {
  monitorsCache.clear();
}

/**
 * Os monitores ligados (do cache da sessão, confirmados pelo backend). A seção
 * da grade e a barra "Arrange in grid" (ArrangeNowBar) usam a mesma lista.
 */
export function useGridMonitors(): MonitorInfo[] {
  const [monitors, setMonitors] = useState<MonitorInfo[]>(() => monitorsCache.get("last") ?? []);
  useEffect(() => {
    let cancelled = false;
    invoke<MonitorInfo[]>("list_display_monitors")
      .then((mons) => {
        if (cancelled || !Array.isArray(mons)) return;
        const list = mons.map((m) => ({
          index: m.index,
          display: typeof m.display === "number" ? m.display : null,
          width: m.width,
          height: m.height,
          primary: !!m.primary,
        }));
        monitorsCache.set("last", list);
        setMonitors(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return monitors;
}

/** `General.GridAlign`: só "center" centraliza; o resto (vazio, lixo) é o padrão. */
export function gridAlign(value: string | undefined): "start" | "center" {
  return value?.trim().toLowerCase() === "center" ? "center" : "start";
}

/**
 * "Arrange windows in a grid" e "Which monitors" da página Window management.
 * Era o cartão Window grid do topo da página Console (e, antes, a aba Windows
 * da Choose Game); as opções da grade que moravam em Settings › Optimization
 * (células menores, sem moldura) vieram junto.
 *
 * Chaves: `General.GridMonitors` (vazio = todos), `General.GridGap`,
 * `General.AutoArrangeGrid` (ligada por padrão), `General.GridAllowSmallWindows`
 * e `General.GridBorderless`. Tudo é lido de `store.settings` e gravado por
 * `store.updateSetting` — a seleção nunca fica num estado próprio que envelhece
 * (o monitor desmarcado voltava marcado ao abrir a tela de novo).
 */
export function WindowGridSection() {
  const t = useTr();
  const store = useStore();
  const general = store.settings?.General;
  const monitors = useGridMonitors();
  const selected = gridSelection(
    monitors.map((m) => m.index),
    general?.GridMonitors
  );
  const gap = parseGap(general?.GridGap);
  // Texto cru enquanto digita, para o campo poder ficar vazio; vale no blur/Enter.
  const [gapText, setGapText] = useState(() => String(gap));
  const [arrangedAt, setArrangedAt] = useState(0);
  const gapId = useId();
  const autoArrange = general?.AutoArrangeGrid !== "false";
  const autoFit = general?.GridAutoFit === "true";
  const align = gridAlign(general?.GridAlign);

  useEffect(() => {
    setGapText(String(gap));
  }, [gap]);

  // O botão "Arrange in grid" mora na barra do topo (ArrangeNowBar); a
  // prévia da grade se atualiza quando ele arruma as janelas.
  useEffect(() => {
    const bump = () => setArrangedAt((n) => n + 1);
    window.addEventListener(WINDOWS_ARRANGED_EVENT, bump);
    return () => window.removeEventListener(WINDOWS_ARRANGED_EVENT, bump);
  }, []);

  function toggleMonitor(index: number) {
    const next = new Set(selected);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    void store.updateSetting(
      "General",
      "GridMonitors",
      [...next].sort((a, b) => a - b).join(",")
    );
  }

  function commitGap() {
    const v = parseInt(gapText);
    if (!Number.isFinite(v)) {
      setGapText(String(gap));
      return;
    }
    const next = Math.max(0, Math.min(200, v));
    setGapText(String(next));
    if (next !== gap) void store.updateSetting("General", "GridGap", String(next));
  }

  return (
    <>
      <section aria-label={t("Arrange windows in a grid")} data-tour="windows-grid" data-testid="window-grid-card">
        <SectionLabel>{t("Arrange windows in a grid")}</SectionLabel>
        <p className="set-heading-hint">
          {t("The grid puts your Roblox windows side by side, so none covers another.")}
        </p>
        <Toggle
          checked={autoArrange}
          onChange={(next) => void store.updateSetting("General", "AutoArrangeGrid", String(next))}
          label="Arrange in grid on launch"
          description="Each new Roblox window takes the first free cell of the grid. Accounts with their own window size keep it."
        />
        {/* Ideia 22 (docs/features/performance.md): só nos clientes que o
            app abriu, no launch e no botão Arrange in grid. */}
        <Toggle
          checked={general?.GridAllowSmallWindows === "true"}
          onChange={(v) => void store.updateSetting("General", "GridAllowSmallWindows", String(v))}
          disabled={autoFit}
          label="Allow smaller windows in the grid"
          description={
            autoFit
              ? "Set automatically by Best size for each monitor"
              : "Grid cells can be smaller than Roblox's minimum window size, so more windows fit on the screen. Also applies to the Arrange in grid button."
          }
        />
        <Toggle
          checked={general?.GridBorderless === "true"}
          onChange={(v) => void store.updateSetting("General", "GridBorderless", String(v))}
          label="Remove window borders in the grid"
          description="Grid windows lose their title bar and border so they sit edge to edge. Also applies to the Arrange in grid button; turning this off gives the borders back."
        />
        {/* Lote RAM+, onda 2: as duas desligadas por padrão. */}
        <Toggle
          checked={general?.GridCoverTaskbar === "true"}
          onChange={(v) => void store.updateSetting("General", "GridCoverTaskbar", String(v))}
          label="Cover the taskbar"
          description="The grid uses the whole screen, including the strip under the taskbar, so bigger cells fit. The taskbar stays on top of the windows."
        />
        <Toggle
          checked={general?.GridKeepInSlots === "true"}
          onChange={(v) => void store.updateSetting("General", "GridKeepInSlots", String(v))}
          label="Keep windows in their cells"
          description="A grid window that comes back to the front (restored, un-maximized or clicked) away from its cell goes back to its cell. A window you drag stays where you drop it until it comes back to the front."
        />
        <div className="set-row">
          <div className="set-row-text">
            <label htmlFor={gapId} className="set-row-label">
              {t("Space between windows")}
            </label>
            <div className="set-row-hint">
              {t("Empty pixels between two windows. Also the margin at the edges of the screen.")}
            </div>
          </div>
          <div className="set-row-control">
            <input
              id={gapId}
              type="number"
              min={0}
              max={200}
              value={gapText}
              onChange={(e) => setGapText(e.target.value)}
              onBlur={commitGap}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitGap();
              }}
              className="ui-field ui-field-sm ui-field-number w-[88px] tabular-nums"
            />
            <span className="set-row-unit" aria-hidden="true">
              px
            </span>
          </div>
        </div>
        {/* `General.GridAlign`: o padrão começa no canto de cima à esquerda
            (pedido do dono, 14/11/2026); "center" é a grade centralizada. */}
        <div className="set-row">
          <div className="set-row-text">
            <div className="set-row-label">{t("Where the grid starts")}</div>
            <div className="set-row-hint">
              {t("Top-left fills each monitor from its corner; centered splits the free space evenly around the grid.")}
            </div>
          </div>
          <div className="set-row-control">
            <div role="radiogroup" aria-label={t("Where the grid starts")} className="ui-seg">
              {[
                { value: "start" as const, label: t("Top-left corner") },
                { value: "center" as const, label: t("Centered on the monitor") },
              ].map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={option.value === align}
                  onClick={() => {
                    if (option.value !== align) void store.updateSetting("General", "GridAlign", option.value);
                  }}
                  className="ui-seg-item whitespace-nowrap"
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section aria-label={t("Which monitors")} data-tour="windows-monitors" data-testid="wm-monitors-section">
        <SectionLabel>{t("Which monitors")}</SectionLabel>
        <p className="set-heading-hint">
          {t("Tick the monitors the grid can use. The numbers are the ones Windows shows in Settings › System › Display.")}
        </p>
        <div className="wm-monitors" role="group" aria-label={t("Grid monitors")}>
          {monitors.length === 0 ? (
            <span className="set-row-hint">{t("No monitors detected")}</span>
          ) : (
            monitors.map((m) => {
              const on = selected.has(m.index);
              return (
                <button
                  key={m.index}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleMonitor(m.index)}
                  className="wm-monitor"
                  title={`${m.width}×${m.height}`}
                >
                  <span aria-hidden="true" className="wm-monitor-check">
                    {on && <Check size={11} strokeWidth={3} />}
                  </span>
                  <span className="wm-monitor-name">
                    {t("Monitor {{n}}", { n: monitorLabelNumber(m) })}
                    {m.primary ? ` ${t("(main)")}` : ""}
                  </span>
                  <span className="wm-monitor-size tabular-nums">
                    {m.width}×{m.height}
                  </span>
                </button>
              );
            })
          )}
        </div>
        <GridPreview refreshKey={arrangedAt} />
      </section>
    </>
  );
}
