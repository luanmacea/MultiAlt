import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());

const previewState = new Map<number, { mode: "live" | "frozen" | "hidden"; snapshot: string | null; minimized: boolean }>();
vi.mock("./useSessionPreview", () => ({
  useSessionPreview: () => previewState,
  SNAPSHOT_REFRESH_MS: 10_000,
  SNAPSHOT_MAX_WIDTH: 480,
  SCROLL_IDLE_MS: 150,
}));

import { SessionPreviewGrid } from "./SessionPreviewGrid";
import { makeAccount, setStore } from "../../../test-utils/renderWithStore";
import { resetTauriMocks } from "../../../test-utils/tauriMocks";

function renderGrid(view: "detailed" | "compact", open = [22, 11]) {
  const store = setStore({
    accounts: [
      makeAccount({ UserID: 11, Username: "alpha" }),
      makeAccount({ UserID: 22, Username: "bravo" }),
      makeAccount({ UserID: 33, Username: "charlie" }),
    ],
    launchedByProgram: new Set(open),
    clientUsage: new Map([[11, { cpuPercent: 12, ramMb: 900, uptimeSecs: 60 }]]),
  });
  render(<SessionPreviewGrid view={view} />);
  return store;
}

beforeEach(() => {
  resetTauriMocks();
  previewState.clear();
});
afterEach(cleanup);

describe("SessionPreviewGrid", () => {
  it("one cell per open account in list order", () => {
    renderGrid("detailed");
    const cells = screen.getAllByTestId(/^session-preview-cell-/);
    expect(cells.map((c) => c.getAttribute("data-testid"))).toEqual(["session-preview-cell-11", "session-preview-cell-22"]);
    expect(within(cells[0]).getByText("alpha")).toBeInTheDocument();
    expect(within(cells[0]).getByText(/CPU 12/)).toBeInTheDocument();
  });

  it("compact keeps game and usage in the tooltip", () => {
    renderGrid("compact");
    const cell = screen.getByTestId("session-preview-cell-11");
    expect(cell).toHaveAttribute("data-view", "compact");
    expect(within(cell).queryByText(/CPU 12/)).not.toBeInTheDocument();
    expect(within(cell).getByText("alpha")).toBeInTheDocument();
  });

  it("clicking the window area focuses that account", () => {
    const store = renderGrid("detailed");
    fireEvent.click(screen.getByRole("button", { name: "Show alpha's Roblox window" }));
    expect(store.focusRobloxClient).toHaveBeenCalledWith(11);
  });

  it("a frozen cell shows its snapshot", () => {
    previewState.set(11, { mode: "frozen", snapshot: "data:image/png;base64,AAAA", minimized: false });
    renderGrid("detailed");
    const frame = screen.getByTestId("session-preview-frame-11");
    expect(frame).toHaveAttribute("data-mode", "frozen");
    expect(frame.querySelector("img[data-snapshot]")).toHaveAttribute("src", "data:image/png;base64,AAAA");
  });

  it("a minimized account is greyed with Minimized in the centre, over its last snapshot", () => {
    previewState.set(11, { mode: "live", snapshot: "data:image/png;base64,BBBB", minimized: true });
    renderGrid("detailed");
    const frame = screen.getByTestId("session-preview-frame-11");
    expect(frame).toHaveAttribute("data-minimized", "true");
    const label = within(frame).getByText("Minimized");
    expect(label).toHaveAttribute("data-testid", "session-preview-minimized-11");
    expect(label.className).toContain("sp-minimized");
    expect(label.className).not.toContain("sp-tag");
    expect(frame.querySelector("img[data-snapshot]")).toHaveAttribute("src", "data:image/png;base64,BBBB");
  });

  it("an open account is not marked minimized", () => {
    previewState.set(11, { mode: "live", snapshot: null, minimized: false });
    renderGrid("detailed");
    const frame = screen.getByTestId("session-preview-frame-11");
    expect(frame).toHaveAttribute("data-minimized", "false");
    expect(within(frame).queryByText("Minimized")).toBeNull();
  });

  it("detailed footer has three lines: name and game, RAM and CPU, optimizations", () => {
    renderGrid("detailed");
    const cell = screen.getByTestId("session-preview-cell-11");
    const name = within(cell).getByTestId("sp-line-name");
    const usage = within(cell).getByTestId("sp-line-usage");
    const opt = within(cell).getByTestId("sp-line-optimizations");
    expect(within(name).getByText("alpha")).toBeInTheDocument();
    expect(within(usage).getByText(/RAM .*CPU 12/)).toBeInTheDocument();
    expect(within(opt).getByTestId("session-optimizations-11")).toHaveTextContent("No optimizations applied");
    expect(name.compareDocumentPosition(usage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(usage.compareDocumentPosition(opt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a client without a reading yet still shows the usage line, with dashes", () => {
    renderGrid("detailed");
    const usage = within(screen.getByTestId("session-preview-cell-22")).getByTestId("sp-line-usage");
    expect(usage).toHaveTextContent("RAM — · CPU —");
  });

  it("no snapshot shows the avatar", () => {
    renderGrid("detailed");
    const frame = screen.getByTestId("session-preview-frame-11");
    expect(frame.querySelector("img[data-snapshot]")).toBeNull();
    expect(frame.querySelector("[data-preview-avatar]")).not.toBeNull();
  });

  it("empty state when nothing is running", () => {
    renderGrid("detailed", []);
    expect(screen.getByText("No Roblox client is running. Accounts you launch show up here.")).toBeInTheDocument();
  });

  it("never transforms the window frame", () => {
    renderGrid("detailed");
    const frame = screen.getByTestId("session-preview-frame-11");
    expect(frame).toHaveAttribute("data-preview-frame");
    expect(frame.className).not.toMatch(/scale|translate|rotate|transform/);
  });
});
