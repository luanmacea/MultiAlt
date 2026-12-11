import { lazy, Suspense, useEffect, useId, useState, type ReactNode } from "react";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as onTauriEvent } from "@tauri-apps/api/event";
import { Eye, EyeOff, Info, Wallet, X } from "lucide-react";
import { useStore as useAppStore, type GeneratorDialogTab, type GeneratorStatus } from "../../store";
import { collectGroupNames } from "../../types";
import { ENABLE_ACCOUNT_GENERATOR } from "../../featureFlags";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProBadge } from "../../pro/ProBadge";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { useModalClose } from "../../hooks/useModalClose.ts";
import { useBackdropClose } from "../../hooks/useBackdropClose";
import { useTr as useText } from "../../i18n/text.ts";
import { accountInitial, accountLabel, hideAccountAvatar } from "../../utils/accountName";
import { Select } from "../ui/Select.tsx";
import { NumericInput } from "../ui/NumericInput.tsx";
import { RandomRange } from "../ui/RandomRange";
import { SectionLabel } from "../ui/SectionLabel";
import { Button } from "../ui/Button";
import { UnsavedAccountsNotice } from "../layout/UnsavedAccountsNotice";
import {
  formatBalance,
  GENERATOR_ACCOUNT_TYPES,
  GENERATOR_DEFAULT_ACCOUNT_TYPE,
  GENERATOR_DEFAULT_ENDPOINT,
  GENERATOR_DEFAULT_GROUP,
  GENERATOR_DEFAULT_PROVIDER,
  GENERATOR_KEY_PLACEHOLDER,
  GENERATOR_MAX_ACCOUNTS,
  GENERATOR_MAX_DELAY_SECONDS,
  GENERATOR_PROVIDERS,
  useKeyTest,
} from "./generatorOptions";

/**
 * "New Accounts": the two ways to get fresh accounts in one dialog — the paid
 * Account Generator (BloxGen, an API key, the backend in commands/generators.rs)
 * and the free Create Accounts panel. Spec: docs/gpl-rewrite/specs/B10-generator.md §7.
 */

// The sign-up panel is PRO: in the free build the constant is `false` and the
// panel never reaches the bundle.
const SignupPanel = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.SignupPanel })))
  : null;

/** How many "Recently added" rows are kept. */
const RECENT_LIMIT = 50;

const TABS: Array<{ id: GeneratorDialogTab; label: string; hint: string }> = [
  {
    id: "provider",
    label: "Account Generator",
    hint: "Paid — buys ready-made accounts from BloxGen (third party, API key)",
  },
  {
    id: "signup",
    label: "Create Accounts",
    hint: "Free — the app fills Roblox's signup form; you solve the CAPTCHA",
  },
];

/** Phase from the backend → what the status card says, and its colour. */
const PHASES: Record<string, { label: string; tone: string }> = {
  starting: { label: "Starting", tone: "text-[var(--ink-muted)]" },
  generating: { label: "Generating", tone: "text-violet-400" },
  adding: { label: "Adding account", tone: "text-violet-400" },
  cooldown: { label: "Cooldown", tone: "text-cyan-400" },
  waiting: { label: "Waiting to try again", tone: "text-amber-400" },
  completed: { label: "Completed", tone: "text-emerald-400" },
  stopped: { label: "Stopped", tone: "text-[var(--ink-muted)]" },
  error: { label: "Error", tone: "text-red-400" },
};
const IDLE_PHASE = { label: "Idle", tone: "text-[var(--ink-muted)]" };

interface RecentAccount {
  key: number;
  userId: number;
  username: string;
  time: string;
}

interface ProviderForm extends Record<"provider" | "endpoint" | "apiKey" | "accountType", string> {
  extraDelay: number;
  randomDelay: boolean;
  extraDelayTop: number;
  group: string;
  maxAccounts: number;
}

const DEFAULT_FORM: ProviderForm = {
  provider: GENERATOR_DEFAULT_PROVIDER,
  endpoint: GENERATOR_DEFAULT_ENDPOINT,
  apiKey: "",
  accountType: GENERATOR_DEFAULT_ACCOUNT_TYPE,
  extraDelay: 1,
  randomDelay: false,
  extraDelayTop: 0,
  group: GENERATOR_DEFAULT_GROUP,
  maxAccounts: 0,
};

type SettingsMap = Record<string, Record<string, string> | undefined>;

