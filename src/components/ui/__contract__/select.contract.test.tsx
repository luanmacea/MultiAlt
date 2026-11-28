import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";

import { Select } from "../Select";
import { useEscapeStack } from "../../../hooks/useEscapeStack";

/**
 * Contract of Select (B14 spec §4): a button that looks like a field and a
 * list of option buttons right under it. Not a native <select>, not a combobox.
 */

afterEach(cleanup);

const OPTIONS = [
  { value: "low", label: "Low" },
  { value: "high", label: "High" },
  { value: "pro", label: "Ultra", disabled: true },
];

function Controlled({ onChange = vi.fn(), disabled = false }: { onChange?: (v: string) => void; disabled?: boolean }) {
  const [value, setValue] = useState("low");
  return (
    <Select
      ariaLabel="Quality"
      value={value}
      options={OPTIONS}
      className="extra-root"
      disabled={disabled}
      onChange={(v) => {
        onChange(v);
        setValue(v);
      }}
    />
  );
}

const trigger = () => screen.getByRole("button", { name: "Quality" });
const popover = () => document.querySelector(".ui-popover") as HTMLElement | null;

describe("Select", () => {
  it("is a button named by ariaLabel that shows the current option's label", () => {
    render(<Controlled />);
    expect(trigger()).toHaveTextContent("Low");
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(trigger()).toHaveAttribute("type", "button");
    expect(trigger().className.split(/\s+/)).toEqual(expect.arrayContaining(["ui-field", "ui-field-sm"]));
  });

  it("shows the raw value when no option matches", () => {
    render(<Select value="custom" options={OPTIONS} onChange={() => {}} ariaLabel="Q" />);
    expect(screen.getByRole("button", { name: "Q" })).toHaveTextContent("custom");
  });

  it("has no name of its own without ariaLabel (the text is the current option)", () => {
    render(<Select value="low" options={OPTIONS} onChange={() => {}} />);
    const button = screen.getByRole("button");
    expect(button).not.toHaveAttribute("aria-label");
    expect(button).toHaveTextContent("Low");
  });

  it("opens a list of option buttons under the trigger, inside the same root", () => {
    const { container } = render(<Controlled />);
    expect(popover()).toBeNull();
    fireEvent.click(trigger());
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    const list = popover() as HTMLElement;
    expect(list).not.toBeNull();
    expect(container).toContainElement(list);
    const root = container.firstElementChild as HTMLElement;
    expect(root.className.split(/\s+/)).toContain("extra-root");
    expect(root).toContainElement(list);
    const options = within(list).getAllByRole("button");
    expect(options.map((o) => o.textContent)).toEqual(["Low", "High", "Ultra"]);
    for (const o of options) expect(o.className.split(/\s+/)).toContain("ui-menu-item");
  });

  it("marks the current option with aria-current and nothing else", () => {
    render(<Controlled />);
    fireEvent.click(trigger());
    const list = popover() as HTMLElement;
    expect(within(list).getByRole("button", { name: "Low" })).toHaveAttribute("aria-current", "true");
    expect(within(list).getByRole("button", { name: "High" })).not.toHaveAttribute("aria-current");
  });

  it("picking an option reports its value and closes the list", () => {
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    fireEvent.click(trigger());
    fireEvent.click(within(popover() as HTMLElement).getByRole("button", { name: "High" }));
    expect(onChange).toHaveBeenCalledWith("high");
    expect(popover()).toBeNull();
    expect(trigger()).toHaveTextContent("High");
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
  });

  it("picking the current option still reports it", () => {
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    fireEvent.click(trigger());
    fireEvent.click(within(popover() as HTMLElement).getByRole("button", { name: "Low" }));
    expect(onChange).toHaveBeenCalledWith("low");
  });

  it("a disabled option is shown but cannot be picked", () => {
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    fireEvent.click(trigger());
    const ultra = within(popover() as HTMLElement).getByRole("button", { name: "Ultra" });
    expect(ultra).toBeDisabled();
    fireEvent.click(ultra);
    expect(onChange).not.toHaveBeenCalled();
    expect(popover()).not.toBeNull();
  });

  it("clicking the trigger again closes the list", () => {
    render(<Controlled />);
    fireEvent.click(trigger());
    fireEvent.click(trigger());
    expect(popover()).toBeNull();
  });

  it("a press outside closes without a change; a press inside does not", () => {
    const onChange = vi.fn();
    render(
      <>
        <Controlled onChange={onChange} />
        <p>elsewhere</p>
      </>,
    );
    fireEvent.click(trigger());
    fireEvent.mouseDown(within(popover() as HTMLElement).getByRole("button", { name: "High" }));
    expect(popover()).not.toBeNull();
    fireEvent.mouseDown(screen.getByText("elsewhere"));
    expect(popover()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("Escape closes only the list, not the dialog behind it", () => {
    const outer = vi.fn();
    function Behind() {
      useEscapeStack(true, outer);
      return <Controlled />;
    }
    render(<Behind />);
    fireEvent.click(trigger());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(popover()).toBeNull();
    expect(outer).not.toHaveBeenCalled();
    // With the list closed the next Escape reaches the dialog.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it("a closed Select does not take the Escape", () => {
    const outer = vi.fn();
    function Behind() {
      useEscapeStack(true, outer);
      return <Controlled />;
    }
    render(<Behind />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it("disabled: the trigger is disabled and no list opens", () => {
    render(<Controlled disabled />);
    expect(trigger()).toBeDisabled();
    fireEvent.click(trigger());
    expect(popover()).toBeNull();
  });
});
