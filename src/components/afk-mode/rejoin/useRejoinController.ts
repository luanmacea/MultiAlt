import { useState, useRef, useMemo, useEffect, useCallback } from "react";
import { useStore } from "../../../store";
import { invoke } from "@tauri-apps/api/core";
import type { Account } from "../../../types";
import { useTr } from "../../../i18n/text";
import { useConfirm } from "../../../hooks/usePrompt";
import { useAccountInitial, useAccountLabel, useHideAccountAvatar } from "../../../hooks/useAccountLabel";
import { useGameIdentity } from "../../../hooks/useGameIdentity";
import { applyToList } from "../../../utils/listSelection";
import { randomMaxFor } from "../../../utils/randomTiming";
import { isMultiRobloxCloseProcessError } from "../../../utils/robloxErrors";
import { loadFavorites, type FavoriteGame } from "../../server-list/types";
import { useGameListsChanged } from "../../server-list/gameListsSync";
import { canRunBottingActionOnRow, type BottingRowAction } from "./rejoinShared";

/**
 * Estado e ações da aba Auto Rejoin (o ciclo de `commands/botting.rs`). A tela
 * (`RejoinTab`, `RejoinConfig`, `RejoinLive`) só lê o que este hook devolve.
 *
 * Parado: quem vai (as contas com cliente aberto), para onde rejogam — onde já
 * estão (padrão, pela presença) ou um jogo escolhido — e de quanto em quanto
 * tempo. Rodando: a lista ao vivo, as ações por conta e em lote, e quem está
 * marcado fora do ciclo para acrescentar.
 */

export interface RejoinTabOptions {
  /** Contas marcadas ao abrir; sem isto, a seleção da lista principal. */
  targetUserIds?: number[];
  /** Aberto pelo "Em jogo": fica no jogo em que as contas estão. */
  adoptRunning?: boolean;
  /** Jogo escolhido na abertura (vence o rascunho do INI). */
  initialPlaceId?: string | null;
}

export type ServerMode = "current" | "game";

/** O que a presença disse sobre o jogo das contas marcadas. */
export type PlaceDetection = "idle" | "detecting" | "found" | "mixed" | "missing";

/** Padrões dos tempos que o Start manda (os mesmos do backend e do INI novo). */
const DEFAULT_INTERVAL_MINUTES = 19;
const DEFAULT_LAUNCH_DELAY_SECONDS = 20;
const DEFAULT_MAIN_GRACE_MINUTES = 15;

/** O que `saveDraft` grava por cima do estado da tela (o valor que acabou de mudar). */
interface DraftOverrides {
  interval?: number;
  delay?: number;
  intervalRandom?: boolean;
  intervalMax?: number;
  delayRandom?: boolean;
  delayMax?: number;
  /** Também o jogo escolhido (só no Start em "um jogo que eu escolho"). */
  withGame?: boolean;
}

const ROW_ACTIONS: BottingRowAction[] = ["disconnect", "close", "closeDisconnect", "restartClient", "restartLoop"];

/** Nome de cada ação no aviso do lote. */
const ACTION_NAMES: Record<BottingRowAction, string> = {
  disconnect: "Disconnect",
  close: "Close client",
  restartClient: "Restart client",
  closeDisconnect: "Close and disconnect",
  restartLoop: "Restart loop",
};

/** Um inteiro do INI, ou `fallback` quando a chave falta ou não é número. */
function iniNumber(section: Record<string, string>, key: string, fallback: number): number {
  const raw = (section[key] ?? "").trim();
  return /^-?\d+$/.test(raw) ? Number(raw) : fallback;
}

