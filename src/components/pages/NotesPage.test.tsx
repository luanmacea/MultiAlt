import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());

import { NotesPage } from "./NotesPage";
import { TRADE_TEMPLATE, type NotesView } from "../../notes/notes";
import { setStore } from "../../test-utils/renderWithStore";
import { resetTauriMocks, setInvokeHandler, type InvokeArgs } from "../../test-utils/tauriMocks";
import { confirmMock, promptAnswers, promptMock, resetPromptMocks } from "../../test-utils/promptMocks";

let view: NotesView;
let calls: { cmd: string; args: InvokeArgs }[];
let importResult: { name: string; text: string } | null;
let exportResult: string | null;

function installBackend() {
  setInvokeHandler((cmd, args) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case "notes_get":
        return view;
      case "notes_unlock":
        if (args?.pin === "9999") throw "Too many wrong PINs. Wait a moment and try again.";
        return args?.pin === "1234";
      case "notes_import_txt":
        return importResult;
      case "notes_export_txt":
        return exportResult;
      default:
        return undefined;
    }
  });
}

function renderPage() {
  const store = setStore();
  render(<NotesPage active onLeave={() => {}} />);
  return store;
}

const saves = () => calls.filter((c) => c.cmd === "notes_save");

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  calls = [];
  importResult = null;
  exportResult = null;
  view = {
    tabs: [{ id: "a", title: "Trades", text: "hello" }],
    active: "a",
    pinSet: false,
    locked: false,
  };
  installBackend();
});
afterEach(cleanup);

describe("NotesPage", () => {
  it("shows the saved tabs and the text of the open one", async () => {
    renderPage();
    expect(await screen.findByRole("tab", { name: "Trades" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("textbox", { name: "Note text" })).toHaveValue("hello");
  });

  it("saves what is typed after a short pause, through the backend", async () => {
    renderPage();
    const box = await screen.findByRole("textbox", { name: "Note text" });
    await userEvent.type(box, "!");
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect((saves()[0].args as { tabs: { text: string }[] }).tabs[0].text).toBe("hello!");
  });

  it("adds a tab and opens it", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "New note" }));
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("textbox", { name: "Note text" })).toHaveValue("");
  });

  it("fills the trade list template without replacing the text", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Trade list template" }));
    const value = (screen.getByRole("textbox", { name: "Note text" }) as HTMLTextAreaElement).value;
    expect(value.startsWith("hello")).toBe(true);
    expect(value.endsWith(TRADE_TEMPLATE)).toBe(true);
  });

  it("renames a tab", async () => {
    promptAnswers.prompt = "Wishlist";
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Rename" }));
    expect(promptMock).toHaveBeenCalled();
    expect(await screen.findByRole("tab", { name: "Wishlist" })).toBeInTheDocument();
  });

  it("asks before deleting a note that has text, and keeps it when refused", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Delete note" }));
    expect(confirmMock).toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Note text" })).toHaveValue("hello");
  });

  it("opens a .txt through the backend into a new tab", async () => {
    importResult = { name: "prices", text: "a: 5" };
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Open .txt" }));
    expect(await screen.findByRole("tab", { name: "prices" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("textbox", { name: "Note text" })).toHaveValue("a: 5");
  });

  it("does nothing when the open dialog is cancelled", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Open .txt" }));
    expect(screen.getAllByRole("tab")).toHaveLength(1);
  });

  it("saves the tab as .txt by asking the backend for the open tab", async () => {
    exportResult = "C:/x/Trades.txt";
    const store = renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Save as .txt" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "notes_export_txt")).toBe(true));
    expect(calls.find((c) => c.cmd === "notes_export_txt")?.args).toEqual({ tabId: "a" });
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Saved to C:/x/Trades.txt", "success"));
  });
});

describe("NotesPage PIN", () => {
  beforeEach(() => {
    view = {
      tabs: [{ id: "a", title: "Trades", text: "" }],
      active: "a",
      pinSet: true,
      locked: true,
    };
  });

  it("shows only the lock screen while locked, and says it is not encryption", async () => {
    renderPage();
    expect(await screen.findByText("Notes are locked")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Note text" })).not.toBeInTheDocument();
    expect(screen.getByText(/not encryption/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New note" })).not.toBeInTheDocument();
  });

  it("refuses a wrong PIN and stays locked", async () => {
    renderPage();
    await userEvent.type(await screen.findByLabelText("PIN"), "0000");
    await userEvent.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Wrong PIN");
    expect(screen.queryByRole("textbox", { name: "Note text" })).not.toBeInTheDocument();
  });

  it("says not to store passwords, both locked and open", async () => {
    renderPage();
    expect(await screen.findByText("Don't store passwords here.")).toBeInTheDocument();
    cleanup();
    view = { ...view, locked: false };
    renderPage();
    expect(await screen.findByText("Don't store passwords here.")).toBeInTheDocument();
  });

  it("shows the backend's wait after too many wrong PINs", async () => {
    renderPage();
    await userEvent.type(await screen.findByLabelText("PIN"), "9999");
    await userEvent.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many wrong PINs");
    expect(screen.queryByRole("textbox", { name: "Note text" })).not.toBeInTheDocument();
  });

  it("opens the notes with the right PIN", async () => {
    renderPage();
    await userEvent.type(await screen.findByLabelText("PIN"), "1234");
    view = { ...view, locked: false, tabs: [{ id: "a", title: "Trades", text: "secret" }] };
    await userEvent.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByRole("textbox", { name: "Note text" })).toHaveValue("secret");
    expect(screen.getByRole("button", { name: "Lock now" })).toBeInTheDocument();
  });

  it("never writes while locked", async () => {
    renderPage();
    await screen.findByText("Notes are locked");
    await new Promise((r) => setTimeout(r, 800));
    expect(saves()).toHaveLength(0);
  });

  it("sets a PIN only when both entries match", async () => {
    view = { ...view, pinSet: false, locked: false };
    renderPage();
    const set = await screen.findByRole("button", { name: "Set a PIN" });
    let n = 0;
    promptMock.mockImplementation(async () => (n++ === 0 ? "1234" : "9999"));
    await userEvent.click(set);
    await waitFor(() => expect(promptMock).toHaveBeenCalledTimes(2));
    expect(calls.some((c) => c.cmd === "notes_set_pin")).toBe(false);

    promptMock.mockImplementation(async () => "1234");
    await userEvent.click(screen.getByRole("button", { name: "Set a PIN" }));
    await waitFor(() =>
      expect(calls.find((c) => c.cmd === "notes_set_pin")?.args).toEqual({ pin: "1234", current: null })
    );
  });
});
