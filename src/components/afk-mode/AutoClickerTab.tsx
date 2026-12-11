import { useId, useState } from "react";
import { Crosshair, Lock, MousePointerClick, Plus, X } from "lucide-react";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import { useAccountLabel } from "../../hooks/useAccountLabel";
import { NumericInput } from "../ui/NumericInput";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProBadge } from "../../pro/ProBadge";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { AfkShell, CenterHeading, PanelRow, PanelSection, PanelToggle, PANEL_NUMBER } from "./AfkShell";
import { BAR_ACTION, BAR_DANGER_ACTION, ModeStatusBar, StatusChip, TURN_ON_ACTION } from "./ModeStatusBar";
import {
  AUTO_CLICKER_DEFAULT_CLICKS_PER_ACCOUNT,
  AUTO_CLICKER_DEFAULT_INTERVAL_MS,
  AUTO_CLICKER_MAX_POINTS,
  AUTO_CLICKER_WARN_BELOW_MS,
  intervalMs,
  needsPro,
  splitInterval,
  startAutoClicker,
  stopAutoClicker,
  stopReasonText,
  useAutoClickerStatus,
  type AutoClickerPoint,
  type IntervalParts,
} from "./autoClicker";

/**
 * Aba **Auto clicker** do Modo AFK (onda 10, docs/features/auto-clicker.md).
 *
 * O **Mark** escolhe a conta e o ponto de uma vez: o próximo clique numa
 * janela de conta diz de quem ela é e onde, em porcentagem (o mesmo seletor
 * do AFK clicks, sem leitura global de entrada). Grátis: um ponto numa conta,
 * botão esquerdo ou direito, clique duplo e o intervalo. PRO: mais posições em
 * ciclo e revezar contas — travados com o selo na grátis, e recusados pelo
 * backend sem a licença.
 *
 * Para sozinho quando a pessoa mexe o mouse ou outra janela vem para frente.
 */
