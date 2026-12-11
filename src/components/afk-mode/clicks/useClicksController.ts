import { useState, useRef, useMemo, useEffect } from "react";
import { useStore } from "../../../store";
import {
  clampAfkPercent,
  isSilentMarkCode,
  readAfkSettingsPoint,
  writeAfkPoint,
  type AfkMode,
  type AfkPoint,
} from "../../../afkClickPoint";
import { useTr } from "../../../i18n/text";
import { checkAfkKey } from "./afkKeyCapture";
import { useAccountLabel } from "../../../hooks/useAccountLabel";
import { applyToList } from "../../../utils/listSelection";
type useRecordings = any; const useRecordings: any = undefined;
type recordingForAccount = any; const recordingForAccount: any = undefined;
import { recordingErrorText } from "../recordings/errorText";
type RecordingsPayload = any; declare const RecordingsPayload: any;
import { IS_PRO_BUILD } from "../../../pro/edition";
import { randomMaxFor } from "../../../utils/randomTiming";

/**
 * As gravações são PRO: na build grátis o hook nem lê o backend (o comando não
 * existe lá), e a tela fica com "nenhuma gravação". A escolha é uma constante de
 * build, então a ordem dos hooks nunca muda entre renders.
 */
function useNoRecordings(): { payload: RecordingsPayload | null } {
  return { payload: null };
}
const useRecordingsPayload = IS_PRO_BUILD ? useRecordings : useNoRecordings;

/** Quanto depois de ligar o toque inicial sai sem uso da janela (`AFK_INITIAL_PRESS_QUIET_MS`). */
export const AFK_INITIAL_PRESS_QUIET_MS = 30_000;
/** Folga do relógio entre ligar e o backend marcar o toque. */
const AFK_INITIAL_PRESS_SLACK_MS = 1_500;

/**
 * O toque inicial foi adiado porque a pessoa usou o MultiAlt (cada uso joga o
 * toque para "agora + 30 s"). Aí a contagem voltaria a 0:30 a cada clique — um
 * número falso — e o cartão diz só "when idle" (dono, 07/12/2026).
 */
export function afkFirstPressWaitsForIdle(
  status: { active: boolean; startedAtMs: number | null; initialPressAt?: number | null } | null | undefined
): boolean {
  if (!status?.active || status.startedAtMs === null) return false;
  const at = status.initialPressAt;
  if (typeof at !== "number") return false;
  return at - status.startedAtMs > AFK_INITIAL_PRESS_QUIET_MS + AFK_INITIAL_PRESS_SLACK_MS;
}

/**
 * Tempo até o próximo envio, no formato `m:ss` — nunca acima do intervalo.
 *
 * O prazo que chega do backend é "agora + intervalo" no relógio dele, e o
 * `nowMs` da tela só anda no tique de 1 s: comparado com um relógio de até 1 s
 * atrás, a contagem nascia em "10:01" (no start e depois de cada envio manual).
 * Faltar mais que um intervalo não existe, então o teto é o intervalo — na
 * hora do render, sem piscar um quadro com o valor errado.
 */
