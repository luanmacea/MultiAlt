import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";

import { NumericInput } from "../NumericInput";
import { useEscapeStack } from "../../../hooks/useEscapeStack";

/**
 * Contract of NumericInput (B14 spec §5): a text field holding a draft, the
 * number reported live while typing (`onChange`) and confirmed on commit
 * (`onCommit`: blur, Enter, arrows, stepper).
 */

afterEach(cleanup);

const box = () => screen.getByRole("textbox") as HTMLInputElement;

/** Parent that stores every onChange, like most of the app does. */
function Controlled(props: {
  initial: number;
  onChange?: (v: number) => void;
  onCommit?: (v: number) => void;
  min?: number; max?: number;
  integer?: boolean;
  step?: number;
  showStepper?: boolean;
  disabled?: boolean;
}) {
  const { initial, onChange, ...rest } = props;
  const [value, setValue] = useState(initial);
  return (
    <NumericInput
      ariaLabel="Amount"
      value={value}
      onChange={(v) => {
        onChange?.(v);
        setValue(v);
      }}
      {...rest}
    />
  );
}

function typeDraft(text: string) {
  const input = box();
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text } });
}

describe("NumericInput — display", () => {
  it("is a text input named by ariaLabel", () => {
    render(<NumericInput value={3} onChange={() => {}} ariaLabel="Port" />);
    const input = screen.getByRole("textbox", { name: "Port" });
    expect(input).toHaveAttribute("type", "text");
    expect(input).toHaveValue("3");
  });

  it("integer fields round what they show; inputMode follows integer/decimal", () => {
    render(<NumericInput value={3.6} onChange={() => {}} />);
    expect(box()).toHaveValue("4");
    expect(box()).toHaveAttribute("inputmode", "numeric");
  });

  it("a fractional step shows up to its decimals without trailing zeros", () => {
    const { rerender } = render(<NumericInput value={1.5} onChange={() => {}} step={0.25} />);
    expect(box()).toHaveValue("1.5");
    expect(box()).toHaveAttribute("inputmode", "decimal");
    rerender(<NumericInput value={2} onChange={() => {}} step={0.25} />);
    expect(box()).toHaveValue("2");
  });

  it("understands exponent steps (1e-7 has 7 decimals)", () => {
    render(<NumericInput value={0.0000001} onChange={() => {}} step={1e-7} />);
    expect(box()).toHaveValue("0.0000001");
  });

  it("integer={false} with an integer step is decimal", () => {
    render(<NumericInput value={2} onChange={() => {}} step={1} integer={false} />);
    expect(box()).toHaveAttribute("inputmode", "decimal");
  });

  it("follows a new value from the parent while not being edited", () => {
    const { rerender } = render(<NumericInput value={1} onChange={() => {}} />);
    rerender(<NumericInput value={9} onChange={() => {}} />);
    expect(box()).toHaveValue("9");
  });

  it("does not overwrite the draft while it is being edited", () => {
    const { rerender } = render(<NumericInput value={1} onChange={() => {}} />);
    typeDraft("5");
    rerender(<NumericInput value={9} onChange={() => {}} />);
    expect(box()).toHaveValue("5");
  });

  it("wraps the input in containerClassName (default 'relative w-full') and puts className on the input", () => {
    const { container, rerender } = render(<NumericInput value={1} onChange={() => {}} className="ui-field" />);
    expect(container.firstElementChild).toHaveClass("relative", "w-full");
    expect(box()).toHaveClass("ui-field");
    rerender(<NumericInput value={1} onChange={() => {}} containerClassName="relative w-20" />);
    expect(container.firstElementChild?.className).toBe("relative w-20");
  });
});

