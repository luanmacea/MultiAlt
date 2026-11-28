import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RandomRange } from "./RandomRange";

afterEach(cleanup);

describe("RandomRange", () => {
  it("shows only the switch while it is off, and the maximum field once it is on", async () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <RandomRange enabled={false} onToggle={onToggle} ariaLabel="Rejoin every">
        <input aria-label="top" />
      </RandomRange>
    );
    const sw = screen.getByRole("switch", { name: "Random: Rejoin every" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByLabelText("top")).toBeNull();

    await userEvent.click(sw);
    expect(onToggle).toHaveBeenCalledWith(true);

    rerender(
      <RandomRange enabled onToggle={onToggle} ariaLabel="Rejoin every">
        <input aria-label="top" />
      </RandomRange>
    );
    expect(screen.getByRole("switch", { name: "Random: Rejoin every" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByLabelText("top")).toBeInTheDocument();
  });

  it("does not toggle while disabled", async () => {
    const onToggle = vi.fn();
    render(
      <RandomRange enabled={false} onToggle={onToggle} disabled ariaLabel="x">
        <span />
      </RandomRange>
    );
    await userEvent.click(screen.getByRole("switch"));
    expect(onToggle).not.toHaveBeenCalled();
  });
});
