/**
 * B15 contract: `ScriptUiRenderer`, the UI a script draws with `ram.ui.set`
 * (docs/gpl-rewrite/specs/B15-app-shell.md §7). Each element type, its value
 * rules, and the events/state updates sent back.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ScriptUiRenderer } from "../ScriptUiRenderer";
import type { ScriptUiElement } from "../../../scripting/types";

afterEach(cleanup);

function draw(elements: ScriptUiElement[]) {
  const onEvent = vi.fn();
  const onStateChange = vi.fn();
  const view = render(<ScriptUiRenderer scriptId="s1" elements={elements} onEvent={onEvent} onStateChange={onStateChange} />);
  return { onEvent, onStateChange, ...view };
}

describe("ScriptUiRenderer", () => {
  it("says there is no UI yet when the list is empty", () => {
    draw([]);
    expect(screen.getByText("No custom UI yet")).toBeInTheDocument();
  });

  it("a button sends a click event and nothing else", async () => {
    const { onEvent, onStateChange } = draw([{ id: "go", type: "button", text: "Go now" }]);
    await userEvent.click(screen.getByRole("button", { name: "Go now" }));
    expect(onEvent).toHaveBeenCalledWith("s1", { id: "go", action: "click" });
    expect(onStateChange).not.toHaveBeenCalled();
  });

  it("button caption falls back from text to label to id", () => {
    draw([
      { id: "a", type: "button", label: "Label A" },
      { id: "b", type: "button" },
    ]);
    expect(screen.getByRole("button", { name: "Label A" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "b" })).toBeInTheDocument();
  });

  it("a disabled button does not fire", async () => {
    const { onEvent } = draw([{ id: "go", type: "button", text: "Go", disabled: true }]);
    expect(screen.getByRole("button", { name: "Go" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(onEvent).not.toHaveBeenCalled();
  });

  it("a text field shows a string value, and each edit updates the state and sends change", () => {
    const elements: ScriptUiElement[] = [
      { id: "name", type: "text", label: "Name", value: "ann", placeholder: "who?" },
      { id: "other", type: "badge", text: "keep" },
    ];
    const { onEvent, onStateChange } = draw(elements);
    const field = screen.getByLabelText("Name") as HTMLInputElement;
    expect(field.value).toBe("ann");
    expect(field.placeholder).toBe("who?");
    fireEvent.change(field, { target: { value: "bob" } });
    expect(onStateChange).toHaveBeenCalledWith([{ ...elements[0], value: "bob" }, elements[1]]);
    expect(onEvent).toHaveBeenCalledWith("s1", { id: "name", action: "change", value: "bob" });
  });

  it("a non-string value shows as an empty text field", () => {
    draw([{ id: "t", type: "text", label: "T", value: 5 }]);
    expect((screen.getByLabelText("T") as HTMLInputElement).value).toBe("");
  });

  it("a textarea defaults to 3 rows and sends change", () => {
    const { onEvent } = draw([{ id: "notes", type: "textarea", label: "Notes", value: "x" }]);
    const area = screen.getByLabelText("Notes") as HTMLTextAreaElement;
    expect(area.tagName).toBe("TEXTAREA");
    expect(area.getAttribute("rows")).toBe("3");
    fireEvent.change(area, { target: { value: "y" } });
    expect(onEvent).toHaveBeenCalledWith("s1", { id: "notes", action: "change", value: "y" });
  });

  it("a number field parses the value, keeps min/max/step and sends numbers", () => {
    const { onEvent } = draw([{ id: "n", type: "number", label: "Count", value: "7", min: 1, max: 9 }]);
    const field = screen.getByLabelText("Count") as HTMLInputElement;
    expect(field.type).toBe("number");
    expect(field.value).toBe("7");
    expect(field.min).toBe("1");
    expect(field.max).toBe("9");
    expect(field.step).toBe("1");
    fireEvent.change(field, { target: { value: "4.5" } });
    expect(onEvent).toHaveBeenLastCalledWith("s1", { id: "n", action: "change", value: 4.5 });
    fireEvent.change(field, { target: { value: "" } });
    expect(onEvent).toHaveBeenLastCalledWith("s1", { id: "n", action: "change", value: 0 });
  });

  it("a number field shows 0 for an unreadable value", () => {
    draw([{ id: "n", type: "number", label: "Count", value: "abc" }]);
    expect((screen.getByLabelText("Count") as HTMLInputElement).value).toBe("0");
  });

  it("a toggle is a checkbox that sends booleans", async () => {
    const { onEvent } = draw([{ id: "on", type: "toggle", label: "Enabled", value: false }]);
    const box = screen.getByRole("checkbox", { name: "Enabled" });
    expect(box).not.toBeChecked();
    await userEvent.click(box);
    expect(onEvent).toHaveBeenCalledWith("s1", { id: "on", action: "change", value: true });
  });

  it("a select lists its options and sends the chosen value", () => {
    const { onEvent } = draw([
      {
        id: "mode",
        type: "select",
        label: "Mode",
        value: "b",
        options: [
          { label: "Alpha", value: "a" },
          { label: "Beta", value: "b" },
        ],
      },
    ]);
    const select = screen.getByLabelText("Mode") as HTMLSelectElement;
    expect(select.value).toBe("b");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Alpha", "Beta"]);
    fireEvent.change(select, { target: { value: "a" } });
    expect(onEvent).toHaveBeenCalledWith("s1", { id: "mode", action: "change", value: "a" });
  });

  it("a badge shows text, then label, then id", () => {
    draw([
      { id: "b1", type: "badge", text: "Ready" },
      { id: "b2", type: "badge", label: "Lbl" },
      { id: "b3", type: "badge" },
    ]);
    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(screen.getByText("Lbl")).toBeInTheDocument();
    expect(screen.getByText("b3")).toBeInTheDocument();
  });

  it("a divider is a separator", () => {
    draw([{ id: "d", type: "divider" }]);
    expect(screen.getByRole("separator")).toBeInTheDocument();
  });

  it("an unknown type says it is unsupported", () => {
    draw([{ id: "x", type: "chart" as never }]);
    expect(screen.getByText("Unsupported element: chart")).toBeInTheDocument();
  });

  it("applies the requested width", () => {
    draw([{ id: "go", type: "button", text: "Go", width: 120 }]);
    expect(screen.getByRole("button", { name: "Go" })).toHaveStyle({ width: "120px" });
  });
});
