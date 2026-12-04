import { describe, expect, it } from "vitest";
import { isPlausibleVipLink } from "./FavoriteVipPanel";

/**
 * 03/12/2026: um link VIP salvo como "dadwad" aparecia normal, com Join e sem aviso. A palavra solta passava porque
 * qualquer texto sem espaço contava como "código". Código solto só vale com a cara de um código do Roblox.
 */
describe("the VIP link format check", () => {
  it("refuses a bare word, short tokens and text with spaces", () => {
    for (const text of ["dadwad", "abc", "hello-world", "1234", "", "   ", "this is not a link", "vip:", "!!!"]) {
      expect(isPlausibleVipLink(text), text).toBe(false);
    }
  });

  it("accepts links, the vip: convention and the shapes of real Roblox codes", () => {
    for (const text of [
      "https://www.roblox.com/share?code=7a9f0c2b1d3e4f5a6b7c8d9e0f1a2b3c&type=Server",
      "https://www.roblox.com/games/606849621/Jailbreak?privateServerLinkCode=12345678901234567890123456789012",
      "roblox.com/games/1/x?privateServerLinkCode=123",
      "https://vip.link/new",
      "code=7a9f0c2b1d3e4f5a6b7c8d9e0f1a2b3c",
      "vip:ABC",
      "vip:11111111-2222-3333-4444-555555555555",
      "12345678901234567890123456789012",
      "7a9f0c2b1d3e4f5a6b7c8d9e0f1a2b3c",
      "11111111-2222-3333-4444-555555555555",
    ]) {
      expect(isPlausibleVipLink(text), text).toBe(true);
    }
  });
});
