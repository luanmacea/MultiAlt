import { describe, expect, it } from "vitest";
import { MANY_WINDOWS, resolveVisualEffects } from "./visualEffects";

const base = { running: 0, prefersReducedMotion: false };

describe("resolveVisualEffects", () => {
  it("keeps today's look when nothing was ever set: animations on, lighter off, no border", () => {
    expect(resolveVisualEffects({ ...base })).toEqual({ motion: "on", lighter: false, rgbBorder: "off" });
  });

  it("turns the motion off when the animations switch is off", () => {
    expect(resolveVisualEffects({ ...base, animations: "false" }).motion).toBe("off");
    expect(resolveVisualEffects({ ...base, animations: "true" }).motion).toBe("on");
    expect(resolveVisualEffects({ ...base, animations: "" }).motion).toBe("on");
  });

  it("goes lighter only when the option is on AND many windows are open", () => {
    const on = { ...base, lighter: "true" };
    expect(resolveVisualEffects({ ...on, running: MANY_WINDOWS - 1 })).toMatchObject({ lighter: false, motion: "on" });
    expect(resolveVisualEffects({ ...on, running: MANY_WINDOWS })).toMatchObject({ lighter: true, motion: "off" });
    expect(resolveVisualEffects({ running: 30, prefersReducedMotion: false })).toMatchObject({ lighter: false });
  });

  it("animates the RGB border only with the switch on and no reduced-motion", () => {
    const rgb = { ...base, rgbBorder: "true" };
    expect(resolveVisualEffects(rgb).rgbBorder).toBe("animated");
    expect(resolveVisualEffects({ ...rgb, animations: "false" }).rgbBorder).toBe("static");
    expect(resolveVisualEffects({ ...rgb, prefersReducedMotion: true }).rgbBorder).toBe("static");
  });

  it("drops the RGB border while lighter mode is active", () => {
    const rgb = { ...base, rgbBorder: "true", lighter: "true" };
    expect(resolveVisualEffects({ ...rgb, running: MANY_WINDOWS }).rgbBorder).toBe("off");
    expect(resolveVisualEffects({ ...rgb, running: 1 }).rgbBorder).toBe("animated");
  });

  it("shows no border when its setting is off, whatever else is set", () => {
    expect(resolveVisualEffects({ ...base, rgbBorder: "false", animations: "false" }).rgbBorder).toBe("off");
  });
});
