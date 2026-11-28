import { describe, expect, it } from "vitest";
import {
  asAccountStanding,
  standingFilledSegments,
  standingLabel,
  standingLevel,
  standingNeedsAttention,
} from "./accountStanding";

const t = (text: string) => text;

describe("account standing", () => {
  it("understands the spellings Roblox may use", () => {
    expect(standingLevel("all_good")).toBe("allGood");
    expect(standingLevel("All good")).toBe("allGood");
    expect(standingLevel("CRITICAL")).toBe("critical");
    expect(standingLevel("banned")).toBe("banned");
  });

  it("shows a status it does not know as Roblox wrote it, without guessing the bar", () => {
    expect(standingLevel("at_risk")).toBe("unknown");
    expect(standingLabel("at_risk", t)).toBe("At risk");
    expect(standingFilledSegments("at_risk")).toBeNull();
  });

  it("fills the bar as the Roblox page does", () => {
    expect(standingFilledSegments("banned")).toBe(0);
    expect(standingFilledSegments("critical")).toBe(1);
    expect(standingFilledSegments("all_good")).toBe(4);
  });

  it("flags only the statuses close to losing the account", () => {
    expect(standingNeedsAttention("critical")).toBe(true);
    expect(standingNeedsAttention("banned")).toBe(true);
    expect(standingNeedsAttention("all_good")).toBe(false);
    expect(standingNeedsAttention("at_risk")).toBe(false);
  });

  // Um soluço do backend (ou um dublê errado) devolveu `[]` no lugar da situação,
  // e o `.toLowerCase()` de `undefined` derrubou a janela inteira na linha da conta.
  it("never throws on an answer without a status", () => {
    const missing = undefined as unknown as string;
    expect(standingLevel(missing)).toBe("unknown");
    expect(standingLabel(missing, t)).toBe("Unknown");
    expect(standingLabel("", t)).toBe("Unknown");
    expect(standingFilledSegments(missing)).toBeNull();
    expect(standingNeedsAttention(missing)).toBe(false);
  });

  it("keeps only answers with the shape the backend sends", () => {
    expect(asAccountStanding([])).toBeNull();
    expect(asAccountStanding(null)).toBeNull();
    expect(asAccountStanding({})).toBeNull();
    expect(asAccountStanding({ status: 3 })).toBeNull();
    expect(asAccountStanding({ status: "all_good" })).toEqual({ status: "all_good", description: null });
    expect(asAccountStanding({ status: "critical", description: "Close to a ban." })).toEqual({
      status: "critical",
      description: "Close to a ban.",
    });
    expect(asAccountStanding({ status: "critical", description: 7 })).toEqual({ status: "critical", description: null });
  });
});
