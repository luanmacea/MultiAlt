import { describe, expect, it } from "vitest";
import { SHARE_CODE_MAX_CHARS, looksLikeShareCode, toPreviewChanges } from "./shareCode";

describe("shareCode", () => {
  it("looks_like_share_code_checks_prefix_and_cap", () => {
    expect(looksLikeShareCode("MACFG1:abc")).toBe(true);
    expect(looksLikeShareCode("  MACFG1:abc\n")).toBe(true);
    expect(looksLikeShareCode("MA1.abc")).toBe(false);
    expect(looksLikeShareCode("macfg1:abc")).toBe(false);
    expect(looksLikeShareCode("MACFG1:" + "A".repeat(SHARE_CODE_MAX_CHARS))).toBe(false);
  });

  it("to_preview_changes_maps_rows_and_expands_fastflags", () => {
    const rows = toPreviewChanges({
      changes: [
        { section: "General", key: "AccountJoinDelay", before: "8", after: "12" },
        { section: "General", key: "GridGap", before: "", after: "10" },
        { section: "Optimization", key: "NormalFastFlagsJson", before: "", after: '{"DFIntA":"1","DFIntB":"2"}' },
      ],
      skipped: [],
    });
    expect(rows[0]).toMatchObject({ scope: "setting", label: "Delay between accounts", before: "8", after: "12" });
    // Sem valor gravado aparece como "not set", não como vazio.
    expect(rows[1]).toMatchObject({ key: "General › GridGap", before: null, after: "10" });
    expect(rows.filter((r) => r.scope === "fastFlag").map((r) => r.label)).toEqual(["DFIntA", "DFIntB"]);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  });
});
