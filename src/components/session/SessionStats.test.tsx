import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SessionStats, type SessionCounts } from "./SessionStats";

afterEach(cleanup);

const counts = (c: Partial<SessionCounts>): SessionCounts => ({ playing: 0, reconnecting: 0, notResponding: 0, dropped: 0, ...c });

describe("SessionStats", () => {
  /** Revisão de design (13/11/2026): "In game 3 · 3 playing" repetia o número do cabeçalho. */
  it("hides 'playing' when every client in the header is playing", () => {
    render(<SessionStats counts={counts({ playing: 3 })} filter={null} onFilter={vi.fn()} total={3} />);
    expect(screen.queryByText("3 playing")).not.toBeInTheDocument();
  });

  it("shows 'playing' when only part of the clients are playing", () => {
    render(<SessionStats counts={counts({ playing: 2, reconnecting: 1 })} filter={null} onFilter={vi.fn()} total={3} />);
    expect(screen.getByText("2 playing")).toBeInTheDocument();
    expect(screen.getByText("1 reconnecting")).toBeInTheDocument();
  });

  it("keeps the 'playing' filter visible while it is active", () => {
    render(<SessionStats counts={counts({ playing: 3 })} filter="playing" onFilter={vi.fn()} total={3} />);
    expect(screen.getByRole("button", { name: "3 playing" })).toHaveAttribute("aria-pressed", "true");
  });
});
