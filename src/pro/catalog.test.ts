import { describe, expect, it } from "vitest";
import { PRO_FEATURES, proFeature, proRequiredFeature } from "./catalog";

describe("proRequiredFeature", () => {
  it("reads the feature out of a PRO_REQUIRED error string", () => {
    expect(proRequiredFeature("PRO_REQUIRED:live")).toBe("live");
    expect(proRequiredFeature("PRO_REQUIRED:discord_webhook")).toBe("discord_webhook");
  });

  it("reads it out of an Error and tolerates spaces after the colon", () => {
    expect(proRequiredFeature(new Error("PRO_REQUIRED: avatars "))).toBe("avatars");
  });

  it("ignores other errors, unknown codes and non-text values", () => {
    expect(proRequiredFeature("network")).toBeNull();
    expect(proRequiredFeature("PRO_REQUIRED:not_a_feature")).toBeNull();
    expect(proRequiredFeature("xx PRO_REQUIRED:live")).toBeNull();
    expect(proRequiredFeature(undefined)).toBeNull();
    expect(proRequiredFeature({ message: "PRO_REQUIRED:live" })).toBeNull();
  });
});

describe("the catalog", () => {
  it("has a unique code, a title and a description for every feature", () => {
    const codes = PRO_FEATURES.map((f) => f.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const f of PRO_FEATURES) {
      expect(f.title.length).toBeGreaterThan(0);
      expect(f.description.length).toBeGreaterThan(0);
      expect(proFeature(f.code)).toBe(f);
    }
  });
});
