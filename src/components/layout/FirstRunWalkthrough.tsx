import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, ArrowRight, Loader2, X } from "lucide-react";
import { useStore, type StoreValue } from "../../store";
import { useTr } from "../../i18n/text";
import { LANGUAGE_OPTIONS, normalizeLanguage } from "../../i18n";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { Spotlight, useSpotlight } from "../tour/useSpotlight";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";

type Corner = "bottom-right" | "bottom-left" | "top-left";

interface TourStep {
  id: "language" | "add-account" | "list-signals" | "launch-sidebar" | "session-panel" | "safety" | "ready";
  title: string;
  summary: string;
  points: string[];
  /** `data-tour` dos alvos, em ordem de preferência. */
  targets: string[];
  missingTargetHint?: string;
  action?: { label: string; run: (store: StoreValue) => void };
  corner: Corner;
  /** Passos que só fazem sentido na página de contas. */
  onAccountsPage?: boolean;
}

const ALL_STEPS: TourStep[] = [
  {
    id: "language",
    title: "Select language",
    summary: "Pick your language, then the setup goes on from there.",
    points: ["The tour switches to the language you pick", "Settings can change it again whenever you want"],
    targets: [],
    corner: "bottom-right",
  },
  {
    id: "add-account",
    title: "Start with one account",
    summary: "Signing in through the browser is the simplest and safest start.",
    points: [
      "Use Add above the account list for Quick Add, Browser Login, and imports",
      "With an empty list, the Add button in the middle does the same",
    ],
    targets: ["add-browser-login", "toolbar-add", "empty-add"],
    action: { label: "Open the sign-in browser", run: (store) => void store.openLoginBrowser() },
    corner: "bottom-right",
    onAccountsPage: true,
  },
  {
    id: "list-signals",
    title: "What the account list tells you",
    summary: "Colored dots and selection shortcuts make long account lists easy to handle.",
    points: [
      "Red means invalid session, orange means idle 20d+, amber means launched by this app, sky/green/violet means online, in game, in Studio",
      "Ctrl/Cmd+click picks one account at a time; Shift+click picks a range",
    ],
    targets: ["accounts-list"],
    corner: "bottom-right",
    onAccountsPage: true,
  },
  {
    id: "launch-sidebar",
    title: "Launching from the panel",
    summary: "Pick one account and the launch controls show up on the right.",
    points: [
      "Place ID is a must; Job ID and launch data can stay empty",
      "When the target is right, save the launch fields to the account",
    ],
    targets: ["launch-sidebar"],
    missingTargetHint: "Pick one account to open the launch panel, then go on",
    action: { label: "Show the launch panel", run: (store) => store.setSidebarOpen(true) },
    corner: "bottom-left",
    onAccountsPage: true,
  },
  {
    id: "session-panel",
    title: "Watch running clients in the Session panel",
    summary: "Session, in the sidebar, opens the Session panel.",
    points: [
      "Cancel an account that is still joining, before it ever opens a client",
      "Find or close a client that is already running, one by one",
    ],
    targets: ["session-page", "nav-session"],
    missingTargetHint: "The Session panel opens from Session, in the sidebar",
    action: { label: "Open Session Panel", run: (store) => store.setActivePage("session") },
    corner: "bottom-right",
  },
  {
    id: "safety",
    title: "Advanced settings, with care",
    summary: "Turn on the advanced features only when plain launching works well.",
    points: [
      "Multi Roblox and Auto Rejoin do a lot, and carry more risk",
      "Leave the warning about joining online accounts on until your routine is proven",
    ],
    targets: ["settings-page", "nav-settings"],
    action: { label: "Open Settings", run: (store) => store.openSettingsSection("launch") },
    corner: "bottom-right",
  },
  {
    id: "ready",
    title: "All set",
    summary: "The status bar at the bottom is your dashboard from here on.",
    points: [
      "It counts your accounts, how many are online, in game or launched by this app",
      "Its color legend matches the dots on every row in the list",
      "Add one valid account, confirm a single launch, then scale up",
    ],
    targets: ["status-bar"],
    corner: "top-left",
    onAccountsPage: true,
  },
];

const EDGE = 16;
const CLAMP = 8;

