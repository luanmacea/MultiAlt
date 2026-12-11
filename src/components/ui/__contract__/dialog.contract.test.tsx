import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";

vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());

import { Dialog, DialogSection } from "../Dialog";

/**
 * Contract of the Dialog frame (batch B14, docs/gpl-rewrite/specs/B14-ui-components.md §2).
 * Black-box: roles, names, the CSS hooks index.css styles, callbacks and focus.
 */

afterEach(cleanup);

const panel = () => screen.getByRole("dialog");
const backdropOf = (el: HTMLElement) => el.parentElement as HTMLElement;
const classes = (el: Element) => el.className.split(/\s+/);

describe("Dialog — structure and naming", () => {
  it("is a modal dialog named by its title, shown as a level-2 heading", () => {
    render(<Dialog title="Add Account">body</Dialog>);
    const dialog = screen.getByRole("dialog", { name: "Add Account" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByRole("heading", { level: 2, name: "Add Account" })).toBeInTheDocument();
    expect(dialog).toHaveTextContent("body");
  });

  it("sits directly on the shared backdrop layer", () => {
    render(<Dialog title="T">x</Dialog>);
    const backdrop = backdropOf(panel());
    expect(classes(backdrop)).toContain("modal-layer");
    expect(classes(panel())).toEqual(expect.arrayContaining(["dlg-panel", "dlg-md", "theme-modal-scope"]));
  });

  it.each(["sm", "md", "lg", "xl", "2xl"] as const)("size %s maps to the dlg-%s class", (size) => {
    render(
      <Dialog title="T" size={size}>
        x
      </Dialog>,
    );
    expect(classes(panel())).toContain(`dlg-${size}`);
  });

  it.each([
    [undefined, "z-50"],
    ["dialog", "z-50"],
    ["raised", "z-[80]"],
    ["prompt", "z-[100]"],
  ] as const)("layer %s stacks the backdrop at %s", (layer, z) => {
    render(
      <Dialog title="T" layer={layer}>
        x
      </Dialog>,
    );
    expect(classes(backdropOf(panel()))).toContain(z);
  });

  it.each([440, 600, 640] as const)("maxHeight %s caps the panel at min(Npx, --modal-max-h)", (h) => {
    render(
      <Dialog title="T" maxHeight={h}>
        x
      </Dialog>,
    );
    const styling = `${panel().className} ${panel().getAttribute("style") ?? ""}`;
    expect(styling).toContain(`${h}px`);
    expect(styling).toContain("--modal-max-h");
    expect(styling).not.toMatch(/100vh/);
  });

  it("without a title has no header at all, takes its name from ariaLabel and offers no Close button", () => {
    const onClose = vi.fn();
    render(
      <Dialog ariaLabel="Are you sure?" onClose={onClose}>
        body
      </Dialog>,
    );
    expect(screen.getByRole("dialog", { name: "Are you sure?" })).toBeInTheDocument();
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
  });

  it("with a title ignores ariaLabel for the name", () => {
    render(
      <Dialog title="Real title" ariaLabel="Other">
        x
      </Dialog>,
    );
    expect(screen.getByRole("dialog", { name: "Real title" })).toBeInTheDocument();
    expect(panel()).not.toHaveAttribute("aria-label");
  });

  it("can be an alertdialog described by another element", () => {
    render(
      <Dialog title="Reset" role="alertdialog" describedBy="sum">
        <p id="sum">Everything goes back to the defaults.</p>
      </Dialog>,
    );
    const dialog = screen.getByRole("alertdialog", { name: "Reset" });
    expect(dialog).toHaveAttribute("aria-describedby", "sum");
    expect(dialog).toHaveAccessibleDescription("Everything goes back to the defaults.");
  });

  it("puts icon, subtitle, header actions and the Close button in the header", () => {
    const onClose = vi.fn();
    render(
      <Dialog
        title="Update"
        icon={<svg data-testid="icon" />}
        subtitle="v1.2.3"
        headerActions={<button type="button">Help</button>}
        onClose={onClose}
      >
        x
      </Dialog>,
    );
    const header = panel().querySelector("header.dlg-header") as HTMLElement;
    expect(header).not.toBeNull();
    const icon = screen.getByTestId("icon").closest(".dlg-icon") as HTMLElement;
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(header.querySelector(".dlg-title")).toHaveTextContent("Update");
    expect(header.querySelector(".dlg-subtitle")).toHaveTextContent("v1.2.3");
    const actions = header.querySelector(".dlg-header-actions") as HTMLElement;
    const buttons = within(actions).getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Help", "Close"]);
  });

  it("the Close button is named and titled Close and calls onClose", () => {
    const onClose = vi.fn();
    render(
      <Dialog title="T" onClose={onClose}>
        x
      </Dialog>,
    );
    const close = screen.getByRole("button", { name: "Close" });
    expect(close).toHaveAttribute("title", "Close");
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("without onClose shows no Close button", () => {
    render(<Dialog title="Downloading">x</Dialog>);
    expect(screen.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
  });

  it("titleTone ok marks the title", () => {
    render(
      <Dialog title="Saved" titleTone="ok">
        x
      </Dialog>,
    );
    expect(screen.getByRole("heading", { name: "Saved" })).toHaveAttribute("data-tone", "ok");
  });

  it("renders toolbar, body and footer slots with their classes", () => {
    render(
      <Dialog
        title="T"
        toolbar={<span>tabs</span>}
        footer={<button type="button">Save</button>}
        footerStart={<span>progress</span>}
        bodyClassName="extra-body"
        className="extra-panel"
        testId="my-dialog"
      >
        content
      </Dialog>,
    );
    const p = screen.getByTestId("my-dialog");
    expect(p).toBe(panel());
    expect(classes(p)).toContain("extra-panel");
    expect(p.querySelector(".dlg-toolbar")).toHaveTextContent("tabs");
    const body = p.querySelector(".dlg-body") as HTMLElement;
    expect(classes(body)).toContain("extra-body");
    expect(body).toHaveTextContent("content");
    const footer = p.querySelector("footer.dlg-footer") as HTMLElement;
    expect(footer.querySelector(".dlg-footer-start")).toHaveTextContent("progress");
    expect(footer.querySelector(".dlg-footer-actions")).toHaveTextContent("Save");
  });

  it("has no footer and no toolbar when none is given, but always a body", () => {
    render(<Dialog title="T">only</Dialog>);
    expect(panel().querySelector("footer")).toBeNull();
    expect(panel().querySelector(".dlg-toolbar")).toBeNull();
    expect(panel().querySelector(".dlg-body")).toHaveTextContent("only");
  });

  it("footerStart alone still renders the footer", () => {
    render(
      <Dialog title="T" footerStart={<span>left</span>}>
        x
      </Dialog>,
    );
    const footer = panel().querySelector("footer.dlg-footer") as HTMLElement;
    expect(footer.querySelector(".dlg-footer-start")).toHaveTextContent("left");
    expect(footer.querySelector(".dlg-footer-actions")).toBeNull();
  });

  it("animates in, and out while closing", () => {
    const { rerender } = render(<Dialog title="T">x</Dialog>);
    expect(classes(backdropOf(panel()))).toContain("animate-fade-in");
    expect(classes(panel())).toContain("animate-scale-in");
    rerender(
      <Dialog title="T" closing>
        x
      </Dialog>,
    );
    expect(classes(backdropOf(panel()))).toContain("animate-fade-out");
    expect(classes(panel())).toContain("animate-scale-out");
  });
});

describe("Dialog — dismissal", () => {
  it("closes when the press starts and ends on the backdrop", () => {
    const onClose = vi.fn();
    render(
      <Dialog title="T" onClose={onClose}>
        x
      </Dialog>,
    );
    const backdrop = backdropOf(panel());
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not close when the press started inside the panel", () => {
    const onClose = vi.fn();
    render(
      <Dialog title="T" onClose={onClose}>
        <input aria-label="field" />
      </Dialog>,
    );
    const backdrop = backdropOf(panel());
    fireEvent.mouseDown(screen.getByRole("textbox"));
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not close on clicks inside the panel", () => {
    const onClose = vi.fn();
    render(
      <Dialog title="T" onClose={onClose}>
        <span>inside</span>
      </Dialog>,
    );
    const inside = screen.getByText("inside");
    fireEvent.mouseDown(inside);
    fireEvent.click(inside);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("without onClose the backdrop does nothing", () => {
    render(<Dialog title="T">x</Dialog>);
    const backdrop = backdropOf(panel());
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(panel()).toBeInTheDocument();
  });

  it("does not handle Escape by itself (the caller's useModalClose does)", () => {
    const onClose = vi.fn();
    render(
      <Dialog title="T" onClose={onClose}>
        x
      </Dialog>,
    );
    fireEvent.keyDown(panel(), { key: "Escape" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("Dialog — trapFocus", () => {
  function Opener({ trap = true, children }: { trap?: boolean; children?: React.ReactNode }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          open
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          outside-close
        </button>
        {open ? (
          <Dialog title="Trap" trapFocus={trap} footer={<button type="button" onClick={() => setOpen(false)}>Done</button>}>
            {children ?? (
              <>
                <button type="button">first</button>
                <button type="button" disabled>
                  disabled
                </button>
                <input aria-label="middle" />
              </>
            )}
          </Dialog>
        ) : null}
      </>
    );
  }

  it("moves focus into the panel on open (first focusable)", () => {
    render(<Opener />);
    const open = screen.getByRole("button", { name: "open" });
    open.focus();
    fireEvent.click(open);
    // The header Close button does not exist (no onClose), so the first focusable is "first".
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "first" }));
  });

  it("keeps a child that grabbed focus with autoFocus", () => {
    render(
      <Opener>
        <button type="button">first</button>
        <input aria-label="auto" autoFocus />
      </Opener>,
    );
    fireEvent.click(screen.getByRole("button", { name: "open" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "auto" }));
  });

  it("wraps Tab from the last focusable to the first and Shift+Tab back", () => {
    render(<Opener />);
    fireEvent.click(screen.getByRole("button", { name: "open" }));
    const dialog = screen.getByRole("dialog");
    const first = screen.getByRole("button", { name: "first" });
    const last = screen.getByRole("button", { name: "Done" });

    last.focus();
    const tabNotPrevented = fireEvent.keyDown(last, { key: "Tab" });
    expect(tabNotPrevented).toBe(false);
    expect(document.activeElement).toBe(first);

    const shiftNotPrevented = fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(shiftNotPrevented).toBe(false);
    expect(document.activeElement).toBe(last);

    // In the middle, Tab is left to the browser.
    const middle = screen.getByRole("textbox", { name: "middle" });
    middle.focus();
    expect(fireEvent.keyDown(middle, { key: "Tab" })).toBe(true);
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
  });

  it("with nothing focusable, focuses the panel and swallows Tab", () => {
    function Bare() {
      return (
        <Dialog ariaLabel="Busy" trapFocus>
          <p>working…</p>
        </Dialog>
      );
    }
    render(<Bare />);
    const dialog = screen.getByRole("dialog", { name: "Busy" });
    expect(document.activeElement).toBe(dialog);
    expect(fireEvent.keyDown(dialog, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(dialog);
  });

  it("gives focus back to the opener when it closes", () => {
    render(<Opener />);
    const open = screen.getByRole("button", { name: "open" });
    open.focus();
    fireEvent.click(open);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(open);
  });

  it("without trapFocus does not move focus nor trap Tab", () => {
    render(<Opener trap={false} />);
    const open = screen.getByRole("button", { name: "open" });
    open.focus();
    fireEvent.click(open);
    expect(document.activeElement).toBe(open);
    const last = screen.getByRole("button", { name: "Done" });
    last.focus();
    expect(fireEvent.keyDown(last, { key: "Tab" })).toBe(true);
  });
});

describe("DialogSection", () => {
  it("is a section with an h3 title", () => {
    render(
      <DialogSection title="Privacy">
        <p>rows</p>
      </DialogSection>,
    );
    const heading = screen.getByRole("heading", { level: 3, name: "Privacy" });
    expect(classes(heading)).toContain("dlg-section-title");
    const section = heading.closest("section") as HTMLElement;
    expect(classes(section)).toContain("dlg-section");
    expect(classes(section)).not.toContain("dlg-section-danger");
    expect(section).toHaveTextContent("rows");
  });

  it("danger adds the danger class", () => {
    render(
      <DialogSection title="Danger Zone" danger>
        x
      </DialogSection>,
    );
    const section = screen.getByRole("heading", { name: "Danger Zone" }).closest("section") as HTMLElement;
    expect(classes(section)).toEqual(expect.arrayContaining(["dlg-section", "dlg-section-danger"]));
  });

  it("proFeature puts the PRO badge next to the title", () => {
    render(
      <DialogSection title="Sessions" proFeature="session_history">
        x
      </DialogSection>,
    );
    const heading = screen.getByRole("heading", { level: 3 });
    expect(heading).toHaveTextContent("Sessions");
    expect(within(heading).getByTestId("pro-badge")).toHaveAttribute("data-pro-feature", "session_history");
  });
});
