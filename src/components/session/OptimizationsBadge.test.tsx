import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { OptimizationsBadge } from "./OptimizationsBadge";
import { setStore } from "../../test-utils/renderWithStore";

afterEach(cleanup);

describe("OptimizationsBadge", () => {
  it("is dimmed and says no optimization is active", () => {
    setStore({ clientMemory: new Map(), clientCpu: new Map(), adoptedClients: new Set() });
    render(<OptimizationsBadge userId={1} />);
    const badge = screen.getByTestId("session-optimizations-1");
    expect(badge).toHaveAttribute("data-active", "false");
    expect(badge).toHaveAccessibleName("No optimizations active");
  });

  it("lists one item per active optimization", () => {
    setStore({
      clientMemory: new Map([[1, { memoryMb: 800, limitMb: 1500, over: false, trimmedAtMs: null }]]),
      clientCpu: new Map([[1, { applied: true, pending: false, failed: false, eco: true }]]),
      adoptedClients: new Set(),
    });
    render(<OptimizationsBadge userId={1} />);
    const badge = screen.getByTestId("session-optimizations-1");
    expect(badge).toHaveAttribute("data-active", "true");
    expect(badge).toHaveAccessibleName(/Memory limit: 1500 MB/);
    expect(badge).toHaveAccessibleName(/CPU control/);
    expect(badge).toHaveAccessibleName(/Efficiency mode/);
  });

  it("explains that a website client is not optimized", () => {
    setStore({
      clientMemory: new Map([[1, { memoryMb: 800, limitMb: 1500, over: false, trimmedAtMs: null }]]),
      adoptedClients: new Set([1]),
    });
    render(<OptimizationsBadge userId={1} />);
    expect(screen.getByTestId("session-optimizations-1")).toHaveAccessibleName(
      "Opened from the website: MultiAlt doesn't optimize this client.",
    );
  });

  it("the text variant counts what is applied and lists it on focus", async () => {
    setStore({
      clientMemory: new Map([[1, { memoryMb: 800, limitMb: 1500, over: false, trimmedAtMs: null }]]),
      clientCpu: new Map([[1, { applied: true, pending: false, failed: false, eco: true }]]),
      adoptedClients: new Set(),
    });
    render(<OptimizationsBadge userId={1} variant="text" />);
    const badge = screen.getByTestId("session-optimizations-1");
    expect(badge).toHaveTextContent("3 optimizations applied");
    expect(badge).toHaveAttribute("tabindex", "0");
    act(() => badge.focus());
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/Memory limit: 1500 MB.*CPU control.*Efficiency mode/);
  });

  it("the text variant says 1 optimization, none, and website clients", () => {
    setStore({
      clientMemory: new Map([[1, { memoryMb: 800, limitMb: 1500, over: false, trimmedAtMs: null }]]),
      adoptedClients: new Set([3]),
    });
    render(
      <>
        <OptimizationsBadge userId={1} variant="text" />
        <OptimizationsBadge userId={2} variant="text" />
        <OptimizationsBadge userId={3} variant="text" />
      </>,
    );
    expect(screen.getByTestId("session-optimizations-1")).toHaveTextContent("1 optimization applied");
    expect(screen.getByTestId("session-optimizations-2")).toHaveTextContent("No optimizations applied");
    expect(screen.getByTestId("session-optimizations-3")).toHaveTextContent("Not optimized by MultiAlt");
  });
});
