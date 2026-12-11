import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { useVisualEffects } from "./useVisualEffects";

const root = document.documentElement;

beforeEach(() => {
  delete root.dataset.motion;
  delete root.dataset.lighter;
  delete root.dataset.rgbBorder;
});
afterEach(() => {
  delete root.dataset.motion;
  delete root.dataset.lighter;
  delete root.dataset.rgbBorder;
});

describe("useVisualEffects", () => {
  it("leaves <html> alone by default", () => {
    renderHook(() => useVisualEffects({}, 0));
    expect(root.dataset.motion).toBeUndefined();
    expect(root.dataset.lighter).toBeUndefined();
    expect(root.dataset.rgbBorder).toBeUndefined();
  });

  it("writes the animations switch and the RGB border on <html>", () => {
    renderHook(() => useVisualEffects({ Animations: "false", RgbBorder: "true" }, 0));
    expect(root.dataset.motion).toBe("off");
    expect(root.dataset.rgbBorder).toBe("static");
  });

  it("follows the number of open clients in lighter mode", () => {
    const { rerender } = renderHook(({ n }) => useVisualEffects({ LighterWithManyWindows: "true" }, n), {
      initialProps: { n: 1 },
    });
    expect(root.dataset.lighter).toBeUndefined();
    rerender({ n: 6 });
    expect(root.dataset.lighter).toBe("on");
    expect(root.dataset.motion).toBe("off");
    rerender({ n: 2 });
    expect(root.dataset.lighter).toBeUndefined();
  });

  it("cleans <html> up on unmount", () => {
    const { unmount } = renderHook(() => useVisualEffects({ Animations: "false", RgbBorder: "true" }, 0));
    unmount();
    expect(root.dataset.motion).toBeUndefined();
    expect(root.dataset.rgbBorder).toBeUndefined();
  });
});
