import { useId, useRef, useState, type KeyboardEvent } from "react";
import { AppWindow, Clapperboard, Crosshair, Keyboard, Lock, MousePointerClick, Send, Users, X } from "lucide-react";
import { formatAfkPoint, readAfkPoint, type AfkMode } from "../../afkClickPoint";
import { useListSelection } from "../../hooks/useListSelection";
import { NumericInput } from "../ui/NumericInput";
import { buttonClass } from "../ui/Button";
import { AfkAccountCard } from "./AfkAccountCard";
import { AfkStatsSection } from "./AfkStatsSection";
import { BAR_ACTION, BAR_DANGER_ACTION, ModeStatusBar, StatusChip, TURN_ON_ACTION } from "./ModeStatusBar";
import {
  AfkShell,
  CenterHeading,
  Disclosure,
  PANEL_NUMBER,
  PanelRandom,
  PanelRow,
  PanelSection,
  PanelTitle,
  PanelToggle,
} from "./AfkShell";
import {
  formatAfkCountdown,
  formatAfkElapsed,
  parseAfkMode,
  useClicksController,
  afkFirstPressWaitsForIdle,
  type ClicksController,
  type ClicksTabOptions,
} from "./clicks/useClicksController";
import { AfkKeyField } from "./clicks/AfkKeyField";
import { ClickPreview } from "./preview/ClickPreview";
import { afkKeyLabel } from "./clicks/afkKeyLabels";
import { formatAfkIntervalSeconds } from "./afkInterval";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProBadge } from "../../pro/ProBadge";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";

export { formatAfkElapsed };

const SMALL_BUTTON = buttonClass({ variant: "secondary", size: "sm" });

/**
 * Aba de cliques AFK do Modo AFK (antes o diálogo de AFK mode): o app manda uma
 * tecla, ou um clique, de tempo em tempo, para a janela de cada conta que está
 * no modo — para o jogo não contar a conta como parada e não precisar de rejoin.
 *
 * A tela tem duas obrigações que não são enfeite:
 * 1. dizer que **cada ciclo tira o foco da janela do usuário** e só o devolve
 *    depois da última conta — cerca de meio segundo por conta (é o preço do
 *    `SendInput`, que só alcança a janela em primeiro plano);
 * 2. só gravar tecla que o backend sabe mandar: a pessoa clica no campo e
 *    aperta a tecla ou a combinação (`AfkKeyField`), e o que não daria em nada é
 *    recusado com o motivo. Sem tecla padrão, porque ligar o modo não pode mexer
 *    no personagem com uma tecla que o usuário não escolheu.
 *
 * No modo **clique** não há tecla: cada conta leva um clique esquerdo num ponto
 * relativo (%) da janela dela — o padrão, ou o próprio da conta. O Marcar abre
 * o seletor de ponto e o próximo clique numa janela de conta é o ponto
 * (commands/afk_point_picker.rs).
 *
 * Desenho da direção B (dono, 21/11/2026): a barra de comando e os cartões das
 * contas no centro, os ajustes no painel da direita, e o texto longo de como o
 * ciclo funciona fechado em "How a cycle works".
 */
