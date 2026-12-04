import { describe, expect, it } from "vitest";
import {
  accountAgeDays,
  checkedAgo,
  reportLines,
  reportVerdict,
  type AccountReport,
  type ReportLine,
} from "./accountReport";

const t = (text: string, options?: Record<string, unknown>) =>
  text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(options?.[k] ?? ""));

const NOW = new Date("2026-11-13T12:00:00Z");

const ok = <T,>(value: T) => ({ value, error: null });
const fail = (error: string) => ({ value: null, error });

function healthyReport(overrides: Partial<AccountReport> = {}): AccountReport {
  return {
    userId: 7,
    checkedAt: "2026-11-13T11:57:00Z",
    session: ok("valid" as const),
    moderation: ok({ state: "clean" as const, until: null, note: null, punishment: null }),
    standing: ok({ status: "all_good", description: null }),
    terms: ok({ pending: [] }),
    humanCheckAt: null,
    email: ok({ present: false, verified: false }),
    phone: ok({ present: false, verified: false }),
    twoStep: ok({ enabled: false, methods: [] }),
    premium: ok(false),
    created: ok("2026-11-03T12:00:00Z"),
    ...overrides,
  };
}

function line(lines: ReportLine[], id: ReportLine["id"]): ReportLine {
  const found = lines.find((l) => l.id === id);
  if (!found) throw new Error(`no line ${id}`);
  return found;
}

describe("account report counts (friend requests, messages, Robux)", () => {
  const t = (s: string, o?: Record<string, unknown>) =>
    o ? s.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(o[k])) : s;

  it("adds the counts as details that never change the verdict", () => {
    const lines = reportLines(
      healthyReport({ friendRequests: ok(3), unreadMessages: fail("status 500"), robux: ok(1200), robuxChange: -50 }),
      t
    );
    expect(line(lines, "friendRequests")).toMatchObject({ tone: "info", value: "3" });
    expect(line(lines, "unreadMessages").tone).toBe("info");
    expect(line(lines, "unreadMessages").value).toContain("status 500");
    expect(line(lines, "robux").value).toBe("1,200 (−50 since the last check)");
    expect(reportVerdict(lines)).toBe("ok");
  });

  it("shows the balance alone without an earlier check, and masks it while names are hidden", () => {
    expect(line(reportLines(healthyReport({ robux: ok(7), robuxChange: null }), t), "robux").value).toBe("7");
    expect(line(reportLines(healthyReport({ robux: ok(7), robuxChange: 5 }), t, new Date(), { hideBalance: true }), "robux").value).toBe("****");
  });

  it("an older report without the counts has no such lines", () => {
    const ids = reportLines(healthyReport(), t).map((l) => l.id);
    expect(ids).not.toContain("robux");
    expect(ids).not.toContain("friendRequests");
  });
});

