import { describe, expect, it, vi } from "vitest";
import type { Account } from "../types";
import type { LaunchLogEntry } from "../store";
import {
  anonymizeContextFor,
  buildProblemReport,
  LOGS_WITHHELD,
  problemReportDraft,
  REPORT_LOG_LINES,
  type SecretScrubber,
} from "./problemReport";

// A tela não tem cookie nem senha das contas (auditoria de 19/11/2026, A-03):
// só os indicadores. Quem conhece os valores é o backend.
function account(id: number, name: string, extra: Partial<Account> = {}): Account {
  return {
    Valid: true,
    HasCookie: true,
    HasPassword: false,
    PasswordHistoryCount: 0,
    Username: name,
    LastUse: "",
    Alias: "",
    Description: "",
    Group: "",
    UserID: id,
    Fields: {},
    LastAttemptedRefresh: "",
    BrowserTrackerID: "",
    ...extra,
  };
}

function log(id: number, userId: number | null, message: string, level: LaunchLogEntry["level"] = "info"): LaunchLogEntry {
  return { id, userId, level, step: "launch", message, ts: new Date(2026, 9, 11, 10, 0, id).getTime() };
}

const ENV = { version: "1.7.0", edition: "standard", os: "Windows 11 Home (24H2, build 26200)" };

/** Um backend sem credencial nenhuma guardada: o texto volta como veio. */
const noSecrets: SecretScrubber = async (text) => text;

/** O que o `redact_saved_secrets` do backend faz, para as credenciais dadas. */
function backendWith(secrets: string[]): SecretScrubber {
  return async (text) => secrets.reduce((out, secret) => out.split(secret).join("[secret]"), text);
}

describe("problem report", () => {
  it("lists app version, edition, OS, account count, the check and the console", async () => {
    const report = await buildProblemReport(
      {
        env: ENV,
        accounts: [account(111111, "MainGuy"), account(222222, "AltGirl")],
        diagnostics: [{ id: "internet", status: "problem", reason: "unreachable" }],
        logs: [log(1, 222222, "Opening the game", "info"), log(2, null, "Queue finished", "success")],
      },
      noSecrets
    );
    expect(report).toContain("MultiAlt 1.7.0 (standard edition)");
    expect(report).toContain("Windows 11 Home (24H2, build 26200)");
    expect(report).toContain("Accounts saved: 2");
    expect(report).toContain("- internet: problem (unreachable)");
    // A conta vira um número estável, pela ordem da lista.
    expect(report).toContain("10:00:01 [info] [launch] account 2: Opening the game");
    expect(report).toContain("10:00:02 [success] [launch] Queue finished");
  });

  it("never carries a name, ID, cookie or password of a saved account", async () => {
    const cookie = "_|WARNING:-DO-NOT-SHARE-THIS.|_COOKIE9xxxxxxxxxxxxxxxx";
    const accounts = [account(123456789, "SecretMain", { Alias: "My Main", HasPassword: true }), account(987654321, "SecretAlt")];
    const report = await buildProblemReport(
      {
        env: ENV,
        accounts,
        diagnostics: null,
        logs: [
          log(1, 123456789, "SecretMain (123456789) failed: Invalid cookie for My Main"),
          log(2, 987654321, `Cookie was ${cookie}`),
          log(3, null, "password Pa55word! rejected"),
          log(4, null, "tried Pa55word! twice"),
        ],
      },
      backendWith(["Pa55word!", cookie])
    );
    for (const leak of ["SecretMain", "SecretAlt", "My Main", "123456789", "987654321", "COOKIE9", "Pa55word!"]) {
      expect(report, leak).not.toContain(leak);
    }
    expect(report).toContain("tried [secret] twice");
  });

  /**
   * A senha guardada, solta numa linha (sem `password=` na frente), só sai pelo
   * valor exato — e quem tem o valor é o backend. O texto vai para ele **antes**
   * da anonimização, inteiro, e é o que ele devolve que segue adiante.
   */
  it("hands the whole draft to the backend first and anonymises what comes back", async () => {
    const scrub = vi.fn<SecretScrubber>(async (text) => text.split("hunter22").join("[secret]"));
    const input = {
      env: ENV,
      accounts: [account(424242, "VerySecretName", { HasPassword: true })],
      diagnostics: null,
      logs: [log(1, 424242, "VerySecretName typed hunter22 and failed")],
    };
    const report = await buildProblemReport(input, scrub);

    expect(scrub).toHaveBeenCalledTimes(1);
    expect(scrub).toHaveBeenCalledWith(problemReportDraft(input));
    expect(scrub.mock.calls[0][0]).toContain("hunter22");
    expect(report).toContain("[account] typed [secret] and failed");
    expect(report).not.toContain("hunter22");
    expect(report).not.toContain("VerySecretName");
  });

  /** Sem a limpeza do backend, as linhas do Console (o texto livre) não vão. */
  it.each([
    ["the backend refuses", async () => Promise.reject("LICENSE_REQUIRED")],
    ["the backend answers something that is not text", async () => [] as unknown as string],
  ] as const)("leaves the console lines out when %s", async (_name, scrub) => {
    const report = await buildProblemReport(
      {
        env: ENV,
        accounts: [account(424242, "VerySecretName", { HasPassword: true })],
        diagnostics: [{ id: "internet", status: "ok", reason: "reachable" }],
        logs: [log(1, 424242, "typed hunter22 and failed"), log(2, null, "second line")],
      },
      scrub
    );
    expect(report).not.toContain("hunter22");
    expect(report).not.toContain("second line");
    expect(report).toContain("Last 2 console line(s):");
    expect(report).toContain(LOGS_WITHHELD);
    // O resto do resumo continua: versão, sistema e a checagem do launch.
    expect(report).toContain("MultiAlt 1.7.0 (standard edition)");
    expect(report).toContain("- internet: ok (reachable)");
  });

  it("keeps only the last lines of the console", async () => {
    const logs = Array.from({ length: REPORT_LOG_LINES + 25 }, (_, i) => log(i, null, `line ${i}`));
    const report = await buildProblemReport({ env: ENV, accounts: [], diagnostics: null, logs }, noSecrets);
    expect(report).toContain(`Last ${REPORT_LOG_LINES} console line(s):`);
    expect(report).not.toContain("line 0\n");
    expect(report).toContain(`line ${REPORT_LOG_LINES + 24}`);
  });

  it("says when the check did not run and the console is empty", async () => {
    const report = await buildProblemReport({ env: null, accounts: [], diagnostics: null, logs: [] }, noSecrets);
    expect(report).toContain("- (not run)");
    expect(report).toContain("(empty)");
    expect(report).not.toContain("MultiAlt undefined");
  });

  it("collects names and IDs of every account for the anonymiser, and no secret (the screen has none)", () => {
    const ctx = anonymizeContextFor([account(5, "Abc", { Alias: "Xyz", HasPassword: true })]);
    expect(ctx.accountNames).toEqual(["Abc", "Xyz"]);
    expect(ctx.userIds).toEqual([5]);
    expect(ctx.secrets).toBeUndefined();
  });
});
