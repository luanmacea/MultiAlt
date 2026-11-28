import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { TaskChecklist, type TaskStep } from "./TaskChecklist";
import { taskPacing, useTaskPacing } from "./useTaskPacing";

const STEPS: TaskStep[] = [
  { id: "a", label: "First thing" },
  { id: "b", label: "Second thing", result: "warn" },
  { id: "c", label: "Third thing", result: "problem" },
  { id: "d", label: "Fourth thing" },
];

const states = () => screen.getAllByRole("listitem").map((li) => li.getAttribute("data-state"));

afterEach(cleanup);

describe("TaskChecklist", () => {
  it("lists the tasks in order with the running one spinning", () => {
    render(<TaskChecklist steps={STEPS} current={1} ariaLabel="Progress" />);
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["First thing", "Second thing", "Third thing", "Fourth thing"]);
    expect(states()).toEqual(["done", "active", "pending", "pending"]);
    expect(screen.getByRole("region", { name: "Progress" })).toBeInTheDocument();
  });

  it("marks a task that found something with a warning or a problem, and says so to screen readers", () => {
    render(<TaskChecklist steps={STEPS} current={4} ariaLabel="Progress" />);
    expect(states()).toEqual(["done", "warn", "problem", "done"]);
    const items = screen.getAllByRole("listitem");
    expect(within(items[1]).getByText("Warning")).toBeInTheDocument();
    expect(within(items[2]).getByText("Problem")).toBeInTheDocument();
    expect(within(items[0]).queryByText("Warning")).toBeNull();
  });

  it("does not show the verdict of a task that has not finished", () => {
    render(<TaskChecklist steps={STEPS} current={1} ariaLabel="Progress" />);
    expect(states()[1]).toBe("active");
    expect(states()[2]).toBe("pending");
  });

  it("stops on the task that failed to run", () => {
    render(<TaskChecklist steps={STEPS} current={2} failedAt={2} ariaLabel="Progress" />);
    expect(states()).toEqual(["done", "warn", "problem", "pending"]);
  });

  it("shows the progress line only on request", () => {
    const { rerender } = render(<TaskChecklist steps={STEPS} current={1} ariaLabel="Progress" />);
    expect(screen.getByText("Step 2 of 4: Second thing")).toHaveClass("sr-only");
    rerender(<TaskChecklist steps={STEPS} current={1} showProgress ariaLabel="Progress" />);
    expect(screen.getByText("Step 2 of 4: Second thing")).not.toHaveClass("sr-only");
  });

  it("uses one column unless asked for two", () => {
    const { rerender } = render(<TaskChecklist steps={STEPS} current={0} ariaLabel="Progress" />);
    expect(screen.getByRole("list")).toHaveAttribute("data-columns", "1");
    rerender(<TaskChecklist steps={STEPS} current={0} columns={2} ariaLabel="Progress" />);
    expect(screen.getByRole("list")).toHaveAttribute("data-columns", "2");
  });
});

function Harness({ resolved, halted = false }: { resolved: boolean; halted?: boolean }) {
  const { index } = useTaskPacing({ total: 4, active: true, resolved, halted });
  const [steps] = useState(STEPS);
  return <TaskChecklist steps={steps} current={index} ariaLabel="Progress" />;
}

describe("useTaskPacing", () => {
  const original = { ...taskPacing };
  beforeEach(() => {
    vi.useFakeTimers();
    taskPacing.stepMs = 500;
    taskPacing.reducedStepMs = 100;
  });
  afterEach(() => {
    vi.useRealTimers();
    Object.assign(taskPacing, original);
    vi.unstubAllGlobals();
  });
  // In small steps, so React renders (and arms the next timer) between them.
  const tick = (ms: number) => {
    for (let spent = 0; spent < ms; spent += 1) act(() => void vi.advanceTimersByTime(1));
  };

  it("gives each task its minimum time and waits on the last one for the answer", () => {
    const { rerender } = render(<Harness resolved={false} />);
    expect(states()).toEqual(["active", "pending", "pending", "pending"]);
    tick(499);
    expect(states()[0]).toBe("active");
    tick(1);
    expect(states()).toEqual(["done", "active", "pending", "pending"]);
    tick(5000);
    expect(states()).toEqual(["done", "warn", "problem", "active"]);
    // The answer arrives: the last task finishes after its own minimum time.
    rerender(<Harness resolved />);
    tick(499);
    expect(states()[3]).toBe("active");
    tick(1);
    expect(states()).toEqual(["done", "warn", "problem", "done"]);
  });

  it("still takes the minimum time per task when the answer is already there", () => {
    render(<Harness resolved />);
    tick(1000);
    expect(states()).toEqual(["done", "warn", "active", "pending"]);
    tick(1000);
    expect(states().every((s) => s !== "pending" && s !== "active")).toBe(true);
  });

  it("stops where it is when the check could not run", () => {
    const { rerender } = render(<Harness resolved={false} />);
    tick(500);
    rerender(<Harness resolved={false} halted />);
    tick(5000);
    expect(states()).toEqual(["done", "active", "pending", "pending"]);
  });

  it("goes much faster with reduced motion", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} }));
    render(<Harness resolved />);
    tick(100);
    expect(states()[0]).toBe("done");
    tick(300);
    expect(states().every((s) => s !== "pending" && s !== "active")).toBe(true);
  });
});