/** O Place ID digitado, se for um inteiro positivo. */
function placeIdFrom(text: string): number | null {
  const raw = text.trim();
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function useRejoinController({ targetUserIds, adoptRunning = false, initialPlaceId = null }: RejoinTabOptions) {
  const store = useStore();
  const accountLabel = useAccountLabel();
  const t = useTr();
  const confirm = useConfirm();
  const accountInitial = useAccountInitial();
  const hideAvatar = useHideAccountAvatar();

  const status = store.bottingStatus;
  const running = !!status?.active;
  const openingPlace = (initialPlaceId ?? "").trim();

  // ---- quem vai -----------------------------------------------------------------------
  const [marked, setMarked] = useState<number[]>(
    () => targetUserIds ?? store.selectedAccounts.map((account) => account.UserID)
  );
  const sessionIds = useMemo(() => (running ? (status?.userIds ?? []) : []), [running, status?.userIds]);
  const sessionSet = useMemo(() => new Set(sessionIds), [sessionIds]);
  const sessionKey = sessionIds.join(",");
  // Quem está no ciclo fica marcado: depois do Stop, religar leva as mesmas contas.
  useEffect(() => {
    if (sessionIds.length > 0) setMarked((current) => applyToList(current, sessionIds, true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey]);

  const accountById = useMemo(() => {
    const byId = new Map<number, Account>();
    for (const account of store.accounts) byId.set(account.UserID, account);
    return byId;
  }, [store.accounts]);
  // Contas com cliente aberto (inclui as do site já reconhecidas) e as do ciclo.
  const candidates = useMemo(
    () => store.accounts.filter((a) => store.launchedByProgram.has(a.UserID) || sessionSet.has(a.UserID)),
    [store.accounts, store.launchedByProgram, sessionSet]
  );
  const candidateSet = useMemo(() => new Set(candidates.map((a) => a.UserID)), [candidates]);
  const picked = useMemo(() => {
    const on = new Set(marked);
    return candidates.filter((a) => on.has(a.UserID)).map((a) => a.UserID);
  }, [candidates, marked]);
  const missingFromSession = useMemo(
    () => (running ? picked.filter((id) => !sessionSet.has(id)) : []),
    [running, picked, sessionSet]
  );

  const toggleAccount = useCallback((userId: number) => {
    setMarked((current) => applyToList(current, [userId], !current.includes(userId)));
  }, []);
  const setAccountsOn = useCallback((userIds: number[], on: boolean) => {
    setMarked((current) => applyToList(current, userIds, on));
  }, []);
  const selectAllAccounts = useCallback(() => {
    const outside = candidates.filter((a) => !sessionSet.has(a.UserID)).map((a) => a.UserID);
    setMarked((current) => applyToList(current, outside, true));
  }, [candidates, sessionSet]);
  const clearAccounts = useCallback(() => setMarked([]), []);

  // ---- para onde rejogam ------------------------------------------------------------------
  const [serverMode, setServerMode] = useState<ServerMode>(adoptRunning || !openingPlace ? "current" : "game");
  const [placeId, setPlaceId] = useState(openingPlace);
  const [jobId, setJobId] = useState("");
  const [favorites, setFavorites] = useState<FavoriteGame[]>(() => loadFavorites());
  useGameListsChanged(() => setFavorites(loadFavorites()));

  const chooseServerMode = useCallback((mode: ServerMode) => {
    setServerMode(mode);
    if (mode === "game") setFavorites(loadFavorites());
  }, []);
  const pickGame = useCallback((id: number, link = "") => {
    setServerMode("game");
    setPlaceId(String(id));
    setJobId(link);
  }, []);
  const updatePlaceId = useCallback((value: string) => {
    setServerMode("game");
    setPlaceId(value);
  }, []);
  const updateJobId = useCallback((value: string) => {
    setServerMode("game");
    setJobId(value);
  }, []);
  const chosenPlaceId = placeIdFrom(placeId);

  // A presença de cada conta marcada, perguntada uma vez por conta.
  const [presence, setPresence] = useState<ReadonlyMap<number, number | null>>(() => new Map());
  const asked = useRef(new Set<number>());
  const pickedKey = picked.join(",");
  useEffect(() => {
    if (running || serverMode !== "current") return;
    for (const userId of picked) {
      if (asked.current.has(userId)) continue;
      asked.current.add(userId);
      Promise.resolve()
        .then(() => store.detectRunningGamePlace([userId]))
        .catch(() => null)
        .then((place) => {
          setPresence((known) => new Map(known).set(userId, typeof place === "number" ? place : null));
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, serverMode, pickedKey]);

  const { detection, detectedPlaceId } = useMemo((): { detection: PlaceDetection; detectedPlaceId: number | null } => {
    if (picked.length === 0) return { detection: "idle", detectedPlaceId: null };
    if (picked.some((id) => !presence.has(id))) return { detection: "detecting", detectedPlaceId: null };
    const places = new Set<number>();
    for (const id of picked) {
      const place = presence.get(id);
      if (typeof place === "number") places.add(place);
    }
    if (places.size === 0) return { detection: "missing", detectedPlaceId: null };
    if (places.size > 1) return { detection: "mixed", detectedPlaceId: null };
    return { detection: "found", detectedPlaceId: [...places][0] };
  }, [picked, presence]);

  const effectivePlaceId = serverMode === "current" ? detectedPlaceId : chosenPlaceId;
  const game = useGameIdentity(effectivePlaceId);
  const runningGame = useGameIdentity(running && status ? status.placeId : null);

  // ---- tempos (rascunho no INI) ---------------------------------------------------------
  const [intervalMinutes, setIntervalMinutes] = useState(DEFAULT_INTERVAL_MINUTES);
  const [launchDelaySeconds, setLaunchDelaySeconds] = useState(DEFAULT_LAUNCH_DELAY_SECONDS);
  const [mainGraceMinutes, setMainGraceMinutes] = useState(DEFAULT_MAIN_GRACE_MINUTES);
  const [intervalRandom, setIntervalRandom] = useState(false);
  const [intervalMaxMinutes, setIntervalMaxMinutes] = useState(0);
  const [delayRandom, setDelayRandom] = useState(false);
  const [delayMaxSeconds, setDelayMaxSeconds] = useState(0);

  // Uma vez, ao montar: o INI do backend (ou o que o store já tem, se falhar).
  useEffect(() => {
    let alive = true;
    invoke<Record<string, Record<string, string>> | undefined>("get_all_settings")
      .catch(() => undefined)
      .then((all) => {
        if (!alive) return;
        // Sem a seção na resposta (ou sem resposta), vale o que o store já leu.
        const general = all?.General ?? store.settings?.General ?? {};
        setIntervalMinutes(iniNumber(general, "BottingDefaultIntervalMinutes", DEFAULT_INTERVAL_MINUTES));
        setLaunchDelaySeconds(iniNumber(general, "BottingLaunchDelaySeconds", DEFAULT_LAUNCH_DELAY_SECONDS));
        setMainGraceMinutes(iniNumber(general, "BottingPlayerGraceMinutes", DEFAULT_MAIN_GRACE_MINUTES));
        setIntervalRandom(general.BottingIntervalRandom === "true");
        setIntervalMaxMinutes(iniNumber(general, "BottingIntervalMaxMinutes", 0));
        setDelayRandom(general.BottingLaunchDelayRandom === "true");
        setDelayMaxSeconds(iniNumber(general, "BottingLaunchDelayMaxSeconds", 0));
        // O último jogo escolhido volta preenchido, mas não muda a opção padrão.
        if (!openingPlace) {
          setPlaceId((general.BottingDraftPlaceId ?? "").trim());
          setJobId((general.BottingDraftJobId ?? "").trim());
        }
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveDraft = useCallback(
    async (overrides: DraftOverrides = {}) => {
      const entries: [string, string][] = [
        ["BottingDefaultIntervalMinutes", String(overrides.interval ?? intervalMinutes)],
        ["BottingLaunchDelaySeconds", String(overrides.delay ?? launchDelaySeconds)],
        ["BottingIntervalRandom", String(overrides.intervalRandom ?? intervalRandom)],
        ["BottingIntervalMaxMinutes", String(overrides.intervalMax ?? intervalMaxMinutes)],
        ["BottingLaunchDelayRandom", String(overrides.delayRandom ?? delayRandom)],
        ["BottingLaunchDelayMaxSeconds", String(overrides.delayMax ?? delayMaxSeconds)],
      ];
      if (overrides.withGame) {
        entries.push(["BottingDraftPlaceId", placeId.trim()], ["BottingDraftJobId", jobId.trim()]);
      }
      for (const [key, value] of entries) {
        try {
          await invoke("update_setting", { section: "General", key, value });
        } catch {
          // Um rascunho que não gravou não impede nada.
        }
      }
    },
    [intervalMinutes, launchDelaySeconds, intervalRandom, intervalMaxMinutes, delayRandom, delayMaxSeconds, placeId, jobId]
  );

  // ---- relógio da tela ----------------------------------------------------------------------
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const tick = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);

  // ---- ações em andamento -----------------------------------------------------------------
  const [starting, setStarting] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState<number | null>(null);
  const [closingRoblox, setClosingRoblox] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const actionButtonsLocked = starting || bulkBusy || rowBusy !== null;

  const startBlocker = useMemo((): string | null => {
    if (candidates.length === 0) return t("No Roblox client is open yet. Open the accounts first.");
    if (picked.length === 0) return t("Select at least one account");
    if (serverMode === "game") return chosenPlaceId === null ? t("Pick a game") : null;
    if (detection === "detecting") return t("Finding the game these accounts are in...");
    if (detection === "mixed")
      return t("The selected accounts are in different games. Tick accounts from one game, or pick a game.");
    if (detection === "missing") return t("Could not tell which game these accounts are in. Pick a game.");
    return null;
  }, [t, candidates.length, picked.length, serverMode, chosenPlaceId, detection]);
  const canStart = !running && startBlocker === null && !actionButtonsLocked;

  const handleStart = useCallback(async () => {
    if (!canStart) return;
    setStarting(true);
    try {
      // Multi Roblox desligado não impede: o Start liga e segue (regra nº 1).
      if (store.settings?.General?.EnableMultiRbx !== "true") {
        await store.updateSetting("General", "EnableMultiRbx", "true");
      }
      const times = {
        intervalMinutes,
        launchDelaySeconds,
        intervalMaxMinutes: randomMaxFor(intervalRandom, intervalMaxMinutes, intervalMinutes),
        launchDelayMaxSeconds: randomMaxFor(delayRandom, delayMaxSeconds, launchDelaySeconds),
        playerGraceMinutes: mainGraceMinutes,
      };
      if (serverMode === "current") {
        // Nada fecha nem reabre agora: as contas entram no ciclo como estão.
        await saveDraft();
        await store.adoptRunningIntoBotting(picked, {
          placeId: detectedPlaceId ?? undefined,
          ...times,
          playerUserIds: [],
        });
      } else {
        await saveDraft({ withGame: true });
        await store.startBottingMode({
          userIds: picked,
          placeId: chosenPlaceId ?? 0,
          jobId: jobId.trim(),
          launchData: "",
          playerUserIds: [],
          ...times,
        });
      }
      setStartError(null);
    } catch (e) {
      const message = String(e);
      setStartError(message);
      store.addToast(t("Auto Rejoin failed to start: {{error}}", { error: message }));
    } finally {
      setStarting(false);
    }
  }, [
    canStart,
    store,
    t,
    intervalMinutes,
    launchDelaySeconds,
    intervalRandom,
    intervalMaxMinutes,
    delayRandom,
    delayMaxSeconds,
    mainGraceMinutes,
    serverMode,
    saveDraft,
    picked,
    detectedPlaceId,
    chosenPlaceId,
    jobId,
  ]);

  const handleAddToSession = useCallback(async () => {
    if (missingFromSession.length === 0) return;
    try {
      await store.adoptRunningIntoBotting(missingFromSession);
    } catch (e) {
      setStartError(String(e));
    }
  }, [missingFromSession, store]);

  // ---- a lista ao vivo ------------------------------------------------------------------------
  const liveRows = useMemo(() => {
    const rowById = new Map((status?.accounts ?? []).map((row) => [row.userId, row]));
    return sessionIds.map((userId) => ({
      userId,
      account: accountById.get(userId) ?? null,
      row: rowById.get(userId) ?? null,
    }));
  }, [status?.accounts, sessionIds, accountById]);
  const disconnectedCount = liveRows.filter((live) => live.row?.disconnected).length;
  const retryingCount = liveRows.filter((live) => (live.row?.retryCount ?? 0) >= 2).length;
  const nextRejoinAtMs = useMemo(() => {
    let soonest: number | null = null;
    for (const { row } of liveRows) {
      if (!row || row.isPlayer || row.disconnected || typeof row.nextRestartAtMs !== "number") continue;
      if (soonest === null || row.nextRestartAtMs < soonest) soonest = row.nextRestartAtMs;
    }
    return soonest;
  }, [liveRows]);

  // ---- a faixa "Close Roblox" do Multi Roblox -----------------------------------------------
  const screenError = startError ?? store.error;
  const closeRobloxAlertMessage = isMultiRobloxCloseProcessError(screenError)
    ? screenError
    : ((status?.accounts ?? []).find((row) => isMultiRobloxCloseProcessError(row.lastError))?.lastError ?? null);
  const showCloseRobloxAction = !!closeRobloxAlertMessage;
  const contentRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (showCloseRobloxAction && contentRef.current) contentRef.current.scrollTop = 0;
  }, [showCloseRobloxAction]);

  const dismissError = useCallback(() => {
    setStartError(null);
    store.setError(null);
  }, [store]);

  /** Ação explícita da pessoa na faixa: fecha os clientes do Roblox, uma vez por vez. */
  const handleCloseRobloxBannerAction = useCallback(async () => {
    if (closingRoblox) return;
    setClosingRoblox(true);
    try {
      await store.killAllRobloxProcesses();
    } finally {
      setClosingRoblox(false);
      dismissError();
    }
  }, [closingRoblox, store, dismissError]);

  // ---- perguntas antes de fechar --------------------------------------------------------------
  const closingQuestion = useCallback(
    (kind: "close" | "closeDisconnect" | "stop", count: number) => {
      if (kind === "close") {
        return count === 1
          ? t("Close the Roblox client of 1 account? It leaves the server now, and Auto Rejoin brings it back at its next rejoin.")
          : t(
              "Close the Roblox clients of {{count}} accounts? They leave the server now, and Auto Rejoin brings each one back at its next rejoin.",
              { count }
            );
      }
      if (kind === "closeDisconnect") {
        return count === 1
          ? t("Close the Roblox client of 1 account and take it out of the rejoin cycle? It stays out until you reconnect it.")
          : t(
              "Close the Roblox clients of {{count}} accounts and take them out of the rejoin cycle? They stay out until you reconnect them.",
              { count }
            );
      }
      return count === 1
        ? t(
            "Turn off Auto Rejoin and close the Roblox client of 1 account in this session? Clients of accounts outside this session are left alone."
          )
        : t(
            "Turn off Auto Rejoin and close the Roblox clients of {{count}} accounts in this session? Clients of accounts outside this session are left alone.",
            { count }
          );
    },
    [t]
  );

  const handleStop = useCallback(() => {
    void store.stopBottingMode(false);
  }, [store]);

  const handleStopAndClose = useCallback(async () => {
    // O backend fecha só as alts desta sessão: as mains ficam.
    const mains = new Set(status?.playerUserIds ?? []);
    const closing = liveRows.filter((live) => !live.row?.isPlayer && !mains.has(live.userId)).length;
    if (!(await confirm(closingQuestion("stop", closing), true))) return;
    await store.stopBottingMode(true);
  }, [status?.playerUserIds, liveRows, confirm, closingQuestion, store]);

  // ---- ações por linha --------------------------------------------------------------------------
  const runRowAction = useCallback(
    async (userId: number, action: BottingRowAction) => {
      if (actionButtonsLocked) return;
      // Só tirar do ciclo pergunta: um Close sozinho volta no próximo rejoin.
      if (action === "closeDisconnect" && !(await confirm(closingQuestion("closeDisconnect", 1), true))) return;
      setRowBusy(userId);
      try {
        await store.bottingAccountAction(userId, action);
      } catch (e) {
        store.addToast(t("The Auto Rejoin action on this account failed: {{error}}", { error: String(e) }));
      } finally {
        setRowBusy(null);
      }
    },
    [actionButtonsLocked, confirm, closingQuestion, store, t]
  );

  const runRowFocus = useCallback(
    async (userId: number) => {
      try {
        if (!(await store.focusRobloxClient(userId))) {
          store.addToast(t("This account has no open Roblox window"));
        }
      } catch (e) {
        store.addToast(t("Bringing the client to the front failed: {{error}}", { error: String(e) }));
      }
    },
    [store, t]
  );

  // ---- lote -------------------------------------------------------------------------------------
  const [bulkChosen, setBulkChosen] = useState<number[]>([]);
  // Só quem está na sessão conta: depois do Stop, a seleção do lote fica vazia.
  const bulkSelectedUserIds = useMemo(
    () => bulkChosen.filter((id) => sessionSet.has(id)),
    [bulkChosen, sessionSet]
  );
  const bulkSelectedSet = useMemo(() => new Set(bulkSelectedUserIds), [bulkSelectedUserIds]);
  const setBulkSelected = useCallback((userIds: number[]) => setBulkChosen([...new Set(userIds)]), []);
  const toggleBulkSelected = useCallback((userId: number) => {
    setBulkChosen((current) => applyToList(current, [userId], !current.includes(userId)));
  }, []);
  const setBulkOn = useCallback((userIds: number[], on: boolean) => {
    setBulkChosen((current) => applyToList(current, userIds, on));
  }, []);

  const rowOf = useCallback(
    (userId: number) => status?.accounts?.find((row) => row.userId === userId) ?? null,
    [status?.accounts]
  );
  const bulkEligibleCounts = useMemo(() => {
    const counts = {} as Record<BottingRowAction, number>;
    for (const action of ROW_ACTIONS) {
      counts[action] = running
        ? bulkSelectedUserIds.filter((id) => canRunBottingActionOnRow(rowOf(id), action)).length
        : 0;
    }
    return counts;
  }, [running, bulkSelectedUserIds, rowOf]);

  const runBulkAction = useCallback(
    async (action: BottingRowAction) => {
      if (actionButtonsLocked) return;
      const targets = bulkSelectedUserIds.filter((id) => canRunBottingActionOnRow(rowOf(id), action));
      if (targets.length === 0) {
        store.addToast(t("No selected accounts can run this action"));
        return;
      }
      if (
        (action === "close" || action === "closeDisconnect") &&
        !(await confirm(closingQuestion(action, targets.length), true))
      ) {
        return;
      }
      setBulkBusy(true);
      let succeeded = 0;
      let failed = 0;
      try {
        for (const userId of targets) {
          try {
            await store.bottingAccountAction(userId, action);
            succeeded += 1;
          } catch {
            failed += 1;
          }
        }
      } finally {
        setBulkBusy(false);
      }
      const name = t(ACTION_NAMES[action]);
      store.addToast(
        failed === 0
          ? t("Applied {{action}} to {{count}} accounts", { action: name, count: succeeded })
          : t("Applied {{action}}: {{success}} succeeded, {{failed}} failed", {
              action: name,
              success: succeeded,
              failed,
            })
      );
    },
    [actionButtonsLocked, bulkSelectedUserIds, rowOf, store, t, confirm, closingQuestion]
  );

  return {
    t,
    store,
    accountLabel,
    accountInitial,
    hideAvatar,
    status,
    running,
    candidates,
    candidateSet,
    picked,
    sessionSet,
    accountById,
    serverMode,
    favorites,
    placeId,
    jobId,
    chosenPlaceId,
    detection,
    detectedPlaceId,
    effectivePlaceId,
    game,
    runningGame,
    intervalMinutes,
    launchDelaySeconds,
    intervalRandom,
    intervalMaxMinutes,
    delayRandom,
    delayMaxSeconds,
    setIntervalRandom,
    setIntervalMaxMinutes,
    setDelayRandom,
    setDelayMaxSeconds,
    nowMs,
    contentRef,
    canStart,
    startBlocker,
    startError,
    closeRobloxAlertMessage,
    showCloseRobloxAction,
    closingRoblox,
    liveRows,
    disconnectedCount,
    retryingCount,
    nextRejoinAtMs,
    missingFromSession,
    actionButtonsLocked,
    rowBusy,
    bulkSelectedUserIds,
    bulkSelectedSet,
    bulkEligibleCounts,
    toggleAccount,
    setAccountsOn,
    selectAllAccounts,
    clearAccounts,
    chooseServerMode,
    pickGame,
    updatePlaceId,
    updateJobId,
    setIntervalMinutes,
    setLaunchDelaySeconds,
    saveDraft,
    handleStart,
    handleAddToSession,
    handleStop,
    handleStopAndClose,
    handleCloseRobloxBannerAction,
    dismissError,
    runRowAction,
    runRowFocus,
    runBulkAction,
    toggleBulkSelected,
    setBulkOn,
    setBulkSelected,
  };
}

export type RejoinController = ReturnType<typeof useRejoinController>;
