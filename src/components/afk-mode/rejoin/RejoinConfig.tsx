import { AppWindow, ChevronRight, Gamepad2, KeyRound, X } from "lucide-react";
import { GameBadge } from "../../ui/GameBadge";
import { NumericInput } from "../../ui/NumericInput";
import { buttonClass } from "../../ui/Button";
import { useTr } from "../../../i18n/text";
import { useListSelection } from "../../../hooks/useListSelection";
import type { Account } from "../../../types";
import { CardStatusLine, useAccountStatus } from "../../accounts/AccountStatusLine";
import { AfkAccountCard } from "../AfkAccountCard";
import { CenterHeading, PanelRandom, PanelRow, PanelSection } from "../AfkShell";
import type { RejoinController, ServerMode } from "./useRejoinController";

/**
 * A configuração do Auto Rejoin: quais contas (cartões no centro), para onde
 * rejogam e de quanto em quanto tempo (seções do painel da direita). Pouco
 * texto (pedido do dono, 03/10/2026: a tela tinha conteúdo demais).
 */

const SMALL_BUTTON = buttonClass({ variant: "secondary", size: "sm" });

/** Faixa de "feche o Roblox" quando o Multi Roblox não consegue o mutex. */
export function CloseRobloxAlert({ ctl }: { ctl: RejoinController }) {
  const t = useTr();
  if (!ctl.showCloseRobloxAction || !ctl.closeRobloxAlertMessage) return null;
  return (
    <div className="shrink-0 rounded-lg bg-red-500/10 border border-red-500/20 px-3 py-2 text-xs text-red-300 flex items-center justify-between animate-fade-in">
      <span className="truncate pe-2">{ctl.closeRobloxAlertMessage}</span>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => {
            void ctl.handleCloseRobloxBannerAction();
          }}
          disabled={ctl.closingRoblox}
          className="rounded-md border border-red-500/40 bg-red-500/20 px-2 py-0.5 text-[11px] font-medium text-red-200 transition-colors hover:bg-red-500/30 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {ctl.closingRoblox ? t("Closing...") : t("Close Roblox")}
        </button>
        <button
          onClick={ctl.dismissError}
          type="button"
          aria-label={t("Dismiss")}
          className="rounded p-0.5 text-red-300/80 transition-colors hover:text-red-200"
        >
          <X size={14} strokeWidth={2} aria-hidden />
        </button>
      </div>
    </div>
  );
}

/**
 * As contas para marcar — o mesmo gesto dos cliques AFK: marca quem vai e dá
 * Start. Com o ciclo rodando, a mesma grade mostra só quem está fora dele.
 */
