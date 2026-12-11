import { describe, expect, it } from "vitest";
import { buildUsageReport } from "./usageReport";
import type { ProcessUsage } from "../../../types";

const u = (cpuPercent: number | null, ramMb: number): ProcessUsage => ({ cpuPercent, ramMb, uptimeSecs: 10 });
const accounts = [
  { UserID: 1, Username: "a", Alias: "" },
  { UserID: 2, Username: "b", Alias: "Bee" },
];

describe("buildUsageReport", () => {
  it("sorts the heaviest client first, clients without a CPU reading last", () => {
    const r = buildUsageReport(
      null,
      new Map([
        [1, u(2, 900)],
        [2, u(10, 500)],
        [3, u(null, 4000)],
        [4, u(10, 700)],
      ]),
      accounts,
    );
    expect(r.rows.map((x) => x.userId)).toEqual([4, 2, 1, 3]);
    expect(r.rows[1].account?.Alias).toBe("Bee");
    expect(r.rows[3].account).toBeNull();
  });

  it("sums the clients and leaves the rest of the PC", () => {
    const r = buildUsageReport(
      { cpuPercent: 40, ramUsedMb: 10000, ramTotalMb: 16000 },
      new Map([
        [1, u(12.5, 1500)],
        [2, u(7.5, 1000)],
      ]),
      accounts,
    );
    expect(r.clients).toBe(2);
    expect(r.clientsCpu).toBe(20);
    expect(r.clientsRamMb).toBe(2500);
    expect(r.restCpu).toBe(20);
    expect(r.restRamMb).toBe(7500);
    expect(r.pcRamTotalMb).toBe(16000);
  });

  it("never goes negative and keeps unknown totals unknown", () => {
    const r = buildUsageReport({ cpuPercent: 5, ramUsedMb: 100, ramTotalMb: 200 }, new Map([[1, u(9, 500)]]), accounts);
    expect(r.restCpu).toBe(0);
    expect(r.restRamMb).toBe(0);
    const none = buildUsageReport(null, undefined, accounts);
    expect(none.restCpu).toBeNull();
    expect(none.restRamMb).toBeNull();
    expect(none.rows).toEqual([]);
  });
});
