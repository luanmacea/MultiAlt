import { describe, expect, it, vi } from "vitest";
import { applyFirstOpenLanguage, detectSystemLanguage } from "./firstOpenLanguage";

describe("detectSystemLanguage", () => {
  it("pt_BR_system_gets_pt", () => {
    expect(detectSystemLanguage(["pt-BR", "en-US"])).toBe("pt");
  });
  it("zh_Hant_TW_gets_zh_TW", () => {
    expect(detectSystemLanguage(["zh-Hant-TW"])).toBe("zh-TW");
    expect(detectSystemLanguage(["zh-CN"])).toBe("zh");
  });
  it("unsupported_language_gets_english", () => {
    expect(detectSystemLanguage(["sw-KE"])).toBe("en");
    expect(detectSystemLanguage([])).toBe("en");
  });
  it("first_supported_in_the_list_wins", () => {
    expect(detectSystemLanguage(["sw", "de-DE", "fr"])).toBe("de");
  });
  it("english_in_the_list_is_a_match_not_a_miss", () => {
    expect(detectSystemLanguage(["en-GB", "de"])).toBe("en");
  });
});

describe("applyFirstOpenLanguage", () => {
  it("runs_only_when_pending", async () => {
    const invoke = vi.fn(async () => undefined);
    expect(await applyFirstOpenLanguage({ LanguageAutoDetect: "done" }, invoke, ["pt-BR"])).toBeNull();
    expect(await applyFirstOpenLanguage({}, invoke, ["pt-BR"])).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });
  it("marks_done_after_writing", async () => {
    const calls: Array<[string, unknown]> = [];
    const invoke = vi.fn(async (cmd: string, args?: unknown) => {
      calls.push([cmd, args]);
    });
    expect(await applyFirstOpenLanguage({ LanguageAutoDetect: "pending" }, invoke, ["es-MX"])).toBe("es");
    expect(calls).toEqual([
      ["update_setting", { section: "General", key: "Language", value: "es" }],
      ["update_setting", { section: "General", key: "LanguageAutoDetect", value: "done" }],
    ]);
  });
  it("a_failed_write_never_blocks_and_stays_pending", async () => {
    const invoke = vi.fn(async () => {
      throw new Error("disk");
    });
    expect(await applyFirstOpenLanguage({ LanguageAutoDetect: "pending" }, invoke, ["de"])).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