function findTarget(ids: string[]): HTMLElement | null {
  for (const id of ids) {
    const found = document.querySelector<HTMLElement>(`[data-tour='${id}']`);
    if (found) return found;
  }
  return null;
}

function cornerPosition(corner: Corner, width: number, height: number) {
  const maxLeft = Math.max(CLAMP, window.innerWidth - width - CLAMP);
  const maxTop = Math.max(CLAMP, window.innerHeight - height - CLAMP);
  const left = corner === "bottom-right" ? window.innerWidth - width - EDGE : EDGE;
  const top = corner === "top-left" ? EDGE : window.innerHeight - height - EDGE;
  return {
    left: Math.min(Math.max(CLAMP, left), maxLeft),
    top: Math.min(Math.max(CLAMP, top), maxTop),
  };
}

/** O tour guiado de boas-vindas (e o replay pela Ajuda). */
export function FirstRunWalkthrough() {
  const store = useStore();
  const t = useTr();
  const open = store.firstRunWalkthroughOpen;
  const mode = store.firstRunWalkthroughMode;
  const hasAccounts = store.accounts.length > 0;

  const steps = useMemo(
    () => ALL_STEPS.filter((step) => step.id !== "launch-sidebar" || hasAccounts),
    [hasAccounts]
  );

  const [index, setIndex] = useState(0);
  const [languageReady, setLanguageReady] = useState(mode !== "firstRun");
  const [applyingLanguage, setApplyingLanguage] = useState(false);

  // Cada abertura começa do primeiro passo; na primeira execução o idioma trava.
  useEffect(() => {
    if (!open) return;
    setIndex(0);
    setLanguageReady(mode !== "firstRun");
    setApplyingLanguage(false);
  }, [open, mode]);

  const lastIndex = steps.length - 1;
  const safeIndex = Math.min(index, lastIndex);
  useEffect(() => {
    if (index > lastIndex) setIndex(lastIndex);
  }, [index, lastIndex]);

  const step = steps[safeIndex];
  const blockedByLanguage = step.id === "language" && !languageReady;

  // Efeitos de cada passo, uma vez ao entrar nele.
  const storeRef = useRef(store);
  storeRef.current = store;
  useEffect(() => {
    if (!open) return;
    const s = storeRef.current;
    if (step.onAccountsPage && s.activePage !== "accounts") s.setActivePage("accounts");
    if (step.id === "launch-sidebar") {
      s.setSidebarOpen(true);
      if (s.selectedIds.size === 0) {
        const first = s.orderedUserIds[0] ?? s.accounts[0]?.UserID;
        if (first !== undefined) s.selectSingle(first);
      }
    }
    if (step.id === "ready") {
      s.setServerListOpen(false);
      s.setImportDialogOpen(false);
      s.setAccountFieldsOpen(false);
      s.setAccountUtilsOpen(false);
      s.closeAfkMode();
      s.setUpdateDialogOpen(false);
      s.setMissingAssets(null);
      s.closeModal();
    }
  }, [open, step]);

  const resolveTarget = useCallback(() => findTarget(step.targets), [step]);
  const { target, rect } = useSpotlight(resolveTarget, step.id);

  const goNext = useCallback(() => {
    if (blockedByLanguage) return;
    setIndex((current) => Math.min(current + 1, lastIndex));
  }, [blockedByLanguage, lastIndex]);
  const goBack = useCallback(() => setIndex((current) => Math.max(current - 1, 0)), []);

  const dismiss = useCallback(() => {
    if (mode === "firstRun") void storeRef.current.skipFirstRunWalkthrough();
    else storeRef.current.closeFirstRunWalkthrough();
  }, [mode]);

  useEscapeStack(open, dismiss, { ignoreFromFields: true });

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return;
      if (event.key === "ArrowRight") goNext();
      else if (event.key === "ArrowLeft") goBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, goNext, goBack]);

  // Posição do painel: canto do passo, presa à janela.
  const panelRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const panel = panelRef.current;
      if (!panel) return;
      const next = cornerPosition(step.corner, panel.offsetWidth, panel.offsetHeight);
      setPosition((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next));
    };
    place();
    window.addEventListener("resize", place);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    if (observer && panelRef.current) observer.observe(panelRef.current);
    return () => {
      window.removeEventListener("resize", place);
      observer?.disconnect();
    };
  }, [open, step.corner]);

  if (!open) return null;

  const chooseLanguage = async (value: string) => {
    setLanguageReady(false);
    setApplyingLanguage(true);
    try {
      await invoke("update_setting", { section: "General", key: "Language", value });
      await store.reloadSettings();
      setLanguageReady(true);
    } catch {
      store.addToast(t("Changing the language failed"));
    } finally {
      setApplyingLanguage(false);
    }
  };

  const isLast = safeIndex === lastIndex;
  const dialogName = mode === "firstRun" ? t("First-Time Walkthrough") : t("Walkthrough Replay");
  const titleId = "first-run-walkthrough-title";
  const showMissingHint = step.targets.length > 0 && !target && step.missingTargetHint;

  return (
    <>
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[125]">
        <Spotlight rect={rect} />
      </div>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="false"
        aria-label={dialogName}
        aria-describedby={titleId}
        className="walkthrough-panel z-[130]"
        style={position ?? undefined}
      >
        <div className="tour-head">
          <span className="tour-step">
            {t("Walkthrough step {{current}} of {{total}}", { current: safeIndex + 1, total: steps.length })}
          </span>
          <div className="tour-dots" aria-hidden="true">
            {steps.map((s, i) => (
              <span key={s.id} className="tour-dot" data-done={i <= safeIndex ? "true" : "false"} />
            ))}
          </div>
          <button type="button" className="walkthrough-close-btn" aria-label={t("Close walkthrough")} onClick={dismiss}>
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <h2 id={titleId} className="tour-title">
          {t(step.title)}
        </h2>
        <p className="tour-summary">{t(step.summary)}</p>

        {step.id === "language" ? (
          <div className="flex flex-col">
            <span className="tour-field-label" aria-hidden="true">
              {t("Language")}
            </span>
            <div className="w-56 max-w-full">
            <Select
              ariaLabel={t("Language")}
              value={normalizeLanguage(store.settings?.General?.Language)}
              {...{ options: LANGUAGE_OPTIONS }}
              disabled={applyingLanguage}
              onChange={(value) => void chooseLanguage(value)}
            />
            </div>
            {applyingLanguage ? (
              <span className="mt-2 inline-flex items-center gap-1.5 text-[12px] theme-muted">
                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                {t("Applying language...")}
              </span>
            ) : !languageReady ? (
              <p className="walkthrough-inline-tip mt-2">{t("Pick a language to go on")}</p>
            ) : null}
          </div>
        ) : null}

        <ul className="tour-points">
          {step.points.map((point) => (
            <li key={point} className="walkthrough-highlight-row">
              <span className="walkthrough-highlight-dot" aria-hidden="true" />
              <span>{t(point)}</span>
            </li>
          ))}
        </ul>

        {showMissingHint ? <p className="walkthrough-inline-tip mt-3">{t(step.missingTargetHint!)}</p> : null}

        {step.action ? (
          <div className="mt-3">
            <Button size="sm" variant="tinted" onClick={() => step.action!.run(store)}>
              {t(step.action.label)}
            </Button>
          </div>
        ) : null}

        <div className="tour-foot">
          <button type="button" className="walkthrough-tertiary-btn" disabled={safeIndex === 0} onClick={goBack}>
            <ArrowLeft size={13} aria-hidden="true" />
            {t("Back")}
          </button>
          <div className="flex items-center gap-2">
            <button type="button" className="walkthrough-tertiary-btn" onClick={dismiss}>
              {mode === "firstRun" ? t("Skip Walkthrough") : t("Close")}
            </button>
            <button
              type="button"
              className="walkthrough-action-btn"
              disabled={blockedByLanguage}
              onClick={() => (isLast ? void store.completeFirstRunWalkthrough() : goNext())}
            >
              {isLast ? t("Finish") : t("Next")}
              {isLast ? null : <ArrowRight size={13} aria-hidden="true" />}
            </button>
          </div>
        </div>
        <p className="tour-note">{t("Skip it now if you like: Settings can play it again whenever you want.")}</p>
      </div>
    </>
  );
}
