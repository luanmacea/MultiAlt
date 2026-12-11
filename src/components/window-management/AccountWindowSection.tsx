import { useEffect, useId, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Shrink, Expand } from "lucide-react";
import { tr, useTr } from "../../i18n/text";
import { useStore } from "../../store";
import type { Account } from "../../types";
import { isWindowsPlatform } from "../../utils/platform";
import { Toggle } from "../ui/Toggle";
import { SidebarSection } from "../accounts/SidebarSection";

/**
 * Seção **Window** do painel da conta (lote RAM+, onda 2;
 * docs/features/window-management.md, "Posição por conta na grade"). Grátis
 * nas duas builds, fora da seção PRO "Launch Exceptions".
 *
 * - **Grid cell** (vaga fixa): a janela da conta vai sempre para a vaga N.
 * - **Outside the grid**: a grade não mexe nesta janela.
 * - **Fill the monitor**: a janela cobre o monitor dela, sem F11.
 * - **Shrink this window**: encolhe a janela aberta abaixo do mínimo do
 *   Roblox (e o mesmo botão a devolve ao tamanho de antes).
 *
 * As três escolhas são gravadas só por `set_account_window_placement` (o
 * backend não deixa uma cópia velha da conta vinda da tela apagá-las). Depois
 * de gravar, a lista é relida, para o painel e os outros campos verem os
 * `Fields` novos. Precedência igual à do backend: fora da grade > preencher >
 * vaga fixa.
 */

export const GRID_SLOT_FIELD = "GridSlot";
export const GRID_OUTSIDE_FIELD = "GridOutside";
export const GRID_FILL_FIELD = "GridFill";
const MAX_GRID_SLOT = 99;

export interface AccountWindowPlacement {
  slot: number | null;
  outsideGrid: boolean;
  fill: boolean;
}

/** As escolhas como o backend as lê dos `Fields` (vaga inválida = sem vaga). */
export function readWindowPlacement(fields: Record<string, string> | undefined): AccountWindowPlacement {
  const f = fields ?? {};
  const raw = (f[GRID_SLOT_FIELD] ?? "").trim();
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  const isTrue = (key: string) => (f[key] ?? "").trim().toLowerCase() === "true";
  return {
    slot: Number.isInteger(n) && n >= 1 && n <= MAX_GRID_SLOT ? n : null,
    outsideGrid: isTrue(GRID_OUTSIDE_FIELD),
    fill: isTrue(GRID_FILL_FIELD),
  };
}

/** O texto do campo da vaga → número (vazio, 0 ou lixo = sem vaga; acima de 99 = 99). */
export function parseSlotInput(text: string): number | null {
  const digits = text.replace(/[^0-9]/g, "");
  if (!digits) return null;
  const n = Number(digits);
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.min(n, MAX_GRID_SLOT);
}

type ShrinkOutcome = "shrunk" | "restored" | "unchanged" | "noWindow" | "notNormal";

function shrinkMessage(outcome: ShrinkOutcome): string | null {
  switch (outcome) {
    case "shrunk":
      return tr("Window shrunk");
    case "restored":
      return tr("Window back to its size");
    case "noWindow":
      return tr("This account has no open Roblox window.");
    case "notNormal":
      return tr("Restore the window first: it is minimized, maximized, full screen or not responding.");
    default:
      return null;
  }
}