/** A whole number from the INI; what does not parse reads as 0 (not the default). */
function wholeNumber(raw: string | undefined, fallback: string): number {
  const parsed = parseInt(raw || fallback, 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function formFromSettings(all: SettingsMap): ProviderForm {
  const generator = all.Generator ?? {};
  const bloxgen = all.BloxGen ?? {};
  return {
    provider: generator.Provider || GENERATOR_DEFAULT_PROVIDER,
    endpoint: bloxgen.Endpoint || GENERATOR_DEFAULT_ENDPOINT,
    apiKey: bloxgen.ApiKey || "",
    accountType: bloxgen.AccountType || GENERATOR_DEFAULT_ACCOUNT_TYPE,
    extraDelay: wholeNumber(generator.ExtraDelaySeconds, "1"),
    randomDelay: generator.ExtraDelayRandom === "true",
    extraDelayTop: wholeNumber(generator.ExtraDelayMaxSeconds, "0"),
    group: generator.TargetGroup || GENERATOR_DEFAULT_GROUP,
    maxAccounts: wholeNumber(generator.MaxAccounts, "0"),
  };
}

function saveSetting(section: string, key: string, value: string) {
  tauriInvoke("update_setting", { section, key, value }).catch(() => {});
}

/** Seconds left until `atMs`, rounded up: `m:ss`, or `h:mm:ss` from one hour on. */
function countdown(atMs: number, nowMs: number): string {
  const total = Math.max(0, Math.ceil((atMs - nowMs) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}

function clockTime(date: Date): string {
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

/** Ticks once a second while `on`, so the countdown moves. */
function useSecondTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [on]);
  return on ? Math.max(now, Date.now()) : now;
}

export function GeneratorDialog({
  open,
  onClose,
  initialTab = "provider",
}: {
  open: boolean;
  onClose: () => void;
  initialTab?: GeneratorDialogTab;
}) {
  const t = useText();
  const store = useAppStore();
  const modal = useModalClose(open, onClose);
  const { visible, closing, handleClose } = modal;
  const backdropClose = useBackdropClose(handleClose);

  const status = store.generatorStatus;
  const running = status?.active === true;
  // Off by default; a session started elsewhere (a script) still shows here so it can be stopped.
  const paidAvailable = ENABLE_ACCOUNT_GENERATOR || (running && Boolean(status?.provider));

  // O selo do cabeçalho também acompanha a criação de contas no navegador
  // (o painel avisa): com só o BloxGen, ele dizia IDLE com a contagem da
  // próxima conta na tela (print 99, 07/12/2026).
  const [signupActive, setSignupActive] = useState(false);
  const badgeRunning = running || signupActive;

  const [tab, setTab] = useState<GeneratorDialogTab>(initialTab);
  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);
  const shownTab: GeneratorDialogTab = paidAvailable ? tab : "signup";

  const [recent, setRecent] = useState<RecentAccount[]>([]);
  useEffect(() => {
    if (!visible) return;
    let stopListening: (() => void) | null = null;
    let cancelled = false;
    let counter = 0;
    void onTauriEvent<{ userId?: unknown; username?: unknown }>("generator-account-added", (event) => {
      const userId = event.payload?.userId;
      if (typeof userId !== "number") return;
      const name = typeof event.payload?.username === "string" ? event.payload.username : "";
      const entry: RecentAccount = {
        key: Date.now() * 1000 + (counter++ % 1000),
        userId,
        username: name || String(userId),
        time: clockTime(new Date()),
      };
      setRecent((list) => [entry, ...list].slice(0, RECENT_LIMIT));
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else stopListening = unlisten;
    });
    return () => {
      cancelled = true;
      stopListening?.();
    };
  }, [visible]);

  if (!visible) return null;

  const openLoginSettings = () => {
    handleClose();
    store.openSettingsSection("accounts");
  };

  return (
    <div
      className={`modal-layer z-[70] bg-black/60 backdrop-blur-sm ${closing ? "animate-fade-out" : "animate-fade-in"}`}
      {...backdropClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="generator-dialog-title"
        className={`theme-modal-scope theme-panel flex w-[900px] max-w-[calc(100vw-24px)] h-[640px] max-h-[var(--modal-max-h)] flex-col overflow-hidden ${
          closing ? "animate-scale-out" : "animate-scale-in"
        }`}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--hairline)] px-5 py-3">
          <h2 id="generator-dialog-title" className="flex items-center gap-2 text-[15px] font-semibold">
            {t("New Accounts")}
            {!paidAvailable && <ProBadge feature="account_creator" />}
          </h2>
          <div className="flex items-center gap-2">
            {badgeRunning ? (
              <span className="animate-pulse rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold tracking-wider text-emerald-400">
                {t("RUNNING")}
              </span>
            ) : (
              <span className="rounded-full bg-[var(--hairline)] px-2 py-0.5 text-[11px] font-bold tracking-wider text-[var(--ink-muted)]">
                {t("IDLE")}
              </span>
            )}
            <Button variant="ghost" size="sm" iconOnly aria-label={t("Close")} onClick={handleClose}>
              <X size={15} aria-hidden="true" />
            </Button>
          </div>
        </header>

        {paidAvailable && (
          <nav className="flex shrink-0 gap-2 border-b border-[var(--hairline)] px-5 py-2.5">
            {TABS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={shownTab === entry.id}
                onClick={() => setTab(entry.id)}
                className={`flex min-w-0 flex-1 flex-col items-start rounded-lg border px-3 py-2 text-start transition-colors ${
                  shownTab === entry.id
                    ? "border-[var(--accent)] bg-[var(--accent)]/10"
                    : "border-[var(--hairline)] hover:bg-[var(--hairline)]"
                }`}
              >
                <span className="flex items-center gap-2 text-[13px] font-semibold">
                  {t(entry.label)}
                  {entry.id === "signup" && <ProBadge feature="account_creator" />}
                </span>
                <span className="text-[11.5px] text-[var(--ink-muted)]">{t(entry.hint)}</span>
              </button>
            ))}
          </nav>
        )}

        {/* F-08: conta criada e não guardada. O diálogo cobre o aviso do alto do app. */}
        <div className="shrink-0">
          <UnsavedAccountsNotice />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {paidAvailable && (
            <div className={shownTab === "provider" ? "h-full" : "hidden"}>
              <ProviderPanel status={status} running={running} recent={recent} onClearRecent={() => setRecent([])} />
            </div>
          )}
          {shownTab === "signup" && <SignupArea onOpenLoginSettings={openLoginSettings} onRunningChange={setSignupActive} />}
        </div>
      </div>
    </div>
  );
}

