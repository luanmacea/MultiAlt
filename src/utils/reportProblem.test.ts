import { describe, expect, it } from "vitest";
import {
  DISCORD_MESSAGE_BUDGET,
  formatReportTime,
  reportProblemFileText,
  reportProblemFullText,
  reportProblemSummaryText,
  type ProblemReportDrop,
} from "./reportProblem";
import { REPORT_FIXTURE_NOW, reportProblemFixture } from "./reportProblem.fixture";

const games = (id: number) => (id === 2753915549 ? "Blox Fruits" : null);

describe("Report a problem: the text for the owner", () => {
  it("the full report explains each drop: game, code, how it was read, the reconnect decision and the log", () => {
    const text = reportProblemFullText(reportProblemFixture(), {
      gameName: games,
      timeZone: "America/Sao_Paulo",
    });
    expect(text).toContain("MultiAlt 0.9.3, PRO build (standard), license active");
    expect(text).toContain("System: Windows 11 Home 24H2 (build 26100)");
    expect(text).toContain("Report time: 2026-11-15 14:05:07 America/Sao_Paulo (UTC-03:00)");
    expect(text).toContain("- Auto-reconnect: default ON, 1 account(s) set OFF; same server: yes");
    expect(text).toContain("Drops in the last 24 h: 3, newest first.");
    expect(text).toContain("#1  2026-11-15 13:53:07  Account 1  in Blox Fruits (place 2753915549)");
    expect(text).toContain('Roblox said: code 256 "Lost connection due to an unknown error"');
    expect(text).toContain("MultiAlt read it as: disconnected (other reason) [network?/other], noticed by: Roblox log line");
    expect(text).toContain("Auto-reconnect: Reconnected automatically after 1 attempt; back in game 52 s after the drop.");
    expect(text).toContain("Auto-reconnect: Not reconnected, on purpose: Roblox said the same account joined");
    expect(text).toContain("#3  2026-11-15 10:05:07  Account 3  in place 606849621");
    expect(text).toContain("This account's auto-reconnect now: off");
    expect(text).toContain("2 other account(s) dropped within a minute");
    expect(text).toContain("      | 2026-11-15T16:53:05.442Z,4130.4,2f1c,6 [FLog::Network] Sending disconnect with reason: 256");
    // Queda de antes de gravar o trecho: diz que não foi gravado, sem inventar.
    expect(text).toContain("Roblox log around the drop: not recorded");
  });

  it("the free build says auto-reconnect is a PRO feature, in the header and in the drop", () => {
    const text = reportProblemFullText(reportProblemFixture(REPORT_FIXTURE_NOW, true), { timeZone: "UTC" });
    expect(text).toContain("free build (standard), no PRO");
    expect(text).toContain("- Auto-reconnect: not available (PRO feature; saved choice: default ON, 1 account(s) set OFF)");
    expect(text).toContain("Not attempted: automatic reconnect is a MultiAlt PRO feature and this is the free version");
  });

  it("one file: the short summary on top for whoever reads it, the full report below", () => {
    const options = { gameName: games, timeZone: "UTC" };
    const file = reportProblemFileText(reportProblemFixture(), options);
    const summary = reportProblemSummaryText(reportProblemFixture(), options);
    const full = reportProblemFullText(reportProblemFixture(), options);
    expect(file.startsWith(summary)).toBe(true);
    expect(file.endsWith(full)).toBe(true);
    expect(summary.length).toBeLessThanOrEqual(DISCORD_MESSAGE_BUDGET);
    expect(summary.split("\n")[0]).toBe(
      "MultiAlt problem report - 0.9.3, PRO build (standard), license active, Windows 11 Home 24H2 (build 26100), 2026-11-15 17:05:07 (UTC+00:00)"
    );
    expect(summary).toContain(
      '1) 16:53 Account 1, Blox Fruits (place 2753915549), code 256 "Lost connection due to an unknown error" -> Reconnected automatically'
    );
    expect(summary).toContain("3) 13:05 Account 3, place 606849621, code 277 -> Not attempted: automatic reconnect was off");
    // O resumo não manda anexar outro arquivo: o completo vem logo abaixo.
    expect(summary).not.toContain("attach it");
    expect(summary).not.toContain("FLog");
    expect(summary.trimEnd().endsWith("Full report with the Roblox log lines below.")).toBe(true);
  });

  it("many drops: the summary stops before the limit and counts the rest, which are below", () => {
    const data = reportProblemFixture();
    const base = data.drops[1];
    const drops: ProblemReportDrop[] = Array.from({ length: 20 }, (_, i) => ({
      ...base,
      at: base.at - i * 60_000,
      account: `Account ${i + 1}`,
    }));
    const summary = reportProblemSummaryText({ ...data, drops, dropsTotal: 37 }, { timeZone: "UTC" });
    expect(summary.length).toBeLessThanOrEqual(DISCORD_MESSAGE_BUDGET);
    const listed = summary.split("\n").filter((l) => /^\d+\) /.test(l)).length;
    expect(listed).toBeGreaterThan(2);
    expect(summary).toContain(`(+${37 - listed} more below)`);
  });

  it("no drops: says so instead of an empty list", () => {
    const data = { ...reportProblemFixture(), drops: [], dropsTotal: 0 };
    expect(reportProblemSummaryText(data, { timeZone: "UTC" })).toContain("No drops recorded in the last 24 h.");
    expect(reportProblemFullText(data, { timeZone: "UTC" })).toContain("Drops in the last 24 h: none recorded.");
  });

  it("names, ids and cookies of saved accounts never leave, even if the backend missed one", () => {
    const data = reportProblemFixture();
    data.drops[0].message = "CoolPlayer99 (123456789) was kicked _|WARNING:-DO-NOT-SHARE-THIS.--x|_CAEaAhAB";
    data.drops[0].logExcerpt = ["joined at 128.116.21.33 job 00000000-1111-2222-3333-444444444444 userid:123456789"];
    const context = { accountNames: ["CoolPlayer99"], userIds: [123456789] };
    for (const text of [
      reportProblemFullText(data, { timeZone: "UTC", anonymizeContext: context }),
      reportProblemSummaryText(data, { timeZone: "UTC", anonymizeContext: context }),
      reportProblemFileText(data, { timeZone: "UTC", anonymizeContext: context }),
    ]) {
      expect(text).not.toContain("CoolPlayer99");
      expect(text).not.toContain("123456789");
      expect(text).not.toContain("CAEaAhAB");
      expect(text).not.toContain("128.116.21.33");
      // O Place ID é público e ajuda; fica.
      expect(text).toContain("2753915549");
    }
  });

  it("times are written in the person's time zone", () => {
    expect(formatReportTime(REPORT_FIXTURE_NOW, "UTC")).toBe("2026-11-15 17:05:07");
    expect(formatReportTime(REPORT_FIXTURE_NOW, "Asia/Tokyo")).toBe("2026-11-16 02:05:07");
  });
});