export function AccountWindowSection({ account }: { account: Account }) {
  const t = useTr();
  const store = useStore();
  const slotId = useId();
  const [placement, setPlacement] = useState<AccountWindowPlacement>(() => readWindowPlacement(account.Fields));
  const [slotText, setSlotText] = useState(placement.slot ? String(placement.slot) : "");
  const [shrunk, setShrunk] = useState(false);
  const [busy, setBusy] = useState(false);
  const isWindows = isWindowsPlatform(store.platformCapabilities ?? null);

  // Trocou de conta (ou a lista foi relida): mostra o que está gravado.
  const savedKey = `${account.Fields?.[GRID_SLOT_FIELD] ?? ""}|${account.Fields?.[GRID_OUTSIDE_FIELD] ?? ""}|${account.Fields?.[GRID_FILL_FIELD] ?? ""}`;
  useEffect(() => {
    const saved = readWindowPlacement(account.Fields);
    setPlacement(saved);
    setSlotText(saved.slot ? String(saved.slot) : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.UserID, savedKey]);

  useEffect(() => {
    if (!isWindows) return;
    let alive = true;
    invoke<boolean>("account_window_shrunk", { userId: account.UserID })
      .then((on) => {
        if (alive) setShrunk(on === true);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [account.UserID, isWindows]);

  if (!isWindows) return null;

  async function save(next: AccountWindowPlacement) {
    setPlacement(next);
    try {
      const saved = await invoke<AccountWindowPlacement>("set_account_window_placement", {
        userId: account.UserID,
        placement: next,
      });
      setPlacement(saved);
      setSlotText(saved.slot ? String(saved.slot) : "");
      // Os `Fields` da conta mudaram no backend: a tela relê a lista.
      await store.loadAccounts();
    } catch (e) {
      setPlacement(readWindowPlacement(account.Fields));
      store.addToast(tr("Could not save the window choice: {{error}}", { error: String(e) }));
    }
  }

  function commitSlot() {
    const slot = parseSlotInput(slotText);
    setSlotText(slot ? String(slot) : "");
    if (slot === placement.slot) return;
    void save({ ...placement, slot });
  }

  async function toggleShrink() {
    if (busy) return;
    setBusy(true);
    try {
      const outcome = await invoke<ShrinkOutcome>("set_account_window_shrunk", {
        userId: account.UserID,
        shrunk: !shrunk,
      });
      if (outcome === "shrunk") setShrunk(true);
      else if (outcome === "restored") setShrunk(false);
      else if (outcome === "unchanged") setShrunk(!shrunk);
      const message = shrinkMessage(outcome);
      if (message) store.addToast(message);
    } catch (e) {
      store.addToast(tr("Could not resize the window: {{error}}", { error: String(e) }));
    } finally {
      setBusy(false);
    }
  }

  const slotLocked = placement.outsideGrid || placement.fill;

  return (
    <SidebarSection title="Window" hint={t("Where this account's Roblox window goes in the grid")}>
      <div className="flex items-center gap-1.5" data-testid="account-window-section">
        <label htmlFor={slotId} className="theme-muted text-[11px] w-16 shrink-0">
          {t("Grid cell")}
        </label>
        <input
          id={slotId}
          value={slotText}
          inputMode="numeric"
          placeholder={t("Any")}
          disabled={slotLocked}
          aria-describedby={`${slotId}-hint`}
          onChange={(e) => setSlotText(e.target.value.replace(/[^0-9]/g, "").slice(0, 2))}
          onBlur={commitSlot}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitSlot();
          }}
          className="w-16 min-w-0 sidebar-input tabular-nums"
        />
      </div>
      <p id={`${slotId}-hint`} className="text-[11px] theme-muted ps-[4.375rem]">
        {slotLocked
          ? t("Not used while the window is outside the grid or fills the monitor.")
          : t("Cell number in the grid, counted left to right, top to bottom. Empty: the next free cell.")}
      </p>
      <Toggle
        checked={placement.outsideGrid}
        onChange={(v) => void save({ ...placement, outsideGrid: v })}
        label="Outside the grid"
        description="Arrange in grid never moves this window."
      />
      <Toggle
        checked={placement.fill}
        disabled={placement.outsideGrid}
        onChange={(v) => void save({ ...placement, fill: v })}
        label="Fill the monitor"
        description="The window covers the monitor it is on, as a normal window (no F11). The grid works around it."
      />
      <button
        type="button"
        className="acct-panel-link self-start"
        onClick={() => void toggleShrink()}
        disabled={busy}
        aria-pressed={shrunk}
      >
        {shrunk ? <Expand size={13} aria-hidden="true" /> : <Shrink size={13} aria-hidden="true" />}
        {shrunk ? t("Restore window size") : t("Shrink this window")}
      </button>
    </SidebarSection>
  );
}
