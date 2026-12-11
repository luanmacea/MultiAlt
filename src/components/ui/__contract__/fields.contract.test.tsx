import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";

vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());

import { FieldLayoutContext } from "../fieldLayout";
import { Toggle } from "../Toggle";
import { ToggleRow } from "../ToggleRow";
import { TextField } from "../TextField";
import { TextAreaField } from "../TextAreaField";
import { NumberField } from "../NumberField";
import { UtilInput } from "../UtilInput";
import { UtilButton } from "../UtilButton";
import { ColorRow } from "../ColorRow";

/**
 * Contract of the settings controls (B14 spec §3, §5–§8): names, roles,
 * keyboard, callbacks, and the two layouts (`inline` and `settings`) with the
 * classes index.css styles.
 */

afterEach(cleanup);

const cls = (el: Element) => el.className.split(/\s+/);
const Settings = ({ children }: { children: ReactNode }) => (
  <FieldLayoutContext.Provider value="settings">{children}</FieldLayoutContext.Provider>
);

describe("Toggle", () => {
  it("is a switch named by its label only, described by its description", () => {
    render(<Toggle checked={false} onChange={() => {}} label="Auto relaunch" description="Opens it again when it closes." />);
    const sw = screen.getByRole("switch", { name: "Auto relaunch" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(sw).toHaveAccessibleDescription("Opens it again when it closes.");
    expect(sw).toHaveAttribute("tabindex", "0");
    expect(sw).not.toHaveAttribute("aria-disabled");
  });

  it("has no description when none is given", () => {
    render(<Toggle checked onChange={() => {}} label="Plain" />);
    const sw = screen.getByRole("switch", { name: "Plain" });
    expect(sw).toHaveAttribute("aria-checked", "true");
    expect(sw).not.toHaveAttribute("aria-describedby");
  });

  it("click, Space and Enter report the flipped value; other keys do nothing", () => {
    const onChange = vi.fn();
    render(<Toggle checked={false} onChange={onChange} label="L" />);
    const sw = screen.getByRole("switch");
    fireEvent.click(sw);
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(fireEvent.keyDown(sw, { key: " " })).toBe(false);
    expect(fireEvent.keyDown(sw, { key: "Enter" })).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(3);
    fireEvent.keyDown(sw, { key: "a" });
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it("reports false when it was on", () => {
    const onChange = vi.fn();
    render(<Toggle checked onChange={onChange} label="L" />);
    fireEvent.click(screen.getByRole("switch"));
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("disabled: aria-disabled, out of the tab order, ignores click and keys", () => {
    const onChange = vi.fn();
    render(<Toggle checked={false} onChange={onChange} label="L" disabled />);
    const sw = screen.getByRole("switch");
    expect(sw).toHaveAttribute("aria-disabled", "true");
    expect(sw).toHaveAttribute("tabindex", "-1");
    fireEvent.click(sw);
    fireEvent.keyDown(sw, { key: " " });
    fireEvent.keyDown(sw, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("accepts a rich label", () => {
    render(
      <Toggle
        checked={false}
        onChange={() => {}}
        label={
          <>
            Turn on the Web Server <em>beta</em>
          </>
        }
      />,
    );
    expect(screen.getByRole("switch", { name: "Turn on the Web Server beta" })).toBeInTheDocument();
  });

  it("draws the visual switch with data-on, hidden from assistive tech", () => {
    const { rerender } = render(<Toggle checked={false} onChange={() => {}} label="L" />);
    const knob = screen.getByRole("switch").querySelector(".ui-switch") as HTMLElement;
    expect(knob).toHaveAttribute("aria-hidden", "true");
    expect(knob).toHaveAttribute("data-on", "false");
    rerender(<Toggle checked onChange={() => {}} label="L" />);
    expect(screen.getByRole("switch").querySelector(".ui-switch")).toHaveAttribute("data-on", "true");
  });

  it("proFeature shows the PRO badge without changing the switch's name", () => {
    render(<Toggle checked={false} onChange={() => {}} label="Auto reconnect" proFeature="session_history" />);
    const sw = screen.getByRole("switch", { name: "Auto reconnect" });
    expect(within(sw).getByTestId("pro-badge")).toHaveAttribute("data-pro-feature", "session_history");
  });

  it("inline layout: label in .ui-label, hint in .ui-hint", () => {
    render(<Toggle checked={false} onChange={() => {}} label="L" description="D" />);
    const sw = screen.getByRole("switch");
    expect(cls(within(sw).getByText("L"))).toContain("ui-label");
    expect(cls(within(sw).getByText("D"))).toContain("ui-hint");
  });

  it("settings layout: the whole .set-row.set-row-switch is the switch", () => {
    render(
      <Settings>
        <Toggle checked onChange={() => {}} label="L" description="D" />
      </Settings>,
    );
    const sw = screen.getByRole("switch", { name: "L" });
    expect(cls(sw)).toEqual(expect.arrayContaining(["set-row", "set-row-switch"]));
    expect(cls(within(sw).getByText("L"))).toContain("set-row-label");
    expect(cls(within(sw).getByText("D"))).toContain("set-row-hint");
    expect(sw.querySelector(".set-row-text")).not.toBeNull();
    expect(sw.querySelector(".ui-switch")).toHaveAttribute("data-on", "true");
    expect(sw).toHaveAccessibleDescription("D");
  });
});

describe("ToggleRow", () => {
  it("is a toggle button named by its label, with aria-pressed", () => {
    const onChange = vi.fn();
    render(<ToggleRow label="Light images" checked={false} onChange={onChange} />);
    const button = screen.getByRole("button", { name: "Light images" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(button).toHaveAttribute("type", "button");
    fireEvent.click(button);
    expect(onChange).toHaveBeenCalledWith(true);
    // The visible label sits next to the button.
    expect(cls(screen.getByText("Light images"))).toContain("ui-label");
    const knob = button.querySelector(".ui-switch") as HTMLElement;
    expect(knob).toHaveAttribute("data-on", "false");
    expect(knob).toHaveAttribute("aria-hidden", "true");
  });

  it("reports false when pressed", () => {
    const onChange = vi.fn();
    render(<ToggleRow label="X" checked onChange={onChange} />);
    const button = screen.getByRole("button", { name: "X" });
    expect(button).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button);
    expect(onChange).toHaveBeenCalledWith(false);
  });
});

describe("TextField", () => {
  it("is a text input named by its label that reports every change", async () => {
    const onChange = vi.fn();
    render(<TextField value="" onChange={onChange} label="Expected Title" placeholder="Roblox" />);
    const input = screen.getByRole("textbox", { name: "Expected Title" });
    expect(input).toHaveAttribute("type", "text");
    expect(input).toHaveAttribute("placeholder", "Roblox");
    await userEvent.type(input, "a");
    expect(onChange).toHaveBeenCalledWith("a");
  });

  it("drops the characters matched by pattern", () => {
    const onChange = vi.fn();
    render(<TextField value="" onChange={onChange} label="Password" pattern={/[^0-9a-zA-Z ]/g} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "ab-c!1 2" } });
    expect(onChange).toHaveBeenCalledWith("abc1 2");
  });

  it("disabled input does not take typing", async () => {
    const onChange = vi.fn();
    render(<TextField value="x" onChange={onChange} label="L" disabled />);
    const input = screen.getByRole("textbox", { name: "L" });
    expect(input).toBeDisabled();
    await userEvent.type(input, "y");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("inline layout: compact field, no description shown", () => {
    render(<TextField value="" onChange={() => {}} label="L" description="Hint text" />);
    expect(cls(screen.getByRole("textbox"))).toEqual(expect.arrayContaining(["ui-field", "ui-field-sm"]));
    expect(screen.queryByText("Hint text")).not.toBeInTheDocument();
  });

  it("settings layout: stacked row with label, hint and a wide field", () => {
    render(
      <Settings>
        <TextField value="" onChange={() => {}} label="Endpoint" description="Where it goes." disabled />
      </Settings>,
    );
    const input = screen.getByRole("textbox", { name: "Endpoint" });
    expect(cls(input)).toEqual(expect.arrayContaining(["ui-field", "set-row-input"]));
    const row = input.closest(".set-row") as HTMLElement;
    expect(cls(row)).toContain("set-row-stack");
    expect(row).toHaveAttribute("data-disabled");
    expect(cls(within(row).getByText("Endpoint"))).toContain("set-row-label");
    expect(cls(within(row).getByText("Where it goes."))).toContain("set-row-hint");
  });

  it("settings layout without disabled has no data-disabled", () => {
    render(
      <Settings>
        <TextField value="" onChange={() => {}} label="E" />
      </Settings>,
    );
    expect(screen.getByRole("textbox").closest(".set-row")).not.toHaveAttribute("data-disabled");
  });
});

describe("TextAreaField", () => {
  it("is a multi-line text box named by its label, 5 rows by default", () => {
    const onChange = vi.fn();
    render(<TextAreaField value="" onChange={onChange} label="Allowed FastFlags (JSON)" placeholder="{}" />);
    const area = screen.getByRole("textbox", { name: "Allowed FastFlags (JSON)" });
    expect(area.tagName).toBe("TEXTAREA");
    expect(area).toHaveAttribute("rows", "5");
    expect(area).toHaveAttribute("placeholder", "{}");
    expect(area).toHaveAttribute("spellcheck", "false");
    expect(area).not.toHaveAttribute("aria-invalid");
    fireEvent.change(area, { target: { value: '{"a":1}' } });
    expect(onChange).toHaveBeenCalledWith('{"a":1}');
  });

  it("rows, description and error", () => {
    render(<TextAreaField value="x" onChange={() => {}} label="L" rows={6} description="Only allowlisted keys." error="Invalid JSON" />);
    const area = screen.getByRole("textbox", { name: "L" });
    expect(area).toHaveAttribute("rows", "6");
    expect(area).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Invalid JSON")).toBeInTheDocument();
    expect(cls(screen.getByText("Only allowlisted keys."))).toContain("ui-hint");
  });

  it("disabled textarea does not take typing", async () => {
    const onChange = vi.fn();
    render(<TextAreaField value="" onChange={onChange} label="L" disabled />);
    await userEvent.type(screen.getByRole("textbox"), "z");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("settings layout: stacked row with code field", () => {
    render(
      <Settings>
        <TextAreaField value="" onChange={() => {}} label="Flags" description="Hint" disabled />
      </Settings>,
    );
    const area = screen.getByRole("textbox", { name: "Flags" });
    expect(cls(area)).toEqual(expect.arrayContaining(["ui-field", "set-row-input", "set-row-code"]));
    const row = area.closest(".set-row") as HTMLElement;
    expect(cls(row)).toContain("set-row-stack");
    expect(row).toHaveAttribute("data-disabled");
    expect(cls(within(row).getByText("Flags"))).toContain("set-row-label");
    expect(cls(within(row).getByText("Hint"))).toContain("set-row-hint");
  });
});

describe("NumberField", () => {
  it("is a numeric text field named by its label, with the unit next to it", () => {
    render(<NumberField value={8} onChange={() => {}} label="Delay between accounts" suffix="sec" description="Between accounts." />);
    const input = screen.getByRole("textbox", { name: "Delay between accounts" });
    expect(input).toHaveValue("8");
    expect(input).toHaveAttribute("inputmode", "numeric");
    expect(cls(input)).toEqual(expect.arrayContaining(["ui-field", "ui-field-sm", "ui-field-number"]));
    expect(screen.getByText("sec")).toBeInTheDocument();
    expect(cls(screen.getByText("Between accounts."))).toContain("ui-hint");
    // No stepper buttons on the settings field.
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("a fractional step makes it decimal and keeps the precision", () => {
    const onChange = vi.fn();
    render(<NumberField value={8} onChange={onChange} label="Delay" step={0.5} min={0} max={60} />);
    const input = screen.getByRole("textbox", { name: "Delay" });
    expect(input).toHaveAttribute("inputmode", "decimal");
    input.focus();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith(7.5);
  });

  it("clamps to min/max when committed", () => {
    function Controlled({ onChange }: { onChange: (v: number) => void }) {
      const [v, setV] = useState(10);
      return (
        <NumberField
          value={v}
          label="Port"
          min={1}
          max={65535}
          onChange={(n) => {
            onChange(n);
            setV(n);
          }}
        />
      );
    }
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    const input = screen.getByRole("textbox", { name: "Port" });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "99999" } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenLastCalledWith(65535);
    expect(input).toHaveValue("65535");
  });

  it("disabled field", () => {
    render(<NumberField value={3} onChange={() => {}} label="N" disabled />);
    expect(screen.getByRole("textbox", { name: "N" })).toBeDisabled();
  });

  it("proFeature shows the PRO badge next to the label", () => {
    render(<NumberField value={3} onChange={() => {}} label="Memory limit" proFeature="background_windows" />);
    expect(screen.getByTestId("pro-badge")).toHaveAttribute("data-pro-feature", "background_windows");
    expect(screen.getByRole("textbox", { name: "Memory limit" })).toBeInTheDocument();
  });

  it("settings layout: row with text column and control column", () => {
    render(
      <Settings>
        <NumberField value={5} onChange={() => {}} label="Interval" description="How often." suffix="min" disabled />
      </Settings>,
    );
    const input = screen.getByRole("textbox", { name: "Interval" });
    const row = input.closest(".set-row") as HTMLElement;
    expect(row).toHaveAttribute("data-disabled");
    expect(row.querySelector(".set-row-text")).not.toBeNull();
    expect(cls(within(row).getByText("Interval"))).toContain("set-row-label");
    expect(cls(within(row).getByText("How often."))).toContain("set-row-hint");
    const control = row.querySelector(".set-row-control") as HTMLElement;
    expect(control).toContainElement(input);
    expect(cls(within(control).getByText("min"))).toContain("set-row-unit");
  });
});

describe("UtilInput", () => {
  it("reports typed text, translated placeholder, no spellcheck or autocomplete", async () => {
    const onChange = vi.fn();
    render(<UtilInput value="" onChange={onChange} placeholder="Username" />);
    const input = screen.getByPlaceholderText("Username");
    expect(input).toHaveAttribute("spellcheck", "false");
    expect(input).toHaveAttribute("autocomplete", "off");
    expect(cls(input)).toEqual(expect.arrayContaining(["ui-field", "ui-field-sm"]));
    expect(cls(input)).not.toContain("masked-input");
    await userEvent.type(input, "b");
    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("ignores a change that would pass maxLength", () => {
    const onChange = vi.fn();
    render(<UtilInput value="1234" onChange={onChange} maxLength={4} placeholder="p" />);
    fireEvent.change(screen.getByPlaceholderText("p"), { target: { value: "12345" } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(screen.getByPlaceholderText("p"), { target: { value: "123" } });
    expect(onChange).toHaveBeenCalledWith("123");
  });

  it("type pin keeps digits only", () => {
    const onChange = vi.fn();
    render(<UtilInput value="" onChange={onChange} type="pin" placeholder="PIN" />);
    fireEvent.change(screen.getByPlaceholderText("PIN"), { target: { value: "1a2-3" } });
    expect(onChange).toHaveBeenCalledWith("123");
  });

  it("passes type through, masks on request and forwards key presses", () => {
    const onKeyDown = vi.fn();
    render(<UtilInput value="" onChange={() => {}} type="password" masked onKeyDown={onKeyDown} placeholder="pw" />);
    const input = screen.getByPlaceholderText("pw");
    expect(input).toHaveAttribute("type", "password");
    expect(cls(input)).toContain("masked-input");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });
});

describe("UtilButton", () => {
  it.each([
    [undefined, "ui-btn-secondary"],
    ["danger", "ui-btn-danger"],
    ["success", "ui-btn-success"],
  ] as const)("variant %s is a small %s button", (variant, klass) => {
    const onClick = vi.fn();
    render(
      <UtilButton onClick={onClick} variant={variant}>
        Unlock PIN
      </UtilButton>,
    );
    const button = screen.getByRole("button", { name: "Unlock PIN" });
    expect(cls(button)).toEqual(expect.arrayContaining(["ui-btn", "ui-btn-sm", klass]));
    expect(button).toHaveAttribute("type", "button");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("disabled does not call back", () => {
    const onClick = vi.fn();
    render(
      <UtilButton onClick={onClick} disabled>
        Go
      </UtilButton>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("ColorRow", () => {
  it("has a color picker named by the label and a text field named '<label> (hex)'", () => {
    const onChange = vi.fn();
    render(<ColorRow label="Background" value="#123456" onChange={onChange} />);
    const picker = screen.getByLabelText("Background") as HTMLInputElement;
    expect(picker).toHaveAttribute("type", "color");
    expect(picker.value).toBe("#123456");
    const text = screen.getByRole("textbox", { name: "Background (hex)" });
    expect(text).toHaveValue("#123456");
    expect(text).toHaveAttribute("spellcheck", "false");
    fireEvent.change(text, { target: { value: "#fff" } });
    expect(onChange).toHaveBeenLastCalledWith("#fff");
    fireEvent.input(picker, { target: { value: "#abcdef" } });
    expect(onChange).toHaveBeenLastCalledWith("#abcdef");
  });

  it.each([
    ["#abc", "#aabbcc"],
    ["#ABCDEF", "#ABCDEF"],
    ["rgb(1, 2, 3)", "#000000"],
    ["nonsense", "#000000"],
  ])("the picker gets %s as %s (it only takes #rrggbb)", (value, picker) => {
    render(<ColorRow label="C" value={value} onChange={() => {}} />);
    expect((screen.getByLabelText("C") as HTMLInputElement).getAttribute("value") ?? (screen.getByLabelText("C") as HTMLInputElement).value).toBe(picker);
    expect(screen.getByRole("textbox", { name: "C (hex)" })).toHaveValue(value);
  });

  it("the swatch shows the colour when it is hex or rgb(), and nothing otherwise", () => {
    const { rerender } = render(<ColorRow label="C" value="#ff0000" onChange={() => {}} />);
    const swatch = () => (screen.getByLabelText("C") as HTMLElement).parentElement as HTMLElement;
    expect(swatch().style.background).not.toBe("transparent");
    expect(swatch().style.background).not.toBe("");
    rerender(<ColorRow label="C" value="var(--x)" onChange={() => {}} />);
    expect(swatch().style.background).toBe("transparent");
  });
});
