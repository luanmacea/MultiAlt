import { afterEach, describe, expect, it } from "vitest";
import {
  brokenVipCount,
  getVipLinkChecks,
  isBrokenVipCheck,
  mergeVipLinkResults,
  resetVipLinkChecks,
  savedVipLinks,
  vipCheckFor,
  type VipLinkCheck,
  type VipLinkStatus,
} from "./vipLinkChecks";
import type { FavoriteGame } from "./types";

function check(link: string, status: VipLinkStatus): VipLinkCheck {
  return { link, status, reason: null, robloxStatus: null, placeId: null, privateServerId: null, checkedAt: 0 };
}

function game(placeId: number, links: string[]): FavoriteGame {
  return {
    placeId,
    name: `G${placeId}`,
    iconUrl: null,
    addedAt: 0,
    vipServers: links.map((link, i) => ({ id: `${placeId}-${i}`, name: `V${i}`, link })),
  };
}

afterEach(resetVipLinkChecks);

describe("vipLinkChecks", () => {
  it("only what Roblox said counts as broken: unknown and unsupported never do", () => {
    expect(isBrokenVipCheck(check("a", "broken"))).toBe(true);
    expect(isBrokenVipCheck(check("a", "inactive"))).toBe(true);
    expect(isBrokenVipCheck(check("a", "unknown"))).toBe(false);
    expect(isBrokenVipCheck(check("a", "unsupported"))).toBe(false);
    expect(isBrokenVipCheck(check("a", "valid"))).toBe(false);
    expect(isBrokenVipCheck(undefined)).toBe(false);
  });

  it("collects every saved link once, trimmed, in favorites order", () => {
    expect(savedVipLinks([game(1, [" vip:a ", "vip:b"]), game(2, ["vip:a", "", "vip:c"])])).toEqual(["vip:a", "vip:b", "vip:c"]);
  });

  /** 03/12/2026: "dadwad" não é link VIP; a linha mostra o aviso de formato e o Roblox não é consultado. */
  it("leaves out text that is not a VIP link", () => {
    expect(savedVipLinks([game(1, ["dadwad", "vip:b"])])).toEqual(["vip:b"]);
  });

  it("counts the broken VIPs of one favorite", () => {
    const results = { a: check("a", "broken"), b: check("b", "unknown"), c: check("c", "inactive") };
    expect(brokenVipCount(game(1, ["a", "b", "c"]), results)).toBe(2);
    expect(brokenVipCount(game(2, []), results)).toBe(0);
  });

  it("merges new results by trimmed link and keeps the old ones", () => {
    mergeVipLinkResults([check("a", "valid")]);
    mergeVipLinkResults([check(" b ", "broken")]);
    const { results } = getVipLinkChecks();
    expect(vipCheckFor(results, "a")?.status).toBe("valid");
    expect(vipCheckFor(results, "b ")?.status).toBe("broken");
  });
});