describe("account report verdict", () => {
  it("is all good when every health check passes, whatever the account details say", () => {
    // Alt sem e-mail, sem telefone, sem duas etapas e sem Premium é o normal.
    const lines = reportLines(healthyReport(), t, NOW);
    expect(reportVerdict(lines)).toBe("ok");
    expect(line(lines, "email")).toMatchObject({ tone: "info", value: "None" });
    expect(line(lines, "twoStep")).toMatchObject({ tone: "info", value: "Off" });
    expect(line(lines, "created").value).toBe("10 days");
  });

  it("blocks a dead session, a cookie of another account, an active ban and a lock", () => {
    const cases: Partial<AccountReport>[] = [
      { session: ok("invalid" as const) },
      { session: ok("otherAccount" as const) },
      { moderation: ok({ state: "banned" as const, until: "2026-12-01T00:00:00Z", note: null, punishment: null }) },
      { moderation: ok({ state: "terminated" as const, until: null, note: null, punishment: null }) },
      { moderation: ok({ state: "locked" as const, until: null, note: null, punishment: null }) },
      { standing: ok({ status: "banned", description: null }) },
    ];
    for (const overrides of cases) {
      expect(reportVerdict(reportLines(healthyReport(overrides), t, NOW))).toBe("blocked");
    }
    const locked = line(
      reportLines(healthyReport(cases[4]), t, NOW),
      "moderation"
    );
    expect(locked.action).toBe("openBrowser");
    expect(line(reportLines(healthyReport(cases[0]), t, NOW), "session").action).toBe("signIn");
  });

  it("asks for attention on a warning, an ended ban, Critical, pending terms and a pending human check", () => {
    const cases: Partial<AccountReport>[] = [
      { moderation: ok({ state: "warned" as const, until: null, note: "Be nice", punishment: "Warn" }) },
      { moderation: ok({ state: "banned" as const, until: "2026-11-01T00:00:00Z", note: null, punishment: null }) },
      { standing: ok({ status: "critical", description: "Close to a ban." }) },
      { terms: ok({ pending: [{ id: "a-1", title: "Terms of Use" }] }) },
      { humanCheckAt: "2026-11-12T08:00:00Z" },
    ];
    for (const overrides of cases) {
      expect(reportVerdict(reportLines(healthyReport(overrides), t, NOW))).toBe("attention");
    }
    expect(line(reportLines(healthyReport(cases[3]), t, NOW), "terms").action).toBe("acceptTerms");
    // Sem id do acordo, a API não é tentada: só o navegador.
    const noId = healthyReport({ terms: ok({ pending: [{ id: "", title: "Agreement" }] }) });
    expect(line(reportLines(noId, t, NOW), "terms").action).toBe("openBrowser");
  });

  it("a block wins over attention", () => {
    const report = healthyReport({
      session: ok("invalid" as const),
      terms: ok({ pending: [{ id: "a-1", title: "Terms of Use" }] }),
    });
    expect(reportVerdict(reportLines(report, t, NOW))).toBe("blocked");
  });
});

describe("account report: independent failures", () => {
  it("one failed check says so on its own line and keeps the others", () => {
    const report = healthyReport({ standing: fail("status 500"), premium: fail("Roblox is limiting requests") });
    const lines = reportLines(report, t, NOW);
    expect(line(lines, "standing")).toMatchObject({ tone: "unknown", value: "Couldn't check: status 500" });
    expect(line(lines, "premium")).toMatchObject({ tone: "info", value: "Couldn't check: Roblox is limiting requests" });
    expect(line(lines, "session")).toMatchObject({ tone: "ok", value: "Signed in" });
    // Uma linha não essencial sem resposta não impede o "tudo certo".
    expect(reportVerdict(lines)).toBe("ok");
  });

  it("never says all good when the session or the ban check didn't answer", () => {
    for (const overrides of [{ session: fail("status 503") }, { moderation: fail("Try again in a minute.") }]) {
      expect(reportVerdict(reportLines(healthyReport(overrides), t, NOW))).toBe("incomplete");
    }
  });

  it("a real problem still shows when other checks failed", () => {
    const report = healthyReport({ session: fail("timeout"), moderation: ok({ state: "locked" as const, until: null, note: null, punishment: null }) });
    expect(reportVerdict(reportLines(report, t, NOW))).toBe("blocked");
  });

  it("what the panel learned after the report wins (terms accepted, a fresh ban check)", () => {
    const report = healthyReport({ terms: ok({ pending: [{ id: "a-1", title: "Terms of Use" }] }) });
    const lines = reportLines(report, t, NOW, {
      terms: { kind: "none" },
      moderation: { state: "warned", until: null, note: null, punishment: null },
    });
    expect(line(lines, "terms").tone).toBe("ok");
    expect(line(lines, "moderation").tone).toBe("attention");
  });
});

describe("account report: when", () => {
  it("says how long ago it was checked", () => {
    expect(checkedAgo("2026-11-13T11:59:40Z", t, NOW)).toBe("Checked just now");
    expect(checkedAgo("2026-11-13T11:57:00Z", t, NOW)).toBe("Checked 3 min ago");
    expect(checkedAgo("2026-11-13T09:00:00Z", t, NOW)).toBe("Checked 3 h ago");
    expect(checkedAgo("2026-11-10T09:00:00Z", t, NOW)).toMatch(/^Checked on \d{2}\/11$/);
    expect(checkedAgo("garbage", t, NOW)).toBe("");
  });

  it("reads the account age in whole days and refuses a broken date", () => {
    expect(accountAgeDays("2026-11-12T12:00:00Z", NOW)).toBe(1);
    expect(accountAgeDays("nope", NOW)).toBeNull();
  });
});