/** The free tab: the PRO panel, or in the free build a locked button. */
function SignupArea({
  onOpenLoginSettings,
  onRunningChange,
}: {
  onOpenLoginSettings: () => void;
  onRunningChange: (running: boolean) => void;
}) {
  const t = useText();
  if (!SignupPanel) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <Button variant="tinted" onClick={() => openUpgradeDialog("account_creator")}>
          {t("Create Accounts")}
          <ProBadge feature="account_creator" />
        </Button>
      </div>
    );
  }
  return (
    <Suspense fallback={null}>
      <SignupPanel onOpenLoginSettings={onOpenLoginSettings} onRunningChange={onRunningChange} />
    </Suspense>
  );
}

function ProviderPanel({
  status,
  running,
  recent,
  onClearRecent,
}: {
  status: GeneratorStatus | null;
  running: boolean;
  recent: RecentAccount[];
  onClearRecent: () => void;
}) {
  const t = useText();
  const store = useAppStore();
  const groupListId = useId();
  const [form, setForm] = useState<ProviderForm>(DEFAULT_FORM);
  const [showKey, setShowKey] = useState(false);
  const [acting, setActing] = useState(false);
  const keyTest = useKeyTest();

  // Every opening reads the INI again (the panel mounts with the dialog).
  useEffect(() => {
    let cancelled = false;
    tauriInvoke<SettingsMap>("get_all_settings")
      .then((all) => {
        if (!cancelled && all) setForm(formFromSettings(all));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const patch = (change: Partial<ProviderForm>) => setForm((current) => ({ ...current, ...change }));
  const locked = running || acting;
  const hasKey = form.apiKey.trim() !== "";

  const toggleRandom = (on: boolean) => {
    patch({ randomDelay: on });
    saveSetting("Generator", "ExtraDelayRandom", on ? "true" : "false");
    if (on && form.extraDelayTop <= form.extraDelay) {
      const suggested = Math.min(GENERATOR_MAX_DELAY_SECONDS, Math.max(5, form.extraDelay * 2));
      patch({ extraDelayTop: suggested });
      saveSetting("Generator", "ExtraDelayMaxSeconds", String(suggested));
    }
  };

  const start = async () => {
    if (!form.apiKey.trim()) {
      keyTest.fail(t("Type an API key first"));
      return;
    }
    onClearRecent();
    setActing(true);
    try {
      await store.startGenerator({
        provider: form.provider,
        endpoint: form.endpoint,
        apiKey: form.apiKey,
        accountType: form.accountType,
        extraDelaySeconds: form.extraDelay,
        targetGroup: form.group,
        maxAccounts: form.maxAccounts,
      });
    } catch {
      // The store already shows the error.
    } finally {
      setActing(false);
    }
  };

  const stop = async () => {
    setActing(true);
    try {
      await store.stopGenerator();
    } catch {
      // The store already shows the error.
    } finally {
      setActing(false);
    }
  };

  const phase = PHASES[status?.phase ?? ""] ?? IDLE_PHASE;
  const counting =
    running && (status?.phase === "cooldown" || status?.phase === "waiting") && status?.nextAttemptAtMs != null;
  const now = useSecondTick(counting);

  return (
    <div className="grid h-full grid-cols-[minmax(0,1fr)_300px] gap-0">
      <div className="min-w-0 overflow-y-auto px-5 py-4">
        <div className="mb-3 flex gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-[12px]">
          <Info size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-amber-400" />
          <div className="space-y-1">
            <p className="font-semibold">{t("BloxGen is a third-party service, not part of this app")}</p>
            <p>
              {t(
                "Every account it hands over is charged to the balance on your API key, so generating costs money. The app only calls their API with the key you paste — the accounts, the prices and the balance are theirs."
              )}
            </p>
            <p>
              {t(
                "Free alternative: the Create Accounts tab signs up on Roblox's own form at no cost — the app fills the form and you solve the CAPTCHA."
              )}
            </p>
          </div>
        </div>

        <SectionLabel>Provider</SectionLabel>
        <div className="space-y-2">
          <Select
            value={form.provider}
            options={GENERATOR_PROVIDERS}
            disabled={locked}
            onChange={(value) => {
              patch({ provider: value });
              saveSetting("Generator", "Provider", value);
            }}
          />
          <input
            type="text"
            value={form.endpoint}
            placeholder={GENERATOR_DEFAULT_ENDPOINT}
            disabled={locked}
            onChange={(event) => patch({ endpoint: event.target.value })}
            onBlur={() => saveSetting("BloxGen", "Endpoint", form.endpoint.trim())}
            className="ui-field ui-field-sm w-full font-mono"
          />
          <div className="flex items-center gap-2">
            <input
              type={showKey ? "text" : "password"}
              value={form.apiKey}
              placeholder={GENERATOR_KEY_PLACEHOLDER}
              disabled={locked}
              spellCheck={false}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              onChange={(event) => patch({ apiKey: event.target.value.trim() })}
              onBlur={() => saveSetting("BloxGen", "ApiKey", form.apiKey.trim())}
              className="ui-field ui-field-sm min-w-0 flex-1 font-mono"
            />
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              aria-label={showKey ? t("Mask the API key") : t("Reveal the API key")}
              onClick={() => setShowKey((shown) => !shown)}
            >
              {showKey ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
            </Button>
          </div>
          <Select
            value={form.accountType}
            options={GENERATOR_ACCOUNT_TYPES}
            disabled={locked}
            onChange={(value) => {
              patch({ accountType: value });
              saveSetting("BloxGen", "AccountType", value);
            }}
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button
              size="sm"
              disabled={!hasKey || keyTest.testing}
              onClick={() => void keyTest.run(form.provider, form.endpoint, form.apiKey)}
            >
              <Wallet size={14} aria-hidden="true" />
              {keyTest.testing ? t("Checking...") : t("Check the API key")}
            </Button>
            {keyTest.outcome && (
              <span className={`text-[12px] ${keyTest.outcome.ok ? "text-emerald-400" : "text-red-400"}`}>
                {keyTest.outcome.ok
                  ? t("The key works — balance {{balance}}", { balance: formatBalance(keyTest.outcome.balance) })
                  : keyTest.outcome.message}
              </span>
            )}
          </div>
        </div>

        <SectionLabel>Generation</SectionLabel>
        <div className="space-y-2.5">
          <FormRow label={t("Wait after the cooldown")}>
            <NumericInput
              value={form.extraDelay}
              min={0}
              max={GENERATOR_MAX_DELAY_SECONDS}
              integer
              disabled={locked}
              onChange={(value) => patch({ extraDelay: value })}
              onCommit={(value) => saveSetting("Generator", "ExtraDelaySeconds", String(value))}
              className="ui-field ui-field-sm ui-field-number w-full"
              containerClassName="relative w-24"
            />
            <span className="text-[12px] text-[var(--ink-muted)]">{t("sec")}</span>
          </FormRow>
          <RandomRange
            enabled={form.randomDelay}
            onToggle={toggleRandom}
            disabled={locked}
            ariaLabel={t("Wait after the cooldown")}
          >
            <NumericInput
              value={form.extraDelayTop}
              min={0}
              max={GENERATOR_MAX_DELAY_SECONDS}
              integer
              disabled={locked}
              ariaLabel={t("Extra delay after cooldown, up to (seconds)")}
              onChange={(value) => patch({ extraDelayTop: value })}
              onCommit={(value) => saveSetting("Generator", "ExtraDelayMaxSeconds", String(value))}
              className="ui-field ui-field-sm ui-field-number w-full"
              containerClassName="relative w-24"
            />
            <span className="text-[12px] text-[var(--ink-muted)]">{t("sec")}</span>
          </RandomRange>
          <FormRow label={t("Put in group")}>
            <input
              type="text"
              list={groupListId}
              value={form.group}
              placeholder={GENERATOR_DEFAULT_GROUP}
              disabled={locked}
              onChange={(event) => patch({ group: event.target.value })}
              onBlur={() => saveSetting("Generator", "TargetGroup", form.group.trim())}
              className="ui-field ui-field-sm min-w-0 flex-1"
            />
            <datalist id={groupListId}>
              {collectGroupNames(store.accounts).map((group) => (
                <option key={group} value={group} />
              ))}
            </datalist>
          </FormRow>
          <FormRow label={t("Stop after")}>
            <NumericInput
              value={form.maxAccounts}
              min={0}
              max={GENERATOR_MAX_ACCOUNTS}
              integer
              disabled={locked}
              onChange={(value) => patch({ maxAccounts: value })}
              onCommit={(value) => saveSetting("Generator", "MaxAccounts", String(value))}
              className="ui-field ui-field-sm ui-field-number w-full"
              containerClassName="relative w-24"
            />
            <span className="text-[12px] text-[var(--ink-muted)]">{t("accts")}</span>
          </FormRow>
          <p className="text-[11.5px] text-[var(--ink-muted)]">{t("With Stop after at 0, it keeps going until you stop it")}</p>
        </div>

        <div className="mt-4 flex gap-2">
          <Button variant="success" disabled={locked || !hasKey} onClick={() => void start()}>
            {t("Start Generator")}
          </Button>
          <Button variant="danger" disabled={!running || acting} onClick={() => void stop()}>
            {t("Stop Generator")}
          </Button>
        </div>
      </div>

      <aside className="flex min-h-0 flex-col gap-3 border-s border-[var(--hairline)] px-4 py-4">
        <div className="grid grid-cols-3 gap-2">
          <StatCard label={t("Status")}>
            <span className={phase.tone}>{t(phase.label)}</span>
          </StatCard>
          <StatCard label={t("Generated")}>
            {String(status?.totalGenerated ?? 0)}
            {status && status.maxAccounts > 0 ? ` / ${status.maxAccounts}` : ""}
          </StatCard>
          <StatCard label={t("Next in")}>
            {counting && status?.nextAttemptAtMs != null ? (
              <span className="text-cyan-400">{countdown(status.nextAttemptAtMs, now)}</span>
            ) : (
              "--"
            )}
          </StatCard>
        </div>

        {status?.lastError && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-[12px] text-red-300">
            {status.lastError}
          </div>
        )}

        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
            {t("Recently added")}
          </span>
          {recent.length > 0 && (
            <Button variant="ghost" size="sm" onClick={onClearRecent}>
              {t("Clear")}
            </Button>
          )}
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
          {recent.length === 0 ? (
            <p className="py-6 text-center text-[12px] text-[var(--ink-muted)]">
              {running ? t("Waiting for the first account to arrive") : t("Accounts appear here once the generator runs")}
            </p>
          ) : (
            recent.map((entry) => <RecentRow key={entry.key} entry={entry} />)
          )}
        </div>
      </aside>
    </div>
  );
}

function FormRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-44 shrink-0 text-[12px]">{label}</span>
      {children}
    </div>
  );
}

function StatCard({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-[var(--hairline)] px-2.5 py-2">
      <div className="text-[11px] uppercase tracking-wider text-[var(--ink-muted)]">{label}</div>
      <div className="mt-0.5 text-[13px] font-semibold tabular-nums">{children}</div>
    </div>
  );
}

function RecentRow({ entry }: { entry: RecentAccount }) {
  const store = useAppStore();
  const named = { Username: entry.username, Alias: "" };
  const avatar = hideAccountAvatar(store) ? undefined : store.avatarUrls.get(entry.userId);
  return (
    <div className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-[var(--hairline)]">
      {avatar ? (
        <img src={avatar} alt="" className="h-7 w-7 shrink-0 rounded-full" />
      ) : (
        <span
          aria-hidden="true"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--hairline)] text-[12px] font-semibold"
        >
          {accountInitial(named, store)}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12.5px] font-medium">{accountLabel(named, store, entry.userId)}</div>
        <div className="text-[11px] text-[var(--ink-muted)] tabular-nums">{String(entry.userId)}</div>
      </div>
      <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">{entry.time}</span>
    </div>
  );
}