export function ClicksTab(props: ClicksTabOptions & { onNavigate?: () => void }) {
  const ctl = useClicksController(props);
  const { t, running } = ctl;
  const reasonId = useId();

  const sendNowLabel = ctl.sendingNow
    ? t("Sending...")
    : ctl.recordingMode
      ? t("Play now")
      : ctl.clickMode
        ? t("Click now")
        : t("Send the key now");

  const sendNow = (
    <button
      onClick={() => void ctl.handleSendNow()}
      disabled={ctl.sendingNow || !running || !ctl.sendReady || ctl.inAfk.length === 0}
      className={BAR_ACTION}
    >
      <Send size={14} strokeWidth={1.8} aria-hidden />
      {sendNowLabel}
    </button>
  );

  // A receita em fichas: o que manda, de quanto em quanto, para quantas contas.
  const modeChip = ctl.recordingMode ? (
    <StatusChip key="mode" icon={<Clapperboard size={12} strokeWidth={1.9} aria-hidden />}>
      {t("Play the recording")}
    </StatusChip>
  ) : ctl.clickMode ? (
    <StatusChip key="mode" icon={<MousePointerClick size={12} strokeWidth={1.9} aria-hidden />}>
      {t("Mouse click")}
    </StatusChip>
  ) : (
    <StatusChip key="mode" icon={<Keyboard size={12} strokeWidth={1.9} aria-hidden />}>
      {ctl.keyAllowed ? `${t("Key press")} · ${t(afkKeyLabel(ctl.effectiveKey))}` : t("Key press")}
    </StatusChip>
  );
  const every = formatAfkIntervalSeconds(ctl.intervalSeconds);
  const top = ctl.maxMinutesPart * 60 + ctl.maxSecondsPart;
  const intervalChip = (
    <StatusChip key="interval">
      {ctl.randomOn && top > ctl.intervalSeconds
        ? t("every {{interval}}, up to {{max}}", { interval: every, max: formatAfkIntervalSeconds(top) })
        : t("every {{interval}}", { interval: every })}
    </StatusChip>
  );
  const accountsChip = (
    <StatusChip
      key="accounts"
      tone={ctl.inAfk.length === 0 ? "warn" : running ? "ok" : "plain"}
      icon={<Users size={12} strokeWidth={1.9} aria-hidden />}
    >
      {t("{{count}} of {{total}} accounts", { count: ctl.inAfk.length, total: ctl.candidates.length })}
    </StatusChip>
  );

  const facts = running
    ? [
        t("Running for {{elapsed}}", {
          elapsed: formatAfkElapsed(ctl.status?.startedAtMs ?? null, ctl.nowMs),
        }),
        ctl.statusByUserId.size > 0 ? t("Sends so far: {{count}}", { count: ctl.totalSends }) : null,
        ctl.waitingFullscreen ? (
          <span key="fullscreen" role="status" className="text-[var(--status-launching-ink)]">
            {t("Waiting: a fullscreen window is in front")}
          </span>
        ) : null,
      ]
    : [t("Sends a key or a click so accounts do not go idle")];

  // O que impede de ligar vai ao lado do botão; a parada de emergência e o
  // lembrete de chacoalhar o mouse ficam na linha de baixo da barra.
  const blocker = !running && !ctl.busy ? ctl.startBlocker : null;
  const message = ctl.statusMessage && ctl.statusMessage.text !== ctl.startBlocker ? ctl.statusMessage : null;

  const bar = (
    <ModeStatusBar
      testId="clicks-status"
      dataTour="afk-clicks-start"
      running={running}
      title={running ? t("AFK clicks are on") : t("AFK clicks are off")}
      facts={facts}
      chips={[modeChip, intervalChip, accountsChip]}
      actions={
        running ? (
          <>
            {sendNow}
            <button onClick={() => void ctl.handleStop()} disabled={ctl.busy} className={BAR_DANGER_ACTION}>
              {t("Turn off AFK mode")}
            </button>
          </>
        ) : (
          <>
            <button
              onClick={() => void ctl.handleStart()}
              disabled={!ctl.canStart}
              aria-describedby={blocker ? reasonId : undefined}
              className={TURN_ON_ACTION}
            >
              {t("Turn on AFK mode")}
            </button>
            {sendNow}
          </>
        )
      }
      reason={blocker ? { id: reasonId, text: blocker } : null}
      message={message}
    />
  );

  return (
    <AfkShell bar={bar} panel={<SettingsPanel ctl={ctl} />} panelLabel={t("Settings")} panelTour="afk-clicks-settings">
      <AccountsArea ctl={ctl} onNavigate={props.onNavigate} />
    </AfkShell>
  );
}

