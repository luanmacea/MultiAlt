import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { ProPage } from "./ProPage";

afterEach(cleanup);

const Real = ({ active }: { active: boolean; onLeave: () => void }) =>
  active ? <div data-testid="real-page">the real page</div> : null;

describe("ProPage", () => {
  it("renders the real page in the PRO build", () => {
    render(<ProPage Page={Real} feature="live" active onLeave={vi.fn()} />);
    expect(screen.getByTestId("real-page")).toBeInTheDocument();
    expect(screen.queryByTestId("pro-locked-live")).toBeNull();
  });

  it("renders the locked page in the free build, where there is no real page", () => {
    for (const feature of ["live", "avatars", "discord_webhook", "groups"] as const) {
      const { unmount } = render(<ProPage Page={null} feature={feature} active onLeave={vi.fn()} />);
      expect(screen.getByTestId(`pro-locked-${feature}`)).toBeInTheDocument();
      expect(screen.queryByTestId("real-page")).toBeNull();
      unmount();
    }
  });

  it("renders nothing for a locked page that is not the active one", () => {
    render(<ProPage Page={null} feature="live" active={false} onLeave={vi.fn()} />);
    expect(screen.queryByTestId("pro-locked-live")).toBeNull();
  });
});