export function AccountsCard({
  ctl,
  accounts,
  title,
}: {
  ctl: RejoinController;
  accounts: Account[];
  title: string;
}) {
  const t = useTr();
  const pickedHere = accounts.filter((a) => ctl.picked.includes(a.UserID)).length;
  // Shift, Ctrl e arrastar por cima dos cartões, como na lista principal.
  const selection = useListSelection<number>({
    order: accounts.map((a) => a.UserID),
    isSelected: (id) => ctl.picked.includes(id),
    apply: (ids, on) => ctl.setAccountsOn(ids, on),
  });
  return (
    <section data-tour="afk-rejoin-accounts" aria-label={title}>
      <CenterHeading
        title={title}
        count={accounts.length > 0 ? `${pickedHere} / ${accounts.length}` : null}
        actions={
          accounts.length > 0 ? (
            <>
              <button type="button" onClick={ctl.selectAllAccounts} className={SMALL_BUTTON}>
                {t("Select all")}
              </button>
              <button type="button" onClick={ctl.clearAccounts} disabled={pickedHere === 0} className={SMALL_BUTTON}>
                {t("Clear")}
              </button>
            </>
          ) : null
        }
      />
      {accounts.length === 0 ? (
        <div className="afk-empty">
          <span className="afk-empty-icon" aria-hidden>
            <AppWindow size={18} strokeWidth={1.8} />
          </span>
          <p className="afk-empty-text">
            {t("Open the accounts first: Auto Rejoin works with the Roblox clients that are open.")}
          </p>
        </div>
      ) : (
        <div className="afk-grid">
          {accounts.map((account) => (
            <RejoinAccountCard
              key={account.UserID}
              account={account}
              name={ctl.accountLabel(account)}
              picked={ctl.picked.includes(account.UserID)}
              rowProps={selection.rowProps(account.UserID)}
              onToggle={(e) => selection.toggle(account.UserID, e)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

/** O cartão com a linha de estado da tela de Contas (em jogo, qual jogo). */
function RejoinAccountCard({
  account,
  name,
  picked,
  rowProps,
  onToggle,
}: {
  account: Account;
  name: string;
  picked: boolean;
  rowProps: React.HTMLAttributes<HTMLElement>;
  onToggle: (e: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const status = useAccountStatus(account);
  return (
    <AfkAccountCard
      account={account}
      name={name}
      picked={picked}
      rowProps={rowProps}
      onToggle={onToggle}
      tone={status.tone}
      ring={status.kind === "ingame"}
      status={<CardStatusLine account={account} status={status} />}
    />
  );
}

function ServerOption({
  ctl,
  mode,
  label,
  children,
}: {
  ctl: RejoinController;
  mode: ServerMode;
  label: string;
  children?: React.ReactNode;
}) {
  const on = ctl.serverMode === mode;
  return (
    <div
      className={`rounded-lg border transition-colors ${
        on ? "theme-accent-border bg-[var(--accent-soft)]" : "theme-border"
      }`}
    >
      <label className="flex cursor-pointer items-center gap-2.5 px-2.5 py-2">
        <input
          type="radio"
          name="rejoin-server"
          value={mode}
          checked={on}
          onChange={() => ctl.chooseServerMode(mode)}
          className="peer sr-only"
        />
        <span
          aria-hidden
          className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--input-focus)] ${
            on ? "theme-accent-border" : "theme-border"
          }`}
        >
          {on ? <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-color)]" /> : null}
        </span>
        <span className="text-[12px] font-medium text-[var(--panel-fg)]">{label}</span>
      </label>
      {on && children ? <div className="px-2.5 pb-2.5 ps-8">{children}</div> : null}
    </div>
  );
}

/** O que a presença disse sobre o jogo das contas marcadas. */
function CurrentGameStatus({ ctl }: { ctl: RejoinController }) {
  const t = useTr();
  const { detection, game } = ctl;
  if (detection === "found") {
    return (
      <div className="space-y-1">
        {game?.name || game?.iconUrl ? (
          <GameBadge name={game?.name ?? null} iconUrl={game?.iconUrl ?? null} placeId={game?.placeId} className="text-[12px] text-[var(--panel-fg)]" />
        ) : (
          <div className="text-[12px] font-mono text-[var(--panel-fg)]">
            {t("Place {{id}}", { id: ctl.detectedPlaceId ?? "" })}
          </div>
        )}
        <div className="text-[11px] leading-4 theme-muted">
          {t("Nobody is closed now. Each rejoin goes back to this game.")}
        </div>
      </div>
    );
  }
  const tone = detection === "mixed" || detection === "missing" ? "text-amber-300" : "theme-muted";
  const text =
    detection === "detecting"
      ? t("Finding the game these accounts are in...")
      : detection === "mixed"
        ? t("The selected accounts are in different games. Tick accounts from one game, or pick a game.")
        : detection === "missing"
          ? t("Could not tell which game these accounts are in. Pick a game.")
          : t("Uses the game of the accounts you tick.");
  return <div className={`text-[11px] leading-4 ${tone}`}>{text}</div>;
}

/** Favoritos (com os VIPs salvos neles) e, fechado, o Place ID digitado. */
function GamePicker({ ctl }: { ctl: RejoinController }) {
  const t = useTr();
  const { favorites, chosenPlaceId, jobId } = ctl;
  const chosenJob = jobId.trim();
  const isFavorite = favorites.some((f) => f.placeId === chosenPlaceId);
  return (
    <div className="space-y-2">
      {chosenPlaceId !== null && !isFavorite ? (
        <div className="text-[12px] text-[var(--panel-fg)]">
          {ctl.game?.name || ctl.game?.iconUrl ? (
            <GameBadge name={ctl.game?.name ?? null} iconUrl={ctl.game?.iconUrl ?? null} placeId={chosenPlaceId} />
          ) : (
            <span className="font-mono">{t("Place {{id}}", { id: chosenPlaceId })}</span>
          )}
        </div>
      ) : null}
      {favorites.length === 0 ? (
        <div className="text-[11px] leading-4 theme-muted">
          {t("No favorite games yet. Star a game in Choose Game and it shows up here.")}
        </div>
      ) : (
        <ul className="max-h-56 space-y-1 overflow-y-auto pe-0.5" aria-label={t("Favorites")}>
          {favorites.map((fav) => {
            const gameOn = chosenPlaceId === fav.placeId && chosenJob === "";
            const vips = fav.vipServers ?? [];
            return (
              <li key={fav.placeId}>
                <button
                  type="button"
                  aria-pressed={gameOn}
                  onClick={() => ctl.pickGame(fav.placeId)}
                  className={`flex w-full items-center gap-2 rounded-md border px-2 py-1 text-start transition-colors ${
                    gameOn ? "theme-accent-border bg-[var(--accent-soft)]" : "border-transparent hover:bg-[var(--panel-soft)]"
                  }`}
                >
                  {fav.iconUrl ? (
                    <img src={fav.iconUrl} alt="" className="h-5 w-5 shrink-0 rounded" loading="lazy" />
                  ) : (
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[var(--panel-soft)] theme-muted" aria-hidden>
                      <Gamepad2 size={12} strokeWidth={1.75} />
                    </span>
                  )}
                  <span className="truncate text-[12px] text-[var(--panel-fg)]" title={fav.name}>
                    {fav.name}
                  </span>
                </button>
                {vips.length > 0 ? (
                  <div className="mt-1 flex flex-wrap gap-1 ps-7">
                    {vips.map((vip) => {
                      const vipOn = chosenPlaceId === fav.placeId && chosenJob === vip.link;
                      return (
                        <button
                          key={vip.id}
                          type="button"
                          aria-pressed={vipOn}
                          onClick={() => ctl.pickGame(fav.placeId, vip.link)}
                          title={t("Private server")}
                          className={`inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] transition-colors ${
                            vipOn
                              ? "border-amber-400/50 bg-amber-500/15 text-amber-100"
                              : "theme-border text-amber-200/90 hover:bg-[var(--panel-soft)]"
                          }`}
                        >
                          <KeyRound size={11} strokeWidth={1.75} aria-hidden />
                          <span className="truncate">{vip.name}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center gap-1 text-[11px] theme-muted hover:text-[var(--panel-fg)] [&::-webkit-details-marker]:hidden">
          <ChevronRight size={12} strokeWidth={2} className="transition-transform group-open:rotate-90 rtl:group-open:-rotate-90" aria-hidden />
          {t("Type a Place ID")}
        </summary>
        <div className="mt-1.5 grid grid-cols-1 gap-1.5">
          <input
            value={ctl.placeId}
            onChange={(e) => ctl.updatePlaceId(e.target.value)}
            placeholder={t("Place ID")}
            aria-label={t("Place ID")}
            inputMode="numeric"
            className="sidebar-input text-xs font-mono"
          />
          <input
            value={ctl.jobId}
            onChange={(e) => ctl.updateJobId(e.target.value)}
            placeholder={t("Job ID or private server link (optional)")}
            aria-label={t("Job ID or private server link (optional)")}
            className="sidebar-input text-xs font-mono"
          />
        </div>
      </details>
    </div>
  );
}

/** Para onde o ciclo rejoga: onde as contas já estão (padrão) ou um jogo escolhido. */
export function ServerCard({ ctl }: { ctl: RejoinController }) {
  const t = useTr();
  return (
    <div data-tour="afk-rejoin-server">
      <PanelSection title={t("Server")}>
        <div role="radiogroup" aria-label={t("Server")} className="space-y-1.5 pt-1">
        <ServerOption ctl={ctl} mode="current" label={t("The game they are playing now")}>
          <CurrentGameStatus ctl={ctl} />
        </ServerOption>
        <ServerOption ctl={ctl} mode="game" label={t("A game I pick")}>
          <GamePicker ctl={ctl} />
        </ServerOption>
        </div>
      </PanelSection>
    </div>
  );
}

/**
 * Os limites são os do backend (`src-tauri/src/commands/botting.rs`):
 * `clamp_botting_interval_minutes` 10..480 e
 * `clamp_botting_launch_delay_seconds` 5..120.
 */
export function TimingCard({ ctl }: { ctl: RejoinController }) {
  const t = useTr();
  const fields = [
    {
      label: t("Rejoin every"),
      ariaLabel: t("Rejoin every (minutes)"),
      maxAriaLabel: t("Rejoin every, up to (minutes)"),
      unit: t("min"),
      value: ctl.intervalMinutes,
      min: 10,
      max: 480,
      onChange: ctl.setIntervalMinutes,
      onCommit: (v: number) => void ctl.saveDraft({ interval: v }),
      random: ctl.intervalRandom,
      maxValue: ctl.intervalMaxMinutes,
      onRandom: (on: boolean) => {
        ctl.setIntervalRandom(on);
        // Ligar já deixa um teto acima do mínimo, para a faixa existir.
        const top =
          ctl.intervalMaxMinutes > ctl.intervalMinutes ? ctl.intervalMaxMinutes : Math.min(480, ctl.intervalMinutes * 2);
        if (on) ctl.setIntervalMaxMinutes(top);
        void ctl.saveDraft({ intervalRandom: on, intervalMax: on ? top : ctl.intervalMaxMinutes });
      },
      onMaxChange: ctl.setIntervalMaxMinutes,
      onMaxCommit: (v: number) => void ctl.saveDraft({ intervalMax: v }),
    },
    {
      label: t("Time between launches"),
      ariaLabel: t("Time between launches (seconds)"),
      maxAriaLabel: t("Time between launches, up to (seconds)"),
      unit: t("s"),
      value: ctl.launchDelaySeconds,
      min: 5,
      max: 120,
      onChange: ctl.setLaunchDelaySeconds,
      onCommit: (v: number) => void ctl.saveDraft({ delay: v }),
      random: ctl.delayRandom,
      maxValue: ctl.delayMaxSeconds,
      onRandom: (on: boolean) => {
        ctl.setDelayRandom(on);
        const top =
          ctl.delayMaxSeconds > ctl.launchDelaySeconds ? ctl.delayMaxSeconds : Math.min(120, ctl.launchDelaySeconds * 2);
        if (on) ctl.setDelayMaxSeconds(top);
        void ctl.saveDraft({ delayRandom: on, delayMax: on ? top : ctl.delayMaxSeconds });
      },
      onMaxChange: ctl.setDelayMaxSeconds,
      onMaxCommit: (v: number) => void ctl.saveDraft({ delayMax: v }),
    },
  ];
  return (
    <PanelSection title={t("Timing")}>
      {fields.map((field) => (
        <div key={field.ariaLabel}>
          <PanelRow
            label={field.label}
            control={
              <>
                <NumericInput
                  ariaLabel={field.ariaLabel}
                  value={field.value}
                  min={field.min}
                  max={field.max}
                  step={1}
                  integer
                  showStepper
                  disabled={ctl.running}
                  onChange={field.onChange}
                  onCommit={field.onCommit}
                  containerClassName="relative w-[84px]"
                  className="ui-field ui-field-sm w-full pe-9 tabular-nums disabled:opacity-60"
                />
                <span className="afk-unit w-6">{field.unit}</span>
              </>
            }
          />
          <PanelRandom enabled={field.random} onToggle={field.onRandom} disabled={ctl.running} ariaLabel={field.label}>
            <NumericInput
              ariaLabel={field.maxAriaLabel}
              value={field.maxValue}
              min={field.min}
              max={field.max}
              step={1}
              integer
              showStepper
              disabled={ctl.running}
              onChange={field.onMaxChange}
              onCommit={field.onMaxCommit}
              containerClassName="relative w-[84px]"
              className="ui-field ui-field-sm w-full pe-9 tabular-nums disabled:opacity-60"
            />
            <span className="afk-unit w-6">{field.unit}</span>
          </PanelRandom>
        </div>
      ))}
      <p className="afk-row-hint">
        {t(
          "Each rejoin closes that account's Roblox client and opens it again. Clients of other accounts are never touched."
        )}
      </p>
    </PanelSection>
  );
}
