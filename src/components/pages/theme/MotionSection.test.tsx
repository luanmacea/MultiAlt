import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());

import { MotionSection } from "./MotionSection";
import { setStore } from "../../../test-utils/renderWithStore";

afterEach(cleanup);

describe("MotionSection (Theme page)", () => {
  it("shows today's defaults when nothing was saved: animations on, the other two off", () => {
    setStore({ settings: { General: {} } });
    render(<MotionSection />);
    expect(screen.getByRole("button", { name: "Animations" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Lighter with many windows" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "RGB border" })).toHaveAttribute("aria-pressed", "false");
  });

  it("saves each switch to General at once", async () => {
    const store = setStore({ settings: { General: {} } });
    render(<MotionSection />);
    await userEvent.click(screen.getByRole("button", { name: "Animations" }));
    expect(store.updateSetting).toHaveBeenCalledWith("General", "Animations", "false");
    await userEvent.click(screen.getByRole("button", { name: "Lighter with many windows" }));
    expect(store.updateSetting).toHaveBeenCalledWith("General", "LighterWithManyWindows", "true");
    await userEvent.click(screen.getByRole("button", { name: "RGB border" }));
    expect(store.updateSetting).toHaveBeenCalledWith("General", "RgbBorder", "true");
  });

  it("reads the saved values", () => {
    setStore({ settings: { General: { Animations: "false", RgbBorder: "true" } } });
    render(<MotionSection />);
    expect(screen.getByRole("button", { name: "Animations" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "RGB border" })).toHaveAttribute("aria-pressed", "true");
  });

  it("says when the lighter mode kicks in", () => {
    setStore({ settings: { General: {} } });
    render(<MotionSection />);
    expect(screen.getByText(/4 or more/)).toBeInTheDocument();
  });
});
