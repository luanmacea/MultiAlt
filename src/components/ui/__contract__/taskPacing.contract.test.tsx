import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { taskPacing, useTaskPacing } from "../useTaskPacing";

/**
 * Contract of useTaskPacing (B14 spec §14): the index of the task list of a
 * check walks at its own pace and never passes the last task before the
 * backend's answer arrives.
 */

type Args = { total: number; active: boolean; resolved: boolean; halted: boolean };

const original = { ...taskPacing };

afterEach(() => {
  cleanup();
  Object.assign(taskPacing, original);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("taskPacing", () => {
  it("is a mutable object with stepMs 0 under tests and reducedStepMs 120", () => {
    expect(taskPacing.stepMs).toBe(0);
    expect(taskPacing.reducedStepMs).toBe(120);
    taskPacing.stepMs = 30;
    expect(taskPacing.stepMs).toBe(30);
  });
});

describe("useTaskPacing with stepMs 0 (test mode)", () => {
  it("stays at 0 until the answer, then jumps to total", () => {
    const { result, rerender } = renderHook((p: Args) => useTaskPacing(p), {
      initialProps: { total: 4, active: true, resolved: false, halted: false },
    });
    expect(result.current.index).toBe(0);
    rerender({ total: 4, active: true, resolved: true, halted: false });
    expect(result.current.index).toBe(4);
  });

  it("does nothing while inactive or halted", () => {
    const { result, rerender } = renderHook((p: Args) => useTaskPacing(p), {
      initialProps: { total: 3, active: false, resolved: true, halted: false },
    });
    expect(result.current.index).toBe(0);
    rerender({ total: 3, active: true, resolved: true, halted: true });
    expect(result.current.index).toBe(0);
  });

  it("reset() goes back to 0", () => {
    const { result, rerender } = renderHook((p: Args) => useTaskPacing(p), {
      initialProps: { total: 2, active: true, resolved: true, halted: false },
    });
    expect(result.current.index).toBe(2);
    rerender({ total: 2, active: false, resolved: false, halted: false });
    act(() => result.current.reset());
    expect(result.current.index).toBe(0);
  });
});

describe("useTaskPacing with a pace", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    taskPacing.stepMs = 100;
    taskPacing.reducedStepMs = 10;
  });

  const tick = (ms: number) => {
    for (let spent = 0; spent < ms; spent += 1) act(() => void vi.advanceTimersByTime(1));
  };

  it("walks one task per step and waits on the last one for the answer", () => {
    const { result, rerender } = renderHook((p: Args) => useTaskPacing(p), {
      initialProps: { total: 3, active: true, resolved: false, halted: false },
    });
    tick(99);
    expect(result.current.index).toBe(0);
    tick(1);
    expect(result.current.index).toBe(1);
    tick(100);
    expect(result.current.index).toBe(2);
    tick(1000);
    expect(result.current.index).toBe(2);
    rerender({ total: 3, active: true, resolved: true, halted: false });
    tick(100);
    expect(result.current.index).toBe(3);
    tick(1000);
    expect(result.current.index).toBe(3);
  });

  it("still takes a step per task when the answer is already there", () => {
    const { result } = renderHook((p: Args) => useTaskPacing(p), {
      initialProps: { total: 3, active: true, resolved: true, halted: false },
    });
    tick(150);
    expect(result.current.index).toBe(1);
    tick(150);
    expect(result.current.index).toBe(3);
  });

  it("halted stops where it is", () => {
    const { result, rerender } = renderHook((p: Args) => useTaskPacing(p), {
      initialProps: { total: 4, active: true, resolved: false, halted: false },
    });
    tick(100);
    rerender({ total: 4, active: true, resolved: false, halted: true });
    tick(1000);
    expect(result.current.index).toBe(1);
  });

  it("with reduced motion uses reducedStepMs", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({
      matches: q.includes("reduce"),
      media: q,
      addEventListener() {},
      removeEventListener() {},
    }));
    const { result } = renderHook((p: Args) => useTaskPacing(p), {
      initialProps: { total: 3, active: true, resolved: true, halted: false },
    });
    tick(10);
    expect(result.current.index).toBe(1);
    tick(20);
    expect(result.current.index).toBe(3);
  });
});
