import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());

import { QuickFps, QUICK_FPS_VALUES } from "./QuickFps";
import type { UseSettingsReturn } from "../../../hooks/useSettings";

function fakeSettings(initial: Record<string, string> = {}) {
  const values: Record<string, string> = { ...initial };
  const k = (a: string, b: string) => `${a}.${b}`;
  const s = {
    get: (a: string, b: string, f = "") => values[k(a, b)] ?? f,
    getBool: (a: string, b: string) => values[k(a, b)] === "true",
    getNumber: (a: string, b: string, f = 0) => (values[k(a, b)] === undefined ? f : Number(values[k(a, b)])),
    setBool: (a: string, b: string, v: boolean) => {
      values[k(a, b)] = String(v);
    },
    setNumber: (a: string, b: string, v: number) => {
      values[k(a, b)] = String(v);
    },
  } as unknown as UseSettingsReturn;
  return { s, values };
}

afterEach(cleanup);

describe("one-click FPS", () => {
  it("offers 5, 10, 30, 60 and 120, never 144 or 240", () => {
    // Dono, 07/12/2026: tetos baixos para alt parada; 144 e 240 saíram.
    expect(QUICK_FPS_VALUES).toEqual([5, 10, 30, 60, 120]);
    const { s } = fakeSettings();
    render(<QuickFps s={s} profile="Normal" />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["5 FPS", "10 FPS", "30 FPS", "60 FPS", "120 FPS"]);
    expect(screen.queryByRole("button", { name: "144 FPS" })).toBeNull();
    expect(screen.queryByRole("button", { name: "240 FPS" })).toBeNull();
  });

  it("one click turns Unlock FPS on and sets Max FPS for the chosen profile", async () => {
    const { s, values } = fakeSettings();
    render(<QuickFps s={s} profile="Normal" />);
    await userEvent.click(screen.getByRole("button", { name: "10 FPS" }));
    expect(values["General.UnlockFPS"]).toBe("true");
    expect(values["General.MaxFPSValue"]).toBe("10");
  });

  it("writes the Auto Rejoin profile's own keys", async () => {
    const { s, values } = fakeSettings();
    render(<QuickFps s={s} profile="BottingBot" />);
    await userEvent.click(screen.getByRole("button", { name: "30 FPS" }));
    expect(values["General.BottingBotUnlockFPS"]).toBe("true");
    expect(values["General.BottingBotMaxFPSValue"]).toBe("30");
  });

  it("marks the cap in use", () => {
    const { s } = fakeSettings({ "General.UnlockFPS": "true", "General.MaxFPSValue": "60" });
    render(<QuickFps s={s} profile="Normal" />);
    expect(screen.getByRole("button", { name: "60 FPS" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "120 FPS" })).toHaveAttribute("aria-pressed", "false");
  });
});
