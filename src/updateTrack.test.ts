import { describe, expect, it } from "vitest";
import { updateTrack } from "./updateTrack";

/** Os três casos da janela de atualização (docs/pro/beta-testers.md). */
describe("updateTrack", () => {
  it("a stable over a stable is a normal update", () => {
    expect(updateTrack("3.0.0", "3.0.1")).toBe("normal");
    expect(updateTrack("3.0.0", "3.1.0")).toBe("normal");
  });

  it("any test version offered is a test update", () => {
    expect(updateTrack("3.0.0", "3.1.0-beta.1")).toBe("test");
    expect(updateTrack("3.1.0-beta.1", "3.1.0-beta.2")).toBe("test");
  });

  it("a stable of the same or a newer core over a test version is the stable of the build", () => {
    expect(updateTrack("3.1.0-beta.2", "3.1.0")).toBe("stable-of-test");
    expect(updateTrack("3.1.0-beta.2", "3.2.0")).toBe("stable-of-test");
    expect(updateTrack("v3.1.0-beta.2", "v3.1.0")).toBe("stable-of-test");
  });

  it("unreadable versions fall back to the normal text", () => {
    expect(updateTrack("", "3.1.0")).toBe("normal");
    expect(updateTrack("3.1.0-beta.1", "garbage")).toBe("normal");
  });
});