export function AutoClickerTab({ targetUserIds }: { targetUserIds?: number[] }) {
  const t = useTr();
  const store = useStore();
  const accountLabel = useAccountLabel();
  const status = useAutoClickerStatus();
  const running = status?.running === true;
  const reasonId = useId();

  const [account, setAccount] = useState<number | null>(() => targetUserIds?.[0] ?? null);
  const [points, setPoints] = useState<AutoClickerPoint[]>([]);
  const [rightButton, setRightButton] = useState(false);
  const [doubleClick, setDoubleClick] = useState(false);
  const [interval, setIntervalParts] = useState<IntervalParts>(() => splitInterval(AUTO_CLICKER_DEFAULT_INTERVAL_MS));
  const [rotate, setRotate] = useState(false);
  const [rotateIds, setRotateIds] = useState<number[]>(() => targetUserIds ?? []);
  const [clicksPerAccount, setClicksPerAccount] = useState(AUTO_CLICKER_DEFAULT_CLICKS_PER_ACCOUNT);
  const [marking, setMarking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const totalMs = intervalMs(interval);
  const partLabels: Record<keyof IntervalParts, string> = {
    hours: t("hr"),
    minutes: t("min"),
    seconds: t("sec"),
    ms: t("ms"),
  };
  const open = store.accounts.filter((a) => store.launchedByProgram.has(a.UserID));
  const nameOf = (userId: number | null) => {
    const found = store.accounts.find((a) => a.UserID === userId);
    return found ? accountLabel(found) : String(userId ?? "");
  };
  const userIds = rotate ? rotateIds : account !== null ? [account] : [];

  async function mark(add: boolean) {
    if (add && !IS_PRO_BUILD) {
      openUpgradeDialog("auto_clicker_pro");
      return;
    }
    setMarking(true);
    setError(null);
    try {
      const picked = await store.captureAfkPoint();
      const point = { xPct: picked.xPct, yPct: picked.yPct };
      setAccount(picked.userId);
      setPoints((prev) => (add ? [...prev, point].slice(0, AUTO_CLICKER_MAX_POINTS) : [point]));
    } catch (reason) {
      // Esc, botão direito ou 30 s: cancelado, sem frase.
      if (String(reason) !== "cancelled") setError(t("Click inside the window of an account opened by MultiAlt."));
    } finally {
      setMarking(false);
    }
  }

  const blocker = running
    ? null
    : points.length === 0
      ? t("Mark where to click first.")
      : userIds.length === 0
        ? t("Pick an account with an open client.")
        : null;

  async function start() {
    if (needsPro(points.length, rotate) && !IS_PRO_BUILD) {
      openUpgradeDialog("auto_clicker_pro");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await startAutoClicker({ userIds, points, rightButton, doubleClick, intervalMs: totalMs, rotate, clicksPerAccount });
    } catch (reason) {
      const text = String(reason);
      if (text.includes("auto_clicker_pro")) openUpgradeDialog("auto_clicker_pro");
      else setError(t(text));
    } finally {
      setBusy(false);
    }
  }

  const lastStop = !running ? stopReasonText(status?.stopReason) : null;
  const facts = running
    ? [
        t("Clicks so far: {{count}}", { count: status?.clicks ?? 0 }),
        status?.currentUserId ? t("On {{name}}", { name: nameOf(status.currentUserId) }) : null,
        t("Move the mouse to stop."),
      ]
    : [t("Clicks a spot on an account's window, fast. Move the mouse to stop.")];

  const bar = (
    <ModeStatusBar
      testId="auto-clicker-status"
      running={running}
      title={running ? t("Auto clicker is on") : t("Auto clicker is off")}
      facts={facts}
      chips={[
        <StatusChip key="button" icon={<MousePointerClick size={12} strokeWidth={1.9} aria-hidden />}>
          {`${rightButton ? t("Right button") : t("Left button")}${doubleClick ? ` · ${t("Double click")}` : ""}`}
        </StatusChip>,
        <StatusChip key="interval">{t("every {{interval}}", { interval: `${totalMs} ms` })}</StatusChip>,
      ]}
      actions={
        running ? (
          <button onClick={() => void stopAutoClicker()} className={BAR_DANGER_ACTION} data-testid="auto-clicker-stop">
            {t("Stop")}
          </button>
        ) : (
          <button
            onClick={() => void start()}
            disabled={busy || blocker !== null}
            aria-describedby={blocker ? reasonId : undefined}
            className={TURN_ON_ACTION}
            data-testid="auto-clicker-start"
          >
            {t("Start auto clicker")}
          </button>
        )
      }
      reason={blocker ? { id: reasonId, text: blocker } : null}
      message={error ? { text: error, tone: "error" } : lastStop ? { text: t(lastStop), tone: "muted" } : null}
    />
  );

  const panel = (
    <>
      <PanelSection title={t("Click")}>
        <PanelRow
          label={t("Button")}
          control={
            <div role="radiogroup" aria-label={t("Button")} className="flex gap-1">
              {[false, true].map((right) => (
                <button
                  key={String(right)}
                  type="button"
                  role="radio"
                  aria-checked={rightButton === right}
                  disabled={running}
                  onClick={() => setRightButton(right)}
                  className={`${BAR_ACTION} ${rightButton === right ? "ring-1 ring-[var(--accent-color)]" : ""}`}
                >
                  {right ? t("Right") : t("Left")}
                </button>
              ))}
            </div>
          }
        />
        <PanelToggle label="Double click" checked={doubleClick} onChange={setDoubleClick} disabled={running} />
      </PanelSection>
      <PanelSection title={t("Interval")} testId="auto-clicker-interval">
        <div className="grid grid-cols-4 gap-1.5">
          {(["hours", "minutes", "seconds", "ms"] as const).map((part) => (
            <label key={part} className="flex flex-col gap-1 text-[11px] theme-muted">
              {partLabels[part]}
              <NumericInput
                value={interval[part]}
                onChange={(v) => setIntervalParts((prev) => ({ ...prev, [part]: v }))}
                min={0}
                max={part === "ms" ? 999 : part === "hours" ? 24 : 59}
                integer
                disabled={running}
                className={PANEL_NUMBER}
                ariaLabel={partLabels[part]}
              />
            </label>
          ))}
        </div>
        {totalMs < AUTO_CLICKER_WARN_BELOW_MS ? (
          <p role="note" className="mt-2 text-[12px] text-[var(--status-launching-ink)]">
            {t("Below about 50 ms Roblox may miss clicks. The lowest is 20 ms.")}
          </p>
        ) : null}
      </PanelSection>
      <PanelSection title={t("Rotate accounts")} testId="auto-clicker-rotate">
        {IS_PRO_BUILD ? (
          <>
            <PanelToggle
              label="Rotate accounts"
              checked={rotate}
              onChange={setRotate}
              disabled={running}
              hint={t("A few clicks on each account, then the next one comes to the front.")}
            />
            {rotate ? (
              <>
                <PanelRow
                  label={t("Clicks per account")}
                  control={
                    <NumericInput
                      value={clicksPerAccount}
                      onChange={setClicksPerAccount}
                      min={1}
                      max={10000}
                      integer
                      disabled={running}
                      className={PANEL_NUMBER}
                      ariaLabel={t("Clicks per account")}
                    />
                  }
                />
                <ul className="mt-1 flex flex-col gap-1" aria-label={t("Accounts to rotate")}>
                  {open.length === 0 ? <li className="text-[12px] theme-muted">{t("No account has a client opened by MultiAlt.")}</li> : null}
                  {open.map((a) => (
                    <li key={a.UserID}>
                      <label className="flex items-center gap-2 text-[12.5px]">
                        <input
                          type="checkbox"
                          checked={rotateIds.includes(a.UserID)}
                          disabled={running}
                          onChange={(e) =>
                            setRotateIds((prev) =>
                              e.target.checked ? [...prev, a.UserID] : prev.filter((id) => id !== a.UserID)
                            )
                          }
                        />
                        {accountLabel(a)}
                      </label>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </>
        ) : (
          <button
            type="button"
            data-testid="auto-clicker-rotate-locked"
            onClick={() => openUpgradeDialog("auto_clicker_pro")}
            className="flex w-full items-center gap-2 text-start text-[12.5px] theme-muted"
          >
            <Lock size={13} strokeWidth={1.9} aria-hidden />
            {t("Rotate accounts")}
            <ProBadge feature="auto_clicker_pro" />
          </button>
        )}
      </PanelSection>
    </>
  );

  return (
    <AfkShell bar={bar} panel={panel} panelLabel={t("Settings")}>
      <div className="px-6 py-4">
        <CenterHeading
          title={t("Where to click")}
          count={points.length > 0 ? `${points.length}` : null}
          actions={
            <>
              <button
                type="button"
                onClick={() => void mark(false)}
                disabled={running || marking}
                className={BAR_ACTION}
                data-testid="auto-clicker-mark"
              >
                <Crosshair size={14} strokeWidth={1.8} aria-hidden />
                {marking ? t("Click a spot on the account's window...") : t("Mark")}
              </button>
              <button
                type="button"
                onClick={() => void mark(true)}
                disabled={running || marking || points.length === 0}
                className={BAR_ACTION}
                data-testid="auto-clicker-add-position"
                data-pro-feature="auto_clicker_pro"
              >
                {IS_PRO_BUILD ? <Plus size={14} strokeWidth={1.8} aria-hidden /> : <Lock size={13} strokeWidth={1.9} aria-hidden />}
                {t("Add position")}
                <ProBadge feature="auto_clicker_pro" />
              </button>
            </>
          }
        />
        {points.length === 0 ? (
          <p className="mt-3 text-[13px] theme-muted">
            {t("Press Mark, then click the spot on the account's window. The account is the one you click on.")}
          </p>
        ) : (
          <ol className="mt-3 flex flex-col gap-1.5" data-testid="auto-clicker-points">
            {points.map((p, i) => (
              <li key={`${i}-${p.xPct}-${p.yPct}`} className="flex items-center gap-2 text-[13px]">
                <span className="tabular-nums theme-muted">{i + 1}.</span>
                <span>{t("{{x}}% across, {{y}}% down", { x: p.xPct.toFixed(1), y: p.yPct.toFixed(1) })}</span>
                <button
                  type="button"
                  aria-label={t("Remove")}
                  title={t("Remove")}
                  disabled={running}
                  onClick={() => setPoints((prev) => prev.filter((_, j) => j !== i))}
                  className="rounded p-0.5 theme-muted hover:text-[var(--panel-fg)]"
                >
                  <X size={13} strokeWidth={1.9} aria-hidden />
                </button>
              </li>
            ))}
          </ol>
        )}
        {!rotate && account !== null ? (
          <p className="mt-3 text-[12.5px] theme-muted" data-testid="auto-clicker-account">
            {t("Account: {{name}}", { name: nameOf(account) })}
          </p>
        ) : null}
      </div>
    </AfkShell>
  );
}