export function formatAfkCountdown(targetMs: number | null, nowMs: number, intervalMs: number): string {
  if (targetMs === null) return "--";
  if (nowMs >= targetMs) return "0:00";
  const remainingMs = intervalMs > 0 ? Math.min(targetMs - nowMs, intervalMs) : targetMs - nowMs;
  const secs = Math.ceil(remainingMs / 1000);
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * Tempo desde que a sessão ligou: `<1m`, `12m`, `1h 5m`. É o que responde "isso
 * está funcionando?" sem esperar o próximo ciclo.
 */
export function formatAfkElapsed(startedAtMs: number | null, nowMs: number): string {
  if (startedAtMs === null) return "--";
  const minutes = Math.floor(Math.max(0, nowMs - startedAtMs) / 60_000);
  if (minutes < 1) return "<1m";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/** O modo do INI ou da sessão; valor desconhecido é tecla, como no backend. */
export function parseAfkMode(raw: string | undefined | null): AfkMode {
  // Um "recording" guardado pela build PRO vale como tecla na grátis (o valor
  // continua no INI e volta a valer na PRO).
  return raw === "click" ? "click" : raw === "recording" && IS_PRO_BUILD ? "recording" : "key";
}

/** Piso do intervalo, o mesmo do `clamp_afk_interval_seconds` do backend. */
export const AFK_MIN_INTERVAL_SECONDS = 5;

/**
 * O intervalo gravado no INI: `Afk.IntervalMinutes` + `Afk.IntervalSeconds`.
 * Sem os segundos (quem configurou antes deles existirem) vale `0`, e o
 * intervalo continua o de antes. `"0"` minuto é zero, não "ausente": senão
 * 0 min 10 s virava 10 min 10 s.
 */
export function readAfkInterval(afk: Record<string, string> | undefined): {
  minutes: number;
  seconds: number;
} {
  const minutes = parseInt(afk?.IntervalMinutes ?? "", 10);
  const seconds = parseInt(afk?.IntervalSeconds ?? "", 10);
  return {
    minutes: Number.isFinite(minutes) ? Math.min(120, Math.max(0, minutes)) : 10,
    seconds: Number.isFinite(seconds) ? Math.min(59, Math.max(0, seconds)) : 0,
  };
}

/**
 * A opção Random do intervalo no INI: `Afk.IntervalRandom` liga, e
 * `Afk.IntervalMaxMinutes` + `Afk.IntervalMaxSeconds` são o teto da faixa (o
 * intervalo de cima é o mínimo). INI sem as chaves = tempo fixo, como antes.
 */
export function readAfkRandom(afk: Record<string, string> | undefined): {
  on: boolean;
  minutes: number;
  seconds: number;
} {
  const minutes = parseInt(afk?.IntervalMaxMinutes ?? "", 10);
  const seconds = parseInt(afk?.IntervalMaxSeconds ?? "", 10);
  return {
    on: afk?.IntervalRandom === "true",
    minutes: Number.isFinite(minutes) ? Math.min(120, Math.max(0, minutes)) : 0,
    seconds: Number.isFinite(seconds) ? Math.min(59, Math.max(0, seconds)) : 0,
  };
}

export interface ClicksTabOptions {
  /**
   * Contas que chegam já marcadas (aberto pelo "Em jogo" do Painel de Sessão).
   * Só valem com o modo parado: com sessão, quem manda é a sessão.
   */
  targetUserIds?: number[];
}

/**
 * Estado e ações dos cliques AFK (antes o `AfkDialog`): o app manda uma tecla,
 * ou um clique, de tempo em tempo, para a janela de cada conta que está no
 * modo — para o jogo não contar a conta como parada e não precisar de rejoin.
 */
export function useClicksController({ targetUserIds }: ClicksTabOptions = {}) {
  const t = useTr();
  const store = useStore();
  const accountLabel = useAccountLabel();
  const { payload: recordings } = useRecordingsPayload();

  const { afkStatus: status } = store;
  const running = status?.active === true;

  const [intervalMinutes, setIntervalMinutes] = useState(() => 10);
  const [intervalSecondsPart, setIntervalSecondsPart] = useState(0);
  // Opção Random: o teto da faixa (o intervalo acima é o mínimo).
  const [randomOn, setRandomOn] = useState(false);
  const [maxMinutes, setMaxMinutes] = useState(0);
  const [maxSecondsPart, setMaxSecondsPart] = useState(0);
  const [key, setKey] = useState("");
  // Quem abriu pelo "Em jogo" já traz as contas marcadas.
  const [draftUserIds, setDraftUserIds] = useState<number[]>(() => targetUserIds ?? []);
  const [beepOnCycle, setBeepOnCycle] = useState(false);
  const [beepBeforeCycle, setBeepBeforeCycle] = useState(false);
  // Ligado por padrão: só `"false"` no INI desliga (`afk_wait_for_fullscreen_enabled`).
  const [waitForFullscreen, setWaitForFullscreen] = useState(true);
  // Ligado por padrão: só `"false"` no INI desliga (`afk_hide_windows`).
  const [hideWindows, setHideWindows] = useState(true);
  const [busy, setBusy] = useState(false);
  const [sendingNow, setSendingNow] = useState(() => false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [mode, setMode] = useState<AfkMode>("key");
  const [defaultPoint, setDefaultPoint] = useState<AfkPoint>(() => readAfkSettingsPoint(undefined));
  /** Marcar em andamento: de quem é o ponto e quantos segundos faltam. */
  const [capture, setCapture] = useState<{ target: "default" | number } | null>(
    null
  );
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Intervalo e tecla vêm do INI ao abrir; com sessão em andamento, o que vale
  // é o que a sessão está usando.
  useEffect(() => {
    const afk = store.settings?.Afk ?? {};
    const interval = readAfkInterval(afk);
    setIntervalMinutes(interval.minutes);
    setIntervalSecondsPart(interval.seconds);
    const random = readAfkRandom(afk);
    setRandomOn(random.on);
    setMaxMinutes(random.minutes);
    setMaxSecondsPart(random.seconds);
    setKey(afk.Key || "");
    setBeepOnCycle(afk.BeepOnCycle === "true");
    setBeepBeforeCycle(afk.BeepBeforeCycle === "true");
    setMode(parseAfkMode(afk.Mode));
    setWaitForFullscreen(afk.WaitForFullscreen !== "false");
    setHideWindows(afk.HideWindows !== "false");
    setDefaultPoint(readAfkSettingsPoint(afk));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A aba Recordings também liga o modo gravação e muda o intervalo (pelo
  // `store.updateSetting`, como esta aba): as abas ficam montadas juntas,
  // então esta segue o INI quando ele muda por fora. Só o que mudou de fato.
  const iniAfk = store.settings?.Afk;
  const iniMode = iniAfk?.Mode;
  const iniMinutes = iniAfk?.IntervalMinutes;
  const iniSeconds = iniAfk?.IntervalSeconds;
  const seenIni = useRef({ mode: iniMode, minutes: iniMinutes, seconds: iniSeconds });
  useEffect(() => {
    const seen = seenIni.current;
    if (iniMode !== seen.mode && iniMode !== undefined) setMode(parseAfkMode(iniMode));
    if ((iniMinutes !== seen.minutes || iniSeconds !== seen.seconds) && (iniMinutes ?? iniSeconds) !== undefined) {
      const interval = readAfkInterval({ IntervalMinutes: iniMinutes ?? "", IntervalSeconds: iniSeconds ?? "" });
      setIntervalMinutes(interval.minutes);
      setIntervalSecondsPart(interval.seconds);
    }
    seenIni.current = { mode: iniMode, minutes: iniMinutes, seconds: iniSeconds };
  }, [iniMode, iniMinutes, iniSeconds]);

  // Com sessão em andamento, o que vale é o que a sessão está usando — não o
  // rascunho local, que o efeito de abertura relê do INI a qualquer momento.
  const effectiveKey = running ? status?.key ?? "" : key;
  /** Intervalo total em segundos: o da sessão, ou minutos + segundos da tela. */
  const effectiveInterval = running
    ? status?.intervalSeconds ?? 0
    : intervalMinutes * 60 + intervalSecondsPart;
  const intervalTooShort = !running && effectiveInterval < AFK_MIN_INTERVAL_SECONDS;
  // O teto da faixa: o da sessão, ou o da tela. Só vale acima do mínimo.
  const draftMaxSeconds = maxMinutes * 60 + maxSecondsPart;
  const effectiveMaxSeconds = running
    ? status?.intervalMaxSeconds ?? 0
    : randomMaxFor(randomOn, draftMaxSeconds, effectiveInterval);
  const effectiveRandomOn = running ? effectiveMaxSeconds > 0 : randomOn;
  const shownMaxSeconds = running ? effectiveMaxSeconds : draftMaxSeconds;
  const effectiveMode: AfkMode = running ? parseAfkMode(status?.mode) : mode;
  const effectivePoint: AfkPoint = running
    ? { x: clampAfkPercent(status?.clickX ?? 50), y: clampAfkPercent(status?.clickY ?? 50) }
    : defaultPoint;
  const clickMode = effectiveMode === "click";
  const recordingMode = effectiveMode === "recording";

  // O tique não depende de `running`: o tempo decorrido tem de andar sempre que
  // existe sessão, inclusive no intervalo em que a tela ainda não recebeu o
  // status novo — senão o contador congela e parece que o modo morreu.
  useEffect(() => {
    setNowMs(Date.now());
    const tick = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(tick);
  }, []);

  const sessionUserIds = useMemo(
    () => (running ? (status?.accounts ?? []).map((a) => a.userId) : []),
    [running, status]
  );
  /** Quem está no modo: a sessão manda quando há sessão; senão, o rascunho. */
  const inAfk = running ? sessionUserIds : draftUserIds;
  // Quem está no modo contando o que já foi pedido e o backend ainda não
  // devolveu (arrasto e Shift mandam várias trocas seguidas). Sem escrita em
  // andamento, é só `inAfk`.
  const latestIds = useRef<number[]>(inAfk);
  const pendingWrites = useRef(0);
  const writeChain = useRef<Promise<void>>(Promise.resolve());
  if (pendingWrites.current === 0) latestIds.current = inAfk;

  // Com sessão, o rascunho acompanha quem está nela. Quando a sessão acaba —
  // Parar, ou por qualquer outro caminho —, a tela continua marcando quem
  // estava no modo, inclusive a conta que entrou com a sessão ligada, e religar
  // leva as mesmas contas. Sem isto a seleção voltava à de antes do start, e a
  // conta acrescentada ficava de fora do próximo start sem aviso.
  useEffect(() => {
    if (running) setDraftUserIds(sessionUserIds);
  }, [running, sessionUserIds]);

  /**
   * Só conta com cliente aberto **por este app** pode receber tecla: é o tracker
   * que sabe qual PID é de qual conta. Quem está no modo continua na lista mesmo
   * se o cliente caiu, senão não daria para tirá-la de lá.
   */
  const candidates = useMemo(() => {
    const ids = new Set<number>([...store.launchedByProgram, ...inAfk]);
    return store.accounts.filter((a) => ids.has(a.UserID));
  }, [store.accounts, store.launchedByProgram, inAfk]);

  const focusDenied = (status?.accounts ?? []).some((a) => a.lastErrorCode === "focusDenied");
  // Vale o que o backend sabe mandar (`afkKeyCapture.ts`): inclusive o que a
  // lista antiga gravou ("Space", "Right+Left"...), sem migração.
  const keyAllowed = checkAfkKey(effectiveKey, store.afkKeys).ok;
  /** A gravação que cada conta toca no modo gravação (a própria ou a de todas). */
  function recordingNameFor(userId: number): string | null {
    // O Modo AFK toca a vaga "On anti-AFK" (a da reconexão é outra).
    const rec = IS_PRO_BUILD ? recordingForAccount(recordings, userId, "antiAfk") : null;
    return rec && rec.steps.length > 0 ? rec.name : null;
  }
  const anyRecording = inAfk.some((id) => recordingNameFor(id) !== null);
  /**
   * O modo clique não usa tecla; o modo tecla não liga sem uma da lista; o modo
   * gravação precisa de pelo menos uma conta marcada com gravação para tocar.
   */
  const sendReady = clickMode || (recordingMode ? running || anyRecording : keyAllowed);
  const canStart = sendReady && inAfk.length > 0 && !intervalTooShort && !busy;
  const statusByUserId = useMemo(
    () => new Map((status?.accounts ?? []).map((a) => [a.userId, a])),
    [status]
  );
  const totalSends = [...statusByUserId.values()].reduce((sum, a) => sum + a.sends, 0);

  /** A frase que explica por que uma conta não recebeu a tecla. */
  function sendErrorText(code: string | null, raw: string | null, name: string): string {
    switch (code) {
      case "noRecording":
      case "focusLost":
      case "stopped":
        return recordingErrorText(t, code, raw, name);
      case "focusDenied":
        return t(
          "{{name}}: Windows did not let this account's window come to the front, so nothing was sent.",
          { name }
        );
      case "noWindow":
        return t("{{name}}: has no Roblox client open right now.", { name });
      case "keyRefused":
        return t("{{name}}: Windows refused the key.", { name });
      case "clickRefused":
        return t("{{name}}: Windows refused the click.", { name });
      case "pointCovered":
        return t("{{name}}: another window covers the click point, so nothing was clicked.", { name });
      default:
        return `${name}: ${raw ?? ""}`.trim();
    }
  }

  /** A frase de um Marcar que não deu certo, pelo código que o backend devolve. */
  function captureErrorText(code: string): string {
    switch (code) {
      case "noCursor":
        return t("Could not read where the mouse is");
      case "noWindow":
        return t("There is no window under the mouse");
      case "notAnAccountWindow":
        return t("That window is not a Roblox client this app opened");
      case "outsideGameArea":
        return t("Put the mouse inside the game area, not on the border or the title bar");
      default:
        return code;
    }
  }

  /** Nome da conta na tela e nos avisos, com "Names hidden" aplicado. */
  function accountName(userId: number): string {
    const account = store.accounts.find((it) => it.UserID === userId);
    return accountLabel(account, `${t("User ID")}: ${userId}`);
  }

  function persist(settingKey: string, value: string) {
    // Pelo store: grava e já atualiza o `settings` dele, que a aba Recordings e
    // a página Session leem (o resumo dos gatilhos das gravações).
    void store.updateSetting("Afk", settingKey, value).catch(() => {});
  }

  /**
   * Marcar: abre o seletor de ponto (uma janela transparente do app sobre
   * todos os monitores) e o **próximo clique** numa janela de conta é o ponto.
   * O ponto vira o padrão ou o próprio da conta `target`. Qualquer janela de
   * conta serve: o ponto é relativo, então cai no mesmo lugar nas outras. Esc,
   * botão direito ou 30 s cancelam sem gravar nada (código `cancelled`).
   */
  async function startMark(target: "default" | number) {
    if (capture) return;
    setCapture({ target });
    try {
      const got = await store.captureAfkPoint();
      await setPointFor(target, { x: clampAfkPercent(got.xPct), y: clampAfkPercent(got.yPct) });
      store.addToast(t("Point marked on {{name}}'s window", { name: accountName(got.userId) }));
    } catch (e) {
      if (mountedRef.current && !isSilentMarkCode(String(e))) {
        store.addToast(captureErrorText(String(e)), "error");
      }
    } finally {
      if (mountedRef.current) setCapture(null);
    }
  }

  /**
   * Grava o ponto: o padrão (INI) ou o próprio da conta `target`. O Marcar e o
   * arrastar do marcador na pré-visualização passam por aqui — é o mesmo dado.
   */
  async function setPointFor(target: "default" | number, raw: AfkPoint) {
    const point = { x: clampAfkPercent(raw.x), y: clampAfkPercent(raw.y) };
    if (target === "default") {
      setDefaultPoint(point);
      persist("ClickX", String(point.x));
      persist("ClickY", String(point.y));
      return;
    }
    const account = store.accounts.find((it) => it.UserID === target);
    if (account) {
      await store.updateAccount({ ...account, Fields: writeAfkPoint(account.Fields, point) });
    }
  }

  /** Tira o ponto próprio da conta: ela volta a usar o padrão no ciclo seguinte. */
  async function clearOwnPoint(userId: number) {
    const account = store.accounts.find((it) => it.UserID === userId);
    if (!account) return;
    try {
      await store.updateAccount({ ...account, Fields: writeAfkPoint(account.Fields, null) });
    } catch {
      // O erro já virou toast no store.
    }
  }

  /**
   * Passa `userIds` para dentro (`on`) ou para fora do modo. Vale para um clique,
   * para o intervalo do Shift, para o arrasto por cima das linhas e para
   * "Add all"/"Clear". Chamadas em sequência (o arrasto manda várias) partem da
   * lista que a anterior pediu, não da que a tela ainda mostra, e vão ao backend
   * uma de cada vez e em ordem.
   */
  function setAccountsOn(userIds: number[], on: boolean) {
    const base = latestIds.current;
    const next = applyToList(base, userIds, on);
    if (next.length === base.length && next.every((id, i) => id === base[i])) return;
    latestIds.current = next;
    if (!running) {
      setDraftUserIds(next);
      return;
    }
    pendingWrites.current += 1;
    setBusy(true);
    writeChain.current = writeChain.current.then(async () => {
      try {
        await store.setAfkAccounts(next);
        // Desmarcar a última conta encerra a sessão, e aí o espelho acima não
        // roda mais: o rascunho fica com o que o usuário pediu, e não com a
        // conta que ele acabou de tirar.
        setDraftUserIds(next);
        // E diz que desligou: sem isto a pílula virava "Off" calada, enquanto o
        // Parar avisa.
        if (next.length === 0) store.addToast(t("AFK mode off: no account is left in it"));
      } catch {
        // O erro já virou toast no store; ao fim das escritas a lista volta a
        // seguir a sessão (o `setBusy(false)` abaixo refaz a tela).
      } finally {
        pendingWrites.current -= 1;
        if (pendingWrites.current === 0) setBusy(false);
      }
    });
  }

  function toggleAccount(userId: number) {
    setAccountsOn([userId], !latestIds.current.includes(userId));
  }

  /** "Add all": todas as contas da lista entram no modo. */
  function addAllAccounts() {
    setAccountsOn(
      candidates.map((a) => a.UserID),
      true
    );
  }

  /** "Clear": ninguém fica no modo (com a sessão ligada, isso a encerra). */
  function clearAccounts() {
    setAccountsOn([...latestIds.current], false);
  }

  async function handleStart() {
    if (!canStart) return;
    setBusy(true);
    try {
      const request = {
        userIds: inAfk,
        intervalSeconds: effectiveInterval,
        key: effectiveKey,
        mode: effectiveMode,
        clickX: effectivePoint.x,
        clickY: effectivePoint.y,
      };
      await store.startAfkMode(request);
    } catch {
      // O erro já virou toast no store.
    } finally {
      setBusy(false);
    }
  }

  async function handleSendNow(): Promise<void> {
    // Sem sessão não há conta no modo, e envio manual não pode alcançar cliente
    // de conta fora dele.
    if (!running || !sendReady || inAfk.length === 0) return;
    setSendingNow(true);
    try {
      const sent = await store.afkTriggerNow(inAfk);
      if (recordingMode) {
        store.addToast(
          sent === 1
            ? t("Played on 1 account")
            : sent > 1
              ? t("Played on {{count}} accounts", { count: sent })
              : t("The recording did not play on any window")
        );
        return;
      }
      if (clickMode) {
        store.addToast(
          sent === 1
            ? t("Clicked on 1 account")
            : sent > 1
              ? t("Clicked on {{count}} accounts", { count: sent })
              : t("No Roblox window received the click")
        );
        return;
      }
      store.addToast(
        sent === 1
          ? t("Sent {{key}} to 1 account", { key: effectiveKey })
          : sent > 1
            ? t("Sent {{key}} to {{count}} accounts", { key: effectiveKey, count: sent })
            : t("No Roblox window received the key")
      );
    } catch {
      // O erro já virou toast no store.
    } finally {
      setSendingNow(false);
    }
  }

  async function handleStop() {
    setBusy(true);
    try {
      const { stopAfkMode } = store;
      await stopAfkMode();
    } catch {
      // O erro já virou toast no store.
    } finally {
      setBusy(false);
    }
  }

  /** Por que o Start não liga — a primeira coisa que falta. */
  const startBlocker: string | null = running
    ? null
    : candidates.length === 0
      ? t("No Roblox client opened by this app yet")
      : intervalTooShort
        ? t("At least 5 seconds.")
        : !sendReady
          ? recordingMode
            ? t("None of the ticked accounts has an anti-AFK recording to play")
            : t("Pick a key to send")
          : inAfk.length === 0
            ? t("Tick at least one account")
            : null;

  /**
   * Parada de emergência por chacoalhar o mouse (`Afk.ShakeToStop`, desligada
   * por padrão — commands/shake_stop.rs). Lida do store, que relê as settings
   * ao sair da página Settings.
   */
  const shakeToStop = store.settings?.Afk?.ShakeToStop === "true";
  const emergencyStop = store.afkEmergencyStop;

  /**
   * A linha de baixo da barra: a parada de emergência (com o modo parado), o
   * que impede o Start, ou — ligado e com a opção — o lembrete de que
   * chacoalhar o mouse para, já que o ciclo leva o cursor para longe do Parar.
   */
  const statusMessage: { text: string; tone: "muted" | "warn" | "error" } | null =
    !running && emergencyStop?.afk
      ? { text: t("Emergency stop: you shook the mouse."), tone: "warn" }
      : startBlocker
        ? { text: startBlocker, tone: "muted" }
        : running && shakeToStop
          ? { text: t("Shake the mouse to stop."), tone: "muted" }
          : null;

  return {
    t,
    store,
    status,
    statusMessage,
    shakeToStop,
    running,
    nowMs,
    busy,
    sendingNow,
    capture,
    /** Intervalo total em segundos (o da sessão, com o modo ligado). */
    intervalSeconds: effectiveInterval,
    /** Os dois campos da tela: com sessão, o intervalo dela quebrado. */
    intervalMinutesPart: Math.floor(effectiveInterval / 60),
    intervalSecondsPart: effectiveInterval % 60,
    intervalTooShort,
    randomOn: effectiveRandomOn,
    maxMinutesPart: Math.floor(shownMaxSeconds / 60),
    maxSecondsPart: shownMaxSeconds % 60,
    /** O teto só vale acima do mínimo: o aviso da tela usa isto. */
    maxBelowMinimum: !running && randomOn && draftMaxSeconds <= effectiveInterval,
    setMaxMinutes,
    setMaxSecondsPart,
    // Ligar já grava um teto razoável (o dobro do mínimo) para a faixa existir.
    setRandomOn: (on: boolean) => {
      setRandomOn(on);
      persist("IntervalRandom", on ? "true" : "false");
      if (on && draftMaxSeconds <= effectiveInterval) {
        const doubled = Math.min(7_200, Math.max(AFK_MIN_INTERVAL_SECONDS * 2, effectiveInterval * 2));
        setMaxMinutes(Math.floor(doubled / 60));
        setMaxSecondsPart(doubled % 60);
        persist("IntervalMaxMinutes", String(Math.floor(doubled / 60)));
        persist("IntervalMaxSeconds", String(doubled % 60));
      }
    },
    effectiveKey,
    effectiveMode,
    effectivePoint,
    clickMode,
    recordingMode,
    recordingNameFor,
    beepOnCycle,
    beepBeforeCycle,
    waitForFullscreen,
    /** O ciclo está segurado por uma janela em tela cheia na frente. */
    waitingFullscreen: running && status?.waitingFullscreen === true,
    inAfk,
    candidates,
    focusDenied,
    keyAllowed,
    sendReady,
    canStart,
    startBlocker,
    statusByUserId,
    totalSends,
    configDisabled: running || busy,
    setIntervalMinutes,
    setIntervalSecondsPart,
    setKey: (v: string) => {
      setKey(v);
      persist("Key", v);
    },
    setMode: (v: AfkMode) => {
      setMode(v);
      persist("Mode", v);
    },
    setBeepOnCycle: (v: boolean) => {
      setBeepOnCycle(v);
      persist("BeepOnCycle", v ? "true" : "false");
    },
    // O backend relê a cada tique: vale com o modo ligado, sem religar.
    setBeepBeforeCycle: (v: boolean) => {
      setBeepBeforeCycle(v);
      persist("BeepBeforeCycle", v ? "true" : "false");
    },
    // O backend relê a cada tique: vale com o modo ligado, sem religar.
    setWaitForFullscreen: (v: boolean) => {
      setWaitForFullscreen(v);
      persist("WaitForFullscreen", v ? "true" : "false");
    },
    hideWindows,
    setHideWindows: (v: boolean) => {
      setHideWindows(v);
      persist("HideWindows", v ? "true" : "false");
    },
    persist,
    sendErrorText,
    accountName,
    startMark,
    setPointFor,
    clearOwnPoint,
    toggleAccount,
    setAccountsOn,
    addAllAccounts,
    clearAccounts,
    handleStart,
    handleSendNow,
    handleStop,
  };
}

export type ClicksController = ReturnType<typeof useClicksController>;
