import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defaultTarget, formatBytes, movePack, refusalText, statusText, type ModsTarget } from "./modsView";

// O `t` de teste interpola como o i18next: `{{x}}` vira o valor.
const t = (text: string, options?: Record<string, unknown>) =>
  text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(options?.[k] ?? `{{${k}}}`));

const EXPLOIT_WORDS = /\b(inject\w*|hack\w*|bypass\w*|exploit\w*|executor\w*|unlock\w*)\b/i;

const target = (over: Partial<ModsTarget> = {}): ModsTarget => ({
  dir: "C:\\Users\\a\\AppData\\Local\\Roblox\\Versions\\version-abc",
  label: "version-abc",
  kind: "official",
  current: true,
  status: "notApplied",
  appliedFiles: 0,
  inUse: false,
  ...over,
});

describe("refusalText", () => {
  it("turns every backend code into a plain sentence", () => {
    expect(refusalText("refused:content/x.dll:type", t)).toBe(
      "This pack has a file that isn't a texture, sound or font (content/x.dll), so it wasn't added.",
    );
    expect(refusalText("in_use", t)).toBe("Close the Roblox windows that use this version first.");
    expect(refusalText("not_allowed", t)).toBe("Mods can only go into a Roblox version folder.");
    expect(refusalText("too_big", t)).toContain("at most 1 GB");
    expect(refusalText("not_zip", t)).toBe("That file isn't a zip the app can read.");
    expect(refusalText("damaged", t)).toContain("damaged");
    expect(refusalText("encrypted", t)).toContain("password");
    expect(refusalText("empty", t)).toBe("This pack has no textures, sounds or fonts.");
    expect(refusalText("busy", t)).toContain("still running");
    expect(refusalText("tampered:content/a.png", t)).toContain("(content/a.png)");
    expect(refusalText("library:content/x.dll", t)).toContain("(content/x.dll)");
    expect(refusalText("journal", t)).toContain("nothing was changed");
    expect(refusalText("local_only", t)).toBe("Choose a pack saved on this PC.");
    expect(refusalText("index", t)).toContain("list of packs");
  });

  it("keeps a raw zip name with colons and reads the reason after the last one", () => {
    expect(refusalText("refused:content/a.png:evil:name", t)).toBe(
      "This pack has a file name Windows can't use safely (content/a.png:evil), so it wasn't added.",
    );
  });

  it("keeps the Windows reason of a write error whole", () => {
    expect(refusalText("io:content/a.png:Access is denied. (os error 5)", t)).toBe(
      "Could not change content/a.png (Access is denied. (os error 5)). What this apply had changed was put back.",
    );
  });

  it("covers every refusal reason and falls back for unknown codes", () => {
    for (const why of ["type", "outside", "name", "bytes", "too_big", "duplicate", "link"]) {
      expect(refusalText(`refused:content/a.png:${why}`, t)).toContain("(content/a.png)");
    }
    expect(refusalText("weird", t)).toBe("Something went wrong: weird");
    expect(refusalText("Error: in_use", t)).toBe("Close the Roblox windows that use this version first.");
  });

  it("has no exploit-looking words in any mods sentence", () => {
    const codes = [
      "in_use", "not_allowed", "busy", "too_big", "not_zip", "damaged", "encrypted", "empty", "journal",
      "unsupported", "expired", "not_found", "local_only", "index", "tampered:x", "library:x", "io:x:y",
      ...["type", "outside", "name", "bytes", "too_big", "duplicate", "link"].map((w) => `refused:x:${w}`),
    ];
    for (const code of codes) expect(refusalText(code, t)).not.toMatch(EXPLOIT_WORDS);
    for (const status of ["applied", "notApplied", "appliedToOldBuild"] as const) {
      expect(statusText(target({ status }), t)).not.toMatch(EXPLOIT_WORDS);
    }
  });

  it("the mods page and its pieces use no exploit-looking words in their texts", () => {
    for (const file of ["src/components/pages/ModsPage.tsx", "src/components/mods/PackRow.tsx", "src/components/mods/modsView.ts"]) {
      const source = readFileSync(file, "utf8");
      const texts = [...source.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
      expect(texts.length, file).toBeGreaterThan(0);
      for (const text of texts) expect(text, `${file}: ${text}`).not.toMatch(EXPLOIT_WORDS);
    }
  });
});

describe("helpers", () => {
  it("formats sizes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(12 * 1024 * 1024)).toBe("12 MB");
  });

  it("moves a pack one place and never off the ends", () => {
    expect(movePack(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(movePack(["a", "b", "c"], "b", 1)).toEqual(["a", "c", "b"]);
    expect(movePack(["a", "b"], "a", -1)).toEqual(["a", "b"]);
    expect(movePack(["a", "b"], "z", 1)).toEqual(["a", "b"]);
  });

  it("shows the current official folder first", () => {
    const old = target({ dir: "old", current: false });
    const cur = target({ dir: "cur", current: true });
    expect(defaultTarget([old, cur])?.dir).toBe("cur");
    expect(defaultTarget([old])?.dir).toBe("old");
    expect(defaultTarget([])).toBeUndefined();
  });

  it("labels each status", () => {
    expect(statusText(target({ status: "applied", appliedFiles: 3 }), t)).toBe("Mods applied (3 files)");
    expect(statusText(target({ status: "notApplied" }), t)).toBe("No mods");
    expect(statusText(target({ status: "appliedToOldBuild" }), t)).toBe("Mods on an older Roblox version");
  });
});
