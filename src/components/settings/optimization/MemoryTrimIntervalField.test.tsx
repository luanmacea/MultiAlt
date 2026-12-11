import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { MemoryTrimIntervalField, trimEveryFromRaw } from "./MemoryTrimIntervalField";

afterEach(cleanup);

/**
 * Corte agendado (lote de referência, item 11): o intervalo fica ao
 * lado do teto de memória e só vale com ele ligado. O mesmo arredondamento do
 * backend (`parse_trim_every`, memory_ceiling.rs).
 */
describe("MemoryTrimIntervalField", () => {
  it("shows 30 when nothing was saved", () => {
    render(<MemoryTrimIntervalField raw="" onChange={vi.fn()} disabled={false} />);
    expect(screen.getByRole("textbox", { name: "Trim memory every" })).toHaveValue("30");
  });

  it("typing 0.5 saves 1 (the minimum)", () => {
    const onChange = vi.fn();
    render(<MemoryTrimIntervalField raw="30" onChange={onChange} disabled={false} />);
    const input = screen.getByRole("textbox", { name: "Trim memory every" });
    fireEvent.change(input, { target: { value: "0.5" } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenLastCalledWith("1");
  });

  it("is off with a hint while the memory limit is off", () => {
    render(<MemoryTrimIntervalField raw="" onChange={vi.fn()} disabled />);
    expect(screen.getByRole("textbox", { name: "Trim memory every" })).toBeDisabled();
    expect(screen.getByText("Turn on the memory limit to trim on a schedule.")).toBeInTheDocument();
  });

  it("0 shows Off", () => {
    render(<MemoryTrimIntervalField raw="0" onChange={vi.fn()} disabled={false} />);
    expect(screen.getByText("Off")).toBeInTheDocument();
  });

  it("reads the saved value like the backend does", () => {
    expect(trimEveryFromRaw("")).toBe(30);
    expect(trimEveryFromRaw("abc")).toBe(30);
    expect(trimEveryFromRaw("0")).toBe(0);
    expect(trimEveryFromRaw("0.5")).toBe(1);
    expect(trimEveryFromRaw("5000")).toBe(1440);
    expect(trimEveryFromRaw(" 15 ")).toBe(15);
  });
});
