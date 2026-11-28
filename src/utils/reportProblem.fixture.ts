/**
 * Dados de exemplo do "Report a problem" no formato que `get_problem_report`
 * devolve: um 256 que reconectou, um 273 que parou de propósito e uma queda
 * com a reconexão desligada. Usado pelos testes e pelo harness
 * (`?scenario=report-problem`).
 */
import type { ProblemReportData } from "./reportProblem";

/** 15/11/2026 17:05:07 UTC. */
export const REPORT_FIXTURE_NOW = Date.UTC(2026, 10, 15, 17, 5, 7);

export function reportProblemFixture(now = REPORT_FIXTURE_NOW, free = false): ProblemReportData {
  const min = 60_000;
  return {
    version: "0.9.3",
    edition: "standard",
    proBuild: !free,
    proActive: !free,
    os: "Windows 11 Home 24H2 (build 26100)",
    settings: {
      autoReconnectDefault: true,
      reconnectSameServer: true,
      accountsReconnectOn: 0,
      accountsReconnectOff: 1,
      multiRoblox: true,
      autoCloseForMultiRoblox: false,
      autoRejoinRunning: false,
      autoRejoinAccounts: 0,
      autoRejoinIntervalMinutes: 0,
      keepPcAwake: true,
    },
    accountsSaved: 6,
    clientsOpen: 4,
    generatedAt: now,
    windowHours: 24,
    dropsTotal: 3,
    drops: [
      {
        at: now - 12 * min,
        account: "Account 1",
        placeId: 2753915549,
        code: 256,
        message: "Lost connection due to an unknown error",
        dropKind: "disconnected",
        reason: "other",
        category: "network",
        uncertain: true,
        detected: "log",
        inGameMs: 3 * 60 * min + 12 * min,
        othersNearby: 0,
        freeMemoryMb: 5_820,
        lowMemory: false,
        dialogText: null,
        lastLogError: null,
        decision: "reconnected",
        decisionText: "Reconnected automatically after 1 attempt; back in game 52 s after the drop.",
        reconnectSetting: "default",
        logExcerpt: [
          "2026-11-15T16:52:58.101Z,4123.1,2f1c,6 [FLog::Network] UDMUX Address = [ip], Port = 53640 | RCC Server Address = [ip], Port = 0",
          "2026-11-15T16:53:05.442Z,4130.4,2f1c,6 [FLog::Network] Sending disconnect with reason: 256",
          "2026-11-15T16:53:05.443Z,4130.4,2f1c,6 [FLog::Error] Lost connection due to an unknown error (Error Code: 256)",
          "2026-11-15T16:53:05.512Z,4130.5,2f1c,6 [FLog::Network] Client:Disconnect 256",
        ],
      },
      {
        at: now - 95 * min,
        account: "Account 2",
        placeId: 2753915549,
        code: 273,
        message: "Same account launched to experience from different device.",
        dropKind: "disconnected",
        reason: "joinedElsewhere",
        category: "elsewhere",
        uncertain: false,
        detected: "log",
        inGameMs: 41 * min,
        othersNearby: 0,
        freeMemoryMb: 6_100,
        lowMemory: false,
        dialogText: null,
        lastLogError: null,
        decision: "stoppedJoinedElsewhere",
        decisionText:
          "Not reconnected, on purpose: Roblox said the same account joined from another device or place (code 273). Relaunching would make the two sessions kick each other in a loop.",
        reconnectSetting: "default",
        logExcerpt: [
          "2026-11-15T15:30:01.007Z,812.2,9a0e,6 [FLog::Network] Disconnection Notification. Reason: 273",
          "2026-11-15T15:30:01.010Z,812.2,9a0e,6 [FLog::Output] Client has been disconnected with reason: Same account launched to experience from different device.",
        ],
      },
      {
        at: now - 4 * 60 * min,
        account: "Account 3",
        placeId: 606849621,
        code: 277,
        message: null,
        dropKind: "disconnected",
        reason: "connectionLost",
        category: "network",
        uncertain: false,
        detected: "log",
        inGameMs: 2 * 60 * min,
        othersNearby: 2,
        freeMemoryMb: null,
        lowMemory: false,
        dialogText: null,
        lastLogError: null,
        decision: free ? "notAttemptedFree" : "notAttemptedOff",
        decisionText: free
          ? "Not attempted: automatic reconnect is a MultiAlt PRO feature and this is the free version (only the timed Auto Rejoin exists here)."
          : "Not attempted: automatic reconnect was off for this account (Session > Keep accounts in game, or the account's reconnect chip).",
        reconnectSetting: "off",
        logExcerpt: null,
      },
    ],
    reconnectingNow: [],
  };
}
