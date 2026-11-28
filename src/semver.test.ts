import { describe, expect, it } from "vitest";
import { compareSemver, coreOf, isPrerelease, parseSemver } from "./semver";

/** A ordem do semver com prerelease (docs/pro/beta-testers.md): a mesma do crate `semver` do app e do servidor. */
describe("semver", () => {
  it("orders test versions below their stable and by number", () => {
    const sorted = ["3.1.0", "3.1.0-beta.2", "3.0.0", "3.1.0-beta.10", "3.1.0-beta.1", "v3.0.1"].sort(
      (a, b) => compareSemver(a, b)!,
    );
    expect(sorted).toEqual(["3.0.0", "v3.0.1", "3.1.0-beta.1", "3.1.0-beta.2", "3.1.0-beta.10", "3.1.0"]);
    expect(compareSemver("3.1.0-alpha", "3.1.0-beta")).toBeLessThan(0);
    expect(compareSemver("3.1.0-beta", "3.1.0-beta.1")).toBeLessThan(0);
    expect(compareSemver("3.1.0-1", "3.1.0-beta")).toBeLessThan(0);
    expect(compareSemver("3.1.0+5", "3.1.0")).toBe(0);
  });

  it("unreadable versions compare as null", () => {
    expect(compareSemver("nope", "3.1.0")).toBeNull();
    expect(compareSemver("3.1", "3.1.0")).toBeNull();
    expect(parseSemver("")).toBeNull();
  });

  it("knows the prerelease and the core", () => {
    expect(isPrerelease("3.1.0-beta.1")).toBe(true);
    expect(isPrerelease("3.1.0")).toBe(false);
    expect(isPrerelease("junk")).toBe(false);
    expect(coreOf("v3.1.0-beta.1")).toBe("3.1.0");
    expect(coreOf("junk")).toBeNull();
  });
});