describe("NumericInput — typing", () => {
  it("reports the parsed number live without committing", () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    render(<NumericInput value={0} onChange={onChange} onCommit={onCommit} min={0} max={100} />);
    typeDraft("42");
    expect(onChange).toHaveBeenLastCalledWith(42);
    expect(onCommit).not.toHaveBeenCalled();
    expect(box()).toHaveValue("42");
  });

  it("clamps and rounds what it reports while typing, but keeps the draft as typed", () => {
    const onChange = vi.fn();
    render(<NumericInput value={50} onChange={onChange} min={10} max={100} />);
    typeDraft("250");
    expect(onChange).toHaveBeenLastCalledWith(100);
    expect(box()).toHaveValue("250");
    typeDraft("2.6");
    expect(onChange).toHaveBeenLastCalledWith(10);
  });

  it("rounds to the step's decimals (it does not snap to multiples of the step)", () => {
    const onChange = vi.fn();
    render(<NumericInput value={0} onChange={onChange} step={0.5} />);
    typeDraft("1.26");
    expect(onChange).toHaveBeenLastCalledWith(1.3);
  });

  it("accepts a comma as the decimal separator", () => {
    const onChange = vi.fn();
    render(<NumericInput value={0} onChange={onChange} step={0.5} />);
    typeDraft("1,5");
    expect(onChange).toHaveBeenLastCalledWith(1.5);
  });

  it.each(["", "-", ".", "-.", "abc"])("an unfinished draft %j reports nothing", (draft) => {
    const onChange = vi.fn();
    render(<NumericInput value={7} onChange={onChange} />);
    typeDraft(draft);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("reads a leading number out of trailing garbage", () => {
    const onChange = vi.fn();
    render(<NumericInput value={0} onChange={onChange} />);
    typeDraft("12abc");
    expect(onChange).toHaveBeenLastCalledWith(12);
  });

  it("does not report the value it already has", () => {
    const onChange = vi.fn();
    render(<NumericInput value={7} onChange={onChange} />);
    typeDraft("7");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("NumericInput — commit", () => {
  it("blur commits the clamped value and reformats the field", () => {
    const onCommit = vi.fn();
    render(<Controlled initial={10} min={1} max={100} onCommit={onCommit} />);
    typeDraft("150");
    fireEvent.blur(box());
    expect(onCommit).toHaveBeenLastCalledWith(100);
    expect(box()).toHaveValue("100");
  });

  it("blur with an unreadable draft commits the current value and shows it again", () => {
    const onCommit = vi.fn();
    render(<Controlled initial={10} onCommit={onCommit} />);
    typeDraft("-");
    fireEvent.blur(box());
    expect(onCommit).toHaveBeenLastCalledWith(10);
    expect(box()).toHaveValue("10");
  });

  it("Enter commits the typed value and leaves the field", () => {
    const onCommit = vi.fn();
    render(<Controlled initial={10} onCommit={onCommit} />);
    box().focus();
    typeDraft("33");
    fireEvent.keyDown(box(), { key: "Enter" });
    // Exactly once: the blur that Enter causes does not commit again (D8).
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(33);
    expect(document.activeElement).not.toBe(box());
    expect(box()).toHaveValue("33");
  });

  it("Escape throws the draft away, shows the value again and does not commit the draft", () => {
    const onCommit = vi.fn();
    // Parent that only previews onChange (does not store it): the value stays 100.
    render(<NumericInput ariaLabel="Scale" value={100} onChange={() => {}} onCommit={onCommit} min={80} max={200} />);
    box().focus();
    typeDraft("200");
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(box()).toHaveValue("100");
    expect(onCommit).not.toHaveBeenCalledWith(200);
    expect(document.activeElement).not.toBe(box());
  });

  it("Escape in the field does not reach the dialog behind it", () => {
    const outer = vi.fn();
    function Behind() {
      useEscapeStack(true, outer);
      return <NumericInput value={1} onChange={() => {}} />;
    }
    render(<Behind />);
    box().focus();
    typeDraft("5");
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(outer).not.toHaveBeenCalled();
  });
});

describe("NumericInput — stepping", () => {
  it("ArrowUp/ArrowDown step from the current value, report and commit", () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    render(<Controlled initial={10} step={5} min={0} max={100} onChange={onChange} onCommit={onCommit} />);
    box().focus();
    expect(fireEvent.keyDown(box(), { key: "ArrowUp" })).toBe(false);
    expect(onChange).toHaveBeenLastCalledWith(15);
    expect(onCommit).toHaveBeenLastCalledWith(15);
    expect(box()).toHaveValue("15");
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith(5);
  });

  it("steps from the value, not from an unfinished draft", () => {
    const onChange = vi.fn();
    render(<NumericInput value={10} onChange={onChange} />);
    typeDraft("40");
    onChange.mockClear();
    fireEvent.keyDown(box(), { key: "ArrowUp" });
    expect(onChange).toHaveBeenLastCalledWith(11);
  });

  it("never steps past min or max", () => {
    const onChange = vi.fn();
    render(<NumericInput value={9} onChange={onChange} min={0} max={9} />);
    fireEvent.keyDown(box(), { key: "ArrowUp" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps a fractional step's precision", () => {
    const onChange = vi.fn();
    render(<NumericInput value={0.3} onChange={onChange} step={0.1} />);
    fireEvent.keyDown(box(), { key: "ArrowUp" });
    expect(onChange).toHaveBeenLastCalledWith(0.4);
  });

  it.each([0, -1, Number.NaN])("an invalid step %s counts as 1", (step) => {
    const onChange = vi.fn();
    render(<NumericInput value={4} onChange={onChange} step={step} />);
    fireEvent.keyDown(box(), { key: "ArrowUp" });
    expect(onChange).toHaveBeenLastCalledWith(5);
  });

  it("stepper buttons, with their labels, only when asked", () => {
    const onChange = vi.fn();
    render(<Controlled initial={1} min={0} max={9} onChange={onChange} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    cleanup();
    render(<Controlled initial={1} min={0} max={9} onChange={onChange} showStepper />);
    fireEvent.click(screen.getByRole("button", { name: "Increment" }));
    expect(onChange).toHaveBeenLastCalledWith(2);
    fireEvent.click(screen.getByRole("button", { name: "Decrement" }));
    expect(onChange).toHaveBeenLastCalledWith(1);
  });

  it("custom stepper labels", () => {
    render(<NumericInput value={1} onChange={() => {}} showStepper incrementLabel="More" decrementLabel="Less" />);
    expect(screen.getByRole("button", { name: "More" })).toHaveAttribute("type", "button");
    expect(screen.getByRole("button", { name: "Less" })).toBeInTheDocument();
  });

  it("disabled: input and stepper disabled, arrows do nothing", () => {
    const onChange = vi.fn();
    render(<NumericInput value={1} onChange={onChange} showStepper disabled />);
    expect(box()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Increment" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Decrement" })).toBeDisabled();
    fireEvent.keyDown(box(), { key: "ArrowUp" });
    expect(onChange).not.toHaveBeenCalled();
  });
});