/** "What to send": as três opções à vista, a gravação travada com o selo na grátis. */
function SendKindPicker({ ctl }: { ctl: ClicksController }) {
  const { t, configDisabled } = ctl;
  const refs = useRef<Record<AfkMode, HTMLButtonElement | null>>({ key: null, click: null, recording: null });
  const options: { value: AfkMode; label: string; Icon: typeof Keyboard; locked: boolean }[] = [
    { value: "key", label: t("Key press"), Icon: Keyboard, locked: false },
    { value: "click", label: t("Mouse click"), Icon: MousePointerClick, locked: false },
    // "Play the recording" é PRO: selo nas duas builds; na grátis a opção
    // aparece travada e escolher abre os planos, sem trocar o modo.
    {
      value: "recording",
      label: t("Play the recording"),
      Icon: IS_PRO_BUILD ? Clapperboard : Lock,
      locked: !IS_PRO_BUILD,
    },
  ];
  const pick = (value: AfkMode, locked: boolean) => {
    if (locked) {
      openUpgradeDialog("recordings");
      return;
    }
    if (value !== ctl.effectiveMode) ctl.setMode(parseAfkMode(value) as AfkMode);
  };
  // Grupo de rádio: as setas andam entre as opções livres e já escolhem.
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const free = options.filter((o) => !o.locked);
    const at = free.findIndex((o) => o.value === ctl.effectiveMode);
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const forward = e.key === "ArrowDown" || (e.key === "ArrowRight" && !rtl) || (e.key === "ArrowLeft" && rtl);
    const next = free[(at + (forward ? 1 : free.length - 1)) % free.length];
    pick(next.value, false);
    refs.current[next.value]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={t("What to send")} className="afk-send-kind">
      {options.map(({ value, label, Icon, locked }) => {
        const checked = ctl.effectiveMode === value;
        return (
          <button
            key={value}
            ref={(el) => {
              refs.current[value] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            disabled={configDisabled}
            onClick={() => pick(value, locked)}
            onKeyDown={onKeyDown}
            className="afk-send-option"
          >
            <Icon size={14} strokeWidth={1.8} aria-hidden />
            <span className="truncate">{label}</span>
            {value === "recording" ? <ProBadge feature="recordings" /> : null}
          </button>
        );
      })}
    </div>
  );
}

function SettingsPanel({ ctl }: { ctl: ClicksController }) {
  const { t, clickMode, configDisabled, capture } = ctl;
  // A pré-visualização do ponto (grátis): desligada até a pessoa pedir, porque
  // cada foto pede à janela do jogo que se desenhe.
  const [preview, setPreview] = useState(false);
  return (
    <>
      <PanelTitle>{t("Settings")}</PanelTitle>
      {/* Estatísticas do Modo AFK (onda 4 do lote RAM+): só leitura, em cima dos ajustes. */}
      <AfkStatsSection status={ctl.status} nowMs={ctl.nowMs} />
      <PanelSection title={t("Sending")}>
        {/* Minutos + segundos, contados do fim de cada ciclo. Piso de 5 s
            (`clamp_afk_interval_seconds`): abaixo disso o Start não liga. */}
        <PanelRow
          label={t("Send every")}
          hint={ctl.intervalTooShort ? t("At least 5 seconds.") : null}
          control={
            <>
              <NumericInput
                value={ctl.intervalMinutesPart}
                min={0}
                max={120}
                integer
                disabled={configDisabled}
                ariaLabel={t("Send every: minutes")}
                onChange={ctl.setIntervalMinutes}
                onCommit={(v) => ctl.persist("IntervalMinutes", String(v))}
                containerClassName="relative w-[52px]"
                className={PANEL_NUMBER}
              />
              <span className="afk-unit">{t("min")}</span>
              <NumericInput
                value={ctl.intervalSecondsPart}
                min={0}
                max={59}
                integer
                disabled={configDisabled}
                ariaLabel={t("Send every: seconds")}
                onChange={ctl.setIntervalSecondsPart}
                onCommit={(v) => ctl.persist("IntervalSeconds", String(v))}
                containerClassName="relative w-[52px]"
                className={PANEL_NUMBER}
              />
              <span className="afk-unit">s</span>
            </>
          }
        />
        {/* Random: o campo de cima vira o mínimo e este é o teto; cada conta
            sorteia uma espera nova entre os dois a cada envio. */}
        <PanelRandom enabled={ctl.randomOn} onToggle={ctl.setRandomOn} disabled={configDisabled} ariaLabel={t("Send every")}>
          <NumericInput
            value={ctl.maxMinutesPart}
            min={0}
            max={120}
            integer
            disabled={configDisabled}
            ariaLabel={t("Up to: minutes")}
            onChange={ctl.setMaxMinutes}
            onCommit={(v) => ctl.persist("IntervalMaxMinutes", String(v))}
            containerClassName="relative w-[52px]"
            className={PANEL_NUMBER}
          />
          <span className="afk-unit">{t("min")}</span>
          <NumericInput
            value={ctl.maxSecondsPart}
            min={0}
            max={59}
            integer
            disabled={configDisabled}
            ariaLabel={t("Up to: seconds")}
            onChange={ctl.setMaxSecondsPart}
            onCommit={(v) => ctl.persist("IntervalMaxSeconds", String(v))}
            containerClassName="relative w-[52px]"
            className={PANEL_NUMBER}
          />
          <span className="afk-unit">s</span>
        </PanelRandom>
        {ctl.maxBelowMinimum ? (
          <div className="afk-row-hint !mt-0 pb-2">
            {t("The top must be above the time you send every, or the time stays fixed.")}
          </div>
        ) : null}
        <PanelRow label={t("What to send")} stacked control={<SendKindPicker ctl={ctl} />} />
        {ctl.recordingMode ? (
          <div className="afk-row-hint !mt-0 pb-2">
            {t(
              "Each account plays its On anti-AFK recording (its own, or the global one) from start to end on every turn. The After auto-reconnect recording is a separate choice. Pick both in the Recordings tab; the list below shows the anti-AFK one next to each account."
            )}
          </div>
        ) : clickMode ? (
          <>
          <PanelRow
            label={t("Click point")}
            info={t(
              "Mark takes the point from your next click inside the Roblox window of any account in the list. The point is a percentage of the window, so it lands in the same place in windows of any size. An account can have its own point below."
            )}
            hint={
              capture ? (
                <span className="text-[var(--status-online-ink)]" role="status">
                  {t("Click where the click should land · Esc to cancel")}
                </span>
              ) : null
            }
            control={
              <>
                <span className="font-mono text-[12px] tabular-nums text-[var(--ink)]">
                  {formatAfkPoint(ctl.effectivePoint)}
                </span>
                <button
                  onClick={() => void ctl.startMark("default")}
                  disabled={configDisabled || capture !== null}
                  aria-label={t("Mark the click point for all accounts")}
                  className={SMALL_BUTTON}
                >
                  <Crosshair size={13} strokeWidth={1.8} aria-hidden />
                  {t("Mark")}
                </button>
              </>
            }
          />
          <PanelToggle
            label="Preview"
            checked={preview}
            onChange={setPreview}
            info={t(
              "Shows a picture of the chosen account's Roblox window with the click point on it. Drag the point to move it. The picture is taken when you open it and when you press Refresh, not live."
            )}
          />
          {preview ? <ClickPreview ctl={ctl} /> : null}
          </>
        ) : (
          <PanelRow
            // "Key" sozinho é a chave de campo da conta ("Chave" em pt), da
            // tela de campos; aqui é tecla, e precisa de texto próprio.
            label={t("Key to send")}
            stacked
            hint={
              !ctl.keyAllowed && !ctl.running ? (
                <span className="text-[var(--status-launching-ink)]">
                  {t(
                    "Click the field and press a key or a combination like Ctrl+E — AFK mode does not start without a key you picked"
                  )}
                </span>
              ) : null
            }
            control={
              <AfkKeyField
                value={ctl.effectiveKey}
                baseKeys={ctl.store.afkKeys}
                disabled={configDisabled}
                onChange={ctl.setKey}
              />
            }
          />
        )}
      </PanelSection>

      <PanelSection title={t("Sounds")}>
        <PanelToggle label="Beep when a cycle finishes" checked={ctl.beepOnCycle} onChange={ctl.setBeepOnCycle} />
        <PanelToggle
          label="Beep 3 seconds before a cycle"
          checked={ctl.beepBeforeCycle}
          onChange={ctl.setBeepBeforeCycle}
          info={t("A different, rising beep, so you can let go of the mouse and keyboard before the focus moves.")}
        />
      </PanelSection>

      <PanelSection title={t("Windows")}>
        <PanelToggle
          label="Keep Roblox windows out of sight"
          checked={ctl.hideWindows}
          onChange={ctl.setHideWindows}
          hint={t(
            "A Roblox window that was minimized or covered does its turn without showing up, so you can keep watching or working. In click and recording modes the mouse pointer still jumps to the click point for a moment."
          )}
        />
        <PanelToggle
          label="Wait while a fullscreen window is in front"
          checked={ctl.waitForFullscreen}
          onChange={ctl.setWaitForFullscreen}
          hint={t(
            "With a video or another game in fullscreen in front, the cycle waits instead of taking the focus, for up to 5 minutes past the account's turn."
          )}
        />
      </PanelSection>

      {/* O texto que se lê uma vez fica fechado (antes eram ~110 palavras
          sempre abertas no fim do cartão de ajustes). */}
      <Disclosure summary={t("How a cycle works")} testId="afk-cycle-help">
        <p>
          {t(
            "Each cycle takes the focus away from the window you are using: it brings the Roblox window of each account whose turn it is to the front, one after another, for about half a second each, and gives the focus back only after the last one — about 4 seconds with 10 accounts."
          )}{" "}
          {t("Meanwhile, what you type goes to the Roblox window, not to the program you were using.")}
        </p>
        {clickMode ? (
          <p>
            {t(
              "In click mode the cursor also jumps to the point and comes back, and the cycle takes about 1.2 seconds per account: the game has to see the mouse move and get a focus click before the real one."
            )}
          </p>
        ) : null}
        {ctl.recordingMode ? (
          <p>
            {t(
              "With a recording, each window stays in front for the whole recording, so the cycle takes as long as the recordings add up to."
            )}
          </p>
        ) : null}
        <p>
          {t(
            "And when Windows keeps the window in the background — which is what it usually does while this app is not the one you are using — nothing is sent at all, and the account below says so."
          )}
        </p>
      </Disclosure>
    </>
  );
}

function AccountsArea({ ctl, onNavigate }: { ctl: ClicksController; onNavigate?: () => void }) {
  const { t, store, running, inAfk, candidates, statusByUserId, clickMode, capture } = ctl;
  const headingId = useId();
  // Shift, Ctrl e arrastar por cima dos cartões, como na lista principal.
  const selection = useListSelection<number>({
    order: candidates.map((a) => a.UserID),
    isSelected: (id) => inAfk.includes(id),
    apply: (ids, on) => ctl.setAccountsOn(ids, on),
  });
  const errors = running
    ? [...statusByUserId.values()].filter((a) => a.lastError || a.lastErrorCode).slice(0, 4)
    : [];
  return (
    <section data-tour="afk-clicks-accounts" aria-labelledby={headingId} className="space-y-3">
      {running && ctl.focusDenied ? (
        <div className="afk-note">
          <span>
            {t(
              "Windows only lets an app change which window is in front in some situations, so the automatic send can be skipped for a while."
            )}{" "}
            {clickMode
              ? t(
                  "\"Click now\" works because you just clicked this window, and the manager being the window you are using makes the next cycle go through."
                )
              : t(
                  "\"Send the key now\" works because you just clicked this window, and the manager being the window you are using makes the next cycle go through."
                )}
          </span>
        </div>
      ) : null}

      <CenterHeading
        id={headingId}
        title={t("Accounts in AFK mode")}
        count={candidates.length > 0 ? `${inAfk.length} / ${candidates.length}` : null}
        actions={
          candidates.length > 0 ? (
            <>
              <button
                type="button"
                onClick={ctl.addAllAccounts}
                disabled={inAfk.length === candidates.length}
                className={SMALL_BUTTON}
              >
                {t("Add all")}
              </button>
              <button type="button" onClick={ctl.clearAccounts} disabled={inAfk.length === 0} className={SMALL_BUTTON}>
                {t("Clear")}
              </button>
            </>
          ) : null
        }
      />

      {candidates.length === 0 ? (
        <div className="afk-empty">
          <span className="afk-empty-icon" aria-hidden>
            <AppWindow size={18} strokeWidth={1.8} />
          </span>
          <div className="afk-empty-title">{t("No Roblox client opened by this app yet")}</div>
          <p className="afk-empty-text">
            {t("Open an account first: AFK mode only reaches a Roblox client this app opened.")}
          </p>
          <button
            type="button"
            onClick={() => {
              store.setActivePage("accounts");
              onNavigate?.();
            }}
            className={`${SMALL_BUTTON} mt-1`}
          >
            <Users size={13} strokeWidth={1.8} aria-hidden />
            {t("Go to Accounts")}
          </button>
        </div>
      ) : (
        <div className="afk-grid">
          {candidates.map((account) => {
            const picked = inAfk.includes(account.UserID);
            const row = statusByUserId.get(account.UserID);
            const name = ctl.accountName(account.UserID);
            const ownPoint = readAfkPoint(account.Fields);
            const hasClient = store.launchedByProgram.has(account.UserID);
            const recordingName = ctl.recordingMode && picked ? ctl.recordingNameFor(account.UserID) : null;
            return (
              <AfkAccountCard
                key={account.UserID}
                account={account}
                name={name}
                picked={picked}
                rowProps={selection.rowProps(account.UserID)}
                onToggle={(e) => selection.toggle(account.UserID, e)}
                tone={hasClient ? "ingame" : "none"}
                ring={hasClient}
                status={
                  <>
                    {!hasClient ? (
                      <span className="ui-chip ui-chip-warn">{t("no client")}</span>
                    ) : row?.lastErrorCode === "focusDenied" ? (
                      <span className="ui-chip ui-chip-warn">{t("not sent")}</span>
                    ) : null}
                    {running && picked ? (
                      <span className="font-mono">
                        {t("next {{time}}", {
                          time: afkFirstPressWaitsForIdle(ctl.status)
                            ? t("when idle")
                            : formatAfkCountdown(row?.nextSendAtMs ?? null, ctl.nowMs, ctl.intervalSeconds * 1000),
                        })}
                      </span>
                    ) : picked ? (
                      ctl.recordingMode ? null : <span>{t("Ready")}</span>
                    ) : (
                      <span>{t("Not in AFK mode")}</span>
                    )}
                    {ctl.recordingMode && picked ? (
                      <span
                        className={`max-w-full truncate ${recordingName ? "" : "text-[var(--status-launching-ink)]"}`}
                        title={recordingName ?? undefined}
                      >
                        {recordingName ?? t("no recording")}
                      </span>
                    ) : null}
                  </>
                }
                foot={
                  // O ponto próprio é lido a cada ciclo, então muda com a
                  // sessão ligada.
                  clickMode && picked ? (
                    <>
                    {ownPoint ? (
                        <span className="font-mono tabular-nums text-[var(--ink)]">{formatAfkPoint(ownPoint)}</span>
                      ) : (
                        <span>{t("Default point")}</span>
                      )}
                    <button
                      type="button"
                      onClick={() => void ctl.startMark(account.UserID)}
                      disabled={capture !== null}
                      aria-label={t("Mark the click point for {{name}}", { name })}
                      title={t("Mark")}
                      className="afk-icon-btn"
                    >
                      <Crosshair size={14} strokeWidth={1.8} aria-hidden />
                    </button>
                    {ownPoint ? (
                      <button
                        type="button"
                        onClick={() => void ctl.clearOwnPoint(account.UserID)}
                        aria-label={t("Use the default point for {{name}}", { name })}
                        title={t("Use default")}
                        className="afk-icon-btn"
                      >
                        <X size={14} strokeWidth={1.8} aria-hidden />
                      </button>
                    ) : null}
                    </>
                  ) : null
                }
              />
            );
          })}
        </div>
      )}

      {errors.map((a) => (
        <div key={a.userId} className="afk-note">
          {ctl.sendErrorText(a.lastErrorCode, a.lastError, ctl.accountName(a.userId))}
        </div>
      ))}
      {running ? (
        <p className="text-[12px] leading-4 theme-muted">
          {t("Stopping interrupts a cycle already under way and never closes a client.")}
        </p>
      ) : null}
    </section>
  );
}
