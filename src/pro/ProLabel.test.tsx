import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ProLabel } from "./ProLabel";
import { ProBadge } from "./ProBadge";
import { Toggle } from "../components/ui/Toggle";
import { NumberField } from "../components/ui/NumberField";
import { SectionLabel } from "../components/ui/SectionLabel";
import { SettingRow, SettingsPane } from "../components/settings/settingsLayout";
import { DialogSection } from "../components/ui/Dialog";
import { PageShell } from "../components/pages/PageShell";

afterEach(cleanup);

/** O selo da função, e só dela. */
const badgeOf = (code: string) => document.querySelector(`[data-testid="pro-badge"][data-pro-feature="${code}"]`);

describe("PRO tag helpers (PRO build)", () => {
  it("ProBadge records which feature it belongs to", () => {
    render(<ProBadge feature="live" />);
    expect(badgeOf("live")).toBeInTheDocument();
  });

  it("ProLabel puts the badge next to the name", () => {
    render(<ProLabel code="cpu_control">CPU control</ProLabel>);
    expect(screen.getByText("CPU control")).toBeInTheDocument();
    expect(badgeOf("cpu_control")).toBeInTheDocument();
  });

  it("Toggle with proFeature shows the badge but keeps it out of the switch name", () => {
    render(
      <SettingsPane>
        <Toggle checked={false} onChange={() => {}} label="Reconnect accounts" proFeature="auto_reconnect" />
      </SettingsPane>
    );
    expect(badgeOf("auto_reconnect")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Reconnect accounts" })).toBeInTheDocument();
  });

  it("Toggle without proFeature has no badge", () => {
    render(<Toggle checked={false} onChange={() => {}} label="Plain option" />);
    expect(document.querySelector('[data-testid="pro-badge"]')).toBeNull();
  });

  it("NumberField, SettingRow, SectionLabel and DialogSection take the badge too", () => {
    render(
      <SettingsPane>
        <SectionLabel proFeature="overlay">Overlay</SectionLabel>
        <NumberField value={0} onChange={() => {}} label="Memory limit per client" proFeature="memory_limit" />
        <SettingRow label="Shortcut" proFeature="hide_from_capture" />
        <DialogSection title="Copy avatar" proFeature="avatars">
          x
        </DialogSection>
      </SettingsPane>
    );
    for (const code of ["overlay", "memory_limit", "hide_from_capture", "avatars"]) {
      expect(badgeOf(code), code).toBeInTheDocument();
    }
  });

  it("PageShell with proFeature badges the page title without renaming the region", () => {
    render(
      <PageShell title="Live" proFeature="live" onLeave={() => {}}>
        body
      </PageShell>
    );
    expect(badgeOf("live")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Live" })).toBeInTheDocument();
  });
});
