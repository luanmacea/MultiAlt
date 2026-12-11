import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());

import { FieldLayoutContext } from "../fieldLayout";
import { SectionLabel } from "../SectionLabel";
import { Divider } from "../Divider";
import { WarningBadge } from "../WarningBadge";
import { RestartBadge } from "../RestartBadge";

/** Contract of the labels and badges (B14 spec §11–§13). */

afterEach(cleanup);

const cls = (el: Element) => el.className.split(/\s+/);
const Settings = ({ children }: { children: ReactNode }) => (
  <FieldLayoutContext.Provider value="settings">{children}</FieldLayoutContext.Provider>
);

describe("SectionLabel", () => {
  it("inline: a small caption, not a heading; description and aside are not shown", () => {
    render(
      <SectionLabel description="More words" aside={<span>Takes effect at the next launch</span>}>
        Server
      </SectionLabel>,
    );
    expect(screen.getByText("Server")).toBeInTheDocument();
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.queryByText("More words")).not.toBeInTheDocument();
    expect(screen.queryByText("Takes effect at the next launch")).not.toBeInTheDocument();
  });

  it("inline with proFeature shows the PRO badge", () => {
    render(<SectionLabel proFeature="launch_presets">Presets</SectionLabel>);
    expect(screen.getByTestId("pro-badge")).toHaveAttribute("data-pro-feature", "launch_presets");
  });

  it("settings: an h3.set-heading with text, aside, hint and badge", () => {
    render(
      <Settings>
        <SectionLabel description="What this block does." aside={<span>Takes effect at the next launch</span>} proFeature="background_windows">
          Memory
        </SectionLabel>
      </Settings>,
    );
    const heading = screen.getByRole("heading", { level: 3 });
    expect(cls(heading)).toContain("set-heading");
    expect(cls(within(heading).getByText("Memory"))).toContain("set-heading-text");
    expect(within(heading).getByTestId("pro-badge")).toHaveAttribute("data-pro-feature", "background_windows");
    const aside = within(heading).getByText("Takes effect at the next launch").closest(".set-heading-aside");
    expect(aside).not.toBeNull();
    const hint = screen.getByText("What this block does.");
    expect(hint.tagName).toBe("P");
    expect(cls(hint)).toContain("set-heading-hint");
    expect(heading).not.toContainElement(hint);
  });

  it("settings without description renders no hint paragraph", () => {
    const { container } = render(
      <Settings>
        <SectionLabel>Plain</SectionLabel>
      </Settings>,
    );
    expect(container.querySelector(".set-heading-hint")).toBeNull();
    expect(container.querySelector(".set-heading-aside")).toBeNull();
  });
});

describe("Divider", () => {
  it("is a separator", () => {
    render(<Divider />);
    expect(screen.getByRole("separator")).toBeInTheDocument();
    expect(screen.getByRole("separator")).not.toHaveClass("set-divider");
  });

  it("in the settings layout uses .set-divider", () => {
    render(
      <Settings>
        <Divider />
      </Settings>,
    );
    expect(screen.getByRole("separator")).toHaveClass("set-divider");
  });
});

describe("badges", () => {
  it("WarningBadge is an amber chip with its text and a hidden icon", () => {
    render(<WarningBadge>your own risk</WarningBadge>);
    const chip = screen.getByText("your own risk");
    expect(cls(chip)).toEqual(expect.arrayContaining(["ui-chip", "ui-chip-warn"]));
    const icon = chip.querySelector("svg") as SVGElement;
    expect(icon).toHaveAttribute("aria-hidden", "true");
  });

  it("RestartBadge says 'restart required' in an accent chip", () => {
    render(<RestartBadge />);
    const chip = screen.getByText("restart required");
    expect(cls(chip)).toEqual(expect.arrayContaining(["ui-chip", "ui-chip-accent"]));
    expect(chip.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
});
