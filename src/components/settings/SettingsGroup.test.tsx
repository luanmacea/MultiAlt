import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsGroup, openSettingsGroup } from "./SettingsGroup";
import { SettingRow, SettingsPane } from "./settingsLayout";
import { collectSettingsEntries } from "./settingsSearch";

// Item 15 do lote de referência (06/12/2026): subgrupos que abrem e
// fecham sem tirar as linhas da tela (a busca lê as linhas montadas).

function Group({ open = true }: { open?: boolean }) {
  return (
    <div data-settings-pane="startup">
      <SettingsPane>
        <SettingsGroup id="startup-recovery" title="Recovery" defaultOpen={open}>
          <SettingRow label="Retry" description="Tries again" />
          <SettingRow label="Give up after" />
        </SettingsGroup>
      </SettingsPane>
    </div>
  );
}

describe("SettingsGroup", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(cleanup);

  it("renders_children_while_closed", () => {
    const { container } = render(<Group open={false} />);
    expect(container.querySelector(".set-row")).not.toBeNull();
    const body = container.querySelector(".set-group-body") as HTMLElement;
    expect(body).toHaveAttribute("hidden");
    expect(screen.getByRole("button", { name: /Recovery/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("2 options")).toBeInTheDocument();
  });

  it("toggle_flips_aria_expanded_and_persists", async () => {
    render(<Group />);
    const header = screen.getByRole("button", { name: /Recovery/ });
    expect(header).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(window.localStorage.getItem("ram_settings_groups")).toContain("startup-recovery");
    cleanup();
    render(<Group />);
    expect(screen.getByRole("button", { name: /Recovery/ })).toHaveAttribute("aria-expanded", "false");
  });

  it("blocked_storage_keeps_every_group_open", () => {
    window.localStorage.setItem("ram_settings_groups", "not json");
    render(<Group />);
    expect(screen.getByRole("button", { name: /Recovery/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("openSettingsGroup_opens_the_group_around_a_row", () => {
    const { container } = render(<Group open={false} />);
    const row = container.querySelector(".set-row") as HTMLElement;
    act(() => openSettingsGroup(container as HTMLElement, row));
    expect(container.querySelector(".set-group")).toHaveAttribute("data-open", "true");
    expect(container.querySelector(".set-group-body")).not.toHaveAttribute("hidden");
  });

  it("collectSettingsEntries_reads_rows_of_closed_groups", () => {
    const { container } = render(<Group open={false} />);
    const entries = collectSettingsEntries(container, (id) => id);
    expect(entries.map((e) => [e.label, e.group])).toEqual([
      ["Retry", "Recovery"],
      ["Give up after", "Recovery"],
    ]);
  });
});
