import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());

import { ModsPage } from "./ModsPage";
import type { ModsView, PackPreview } from "../mods/modsView";
import { setStore } from "../../test-utils/renderWithStore";
import { resetTauriMocks, setInvokeHandler, type InvokeArgs } from "../../test-utils/tauriMocks";
import { confirmMock, promptAnswers, resetPromptMocks } from "../../test-utils/promptMocks";

const DIR = "C:\\Users\\a\\AppData\\Local\\Roblox\\Versions\\version-new";
let view: ModsView;
let preview: PackPreview | null;
let calls: { cmd: string; args: InvokeArgs }[];

function baseView(): ModsView {
  return {
    supported: true,
    robloxUpdated: false,
    packs: [
      {
        id: "0123456789abcdef",
        meta: { name: "Old cursor", author: "someone", version: "1", description: "" },
        enabled: true,
        order: 0,
        importedAt: 1,
        files: 2,
        bytes: 2048,
      },
    ],
    targets: [
      { dir: DIR, label: "version-new", kind: "official", current: true, status: "notApplied", appliedFiles: 0, inUse: false },
    ],
  };
}

function installBackend() {
  setInvokeHandler((cmd, args) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case "mods_list":
        return view;
      case "mods_inspect":
        return preview;
      case "mods_import":
        return view.packs[0];
      case "mods_apply":
        return { files: 2, restored: 0 };
      case "mods_restore":
        return { restored: 2, skipped: [], tampered: [] };
      default:
        return undefined;
    }
  });
}

function renderPage() {
  const store = setStore();
  render(<ModsPage active onLeave={() => {}} />);
  return store;
}

const called = (cmd: string) => calls.filter((c) => c.cmd === cmd);

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  calls = [];
  preview = null;
  view = baseView();
  installBackend();
});

afterEach(cleanup);

describe("ModsPage", () => {
  it("says mods also show when playing from the website, next to the folder", async () => {
    renderPage();
    expect(await screen.findByText("Mods in this Roblox version also show when you play from the website.")).toBeInTheDocument();
    expect(screen.getByText("Only looks change: textures, sounds, fonts and cursors.")).toBeInTheDocument();
    expect(screen.getByText("Old cursor")).toBeInTheDocument();
  });

  it("shows a preview and only adds the pack on Add pack", async () => {
    preview = {
      token: "fedcba9876543210",
      fileName: "cursor.zip",
      meta: { name: "Classic cursor", author: "maker", version: "2", description: "" },
      files: 3,
      bytes: 4096,
      ignored: 1,
    };
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: /Import pack/ }));
    expect(await screen.findByText("Classic cursor")).toBeInTheDocument();
    expect(screen.getByText(/maker/)).toBeInTheDocument();
    expect(screen.getByText(/3 files/)).toBeInTheDocument();
    expect(screen.getByText(/4.0 KB/)).toBeInTheDocument();
    expect(called("mods_import")).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Add pack" }));
    await waitFor(() => expect(called("mods_import")).toHaveLength(1));
    expect(called("mods_import")[0].args).toEqual({ token: "fedcba9876543210" });
  });

  // Teste com o app de verdade (08/12/2026): dois cliques antes de a tela
  // redesenhar abriam duas caixas "Abrir" do Windows, e a segunda chamada
  // parecia travada.
  it("opens only one file picker on a quick double click", async () => {
    let finish: (v: null) => void = () => {};
    setInvokeHandler((cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "mods_list") return view;
      if (cmd === "mods_inspect") return new Promise<null>((r) => (finish = r));
      return undefined;
    });
    renderPage();
    const button = await screen.findByRole("button", { name: /Import pack/ });
    // Os dois cliques no mesmo tique, antes de o React redesenhar (como um
    // script ou um clique duplo que chega junto).
    act(() => {
      button.click();
      button.click();
    });
    expect(called("mods_inspect")).toHaveLength(1);
    finish(null);
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    expect(called("mods_inspect")).toHaveLength(2);
  });

  it("shows why a pack was refused", async () => {
    setInvokeHandler((cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "mods_list") return view;
      if (cmd === "mods_inspect") throw "refused:content/x.dll:type";
      return undefined;
    });
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: /Import pack/ }));
    expect(
      await screen.findByText("This pack has a file that isn't a texture, sound or font (content/x.dll), so it wasn't added."),
    ).toBeInTheDocument();
  });

  it("disables Apply while a Roblox window uses the folder", async () => {
    view.targets[0].inUse = true;
    renderPage();
    const apply = await screen.findByRole("button", { name: "Apply" });
    expect(apply).toBeDisabled();
    expect(screen.getByText("Close the Roblox windows that use this version first.")).toBeInTheDocument();
  });

  it("applies to the chosen folder", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Apply" }));
    await waitFor(() => expect(called("mods_apply")).toHaveLength(1));
    expect(called("mods_apply")[0].args).toEqual({ targetDir: DIR });
  });

  it("asks before putting the originals back and then calls mods_restore", async () => {
    view.targets[0].status = "applied";
    view.targets[0].appliedFiles = 2;
    renderPage();
    const remove = await screen.findByRole("button", { name: "Remove mods" });
    await userEvent.click(remove);
    expect(confirmMock).toHaveBeenCalled();
    expect(confirmMock.mock.calls[0][0]).toBe("Put back the original Roblox files?");
    expect(called("mods_restore")).toHaveLength(0);
    promptAnswers.confirm = true;
    await userEvent.click(remove);
    await waitFor(() => expect(called("mods_restore")).toHaveLength(1));
    expect(called("mods_restore")[0].args).toEqual({ targetDir: DIR });
  });

  it("says Roblox updated and offers Apply again", async () => {
    view.robloxUpdated = true;
    renderPage();
    expect(await screen.findByText("New Roblox version: mods are not on it yet")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Apply again" }));
    await waitFor(() => expect(called("mods_apply")).toHaveLength(1));
  });

  it("is the same page in both builds, with no PRO badge", async () => {
    renderPage();
    await screen.findByText("Old cursor");
    expect(screen.queryByText("PRO")).not.toBeInTheDocument();
  });

  it("turns a pack off and on", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole("switch", { name: /Old cursor/ }));
    await waitFor(() => expect(called("mods_set_enabled")).toHaveLength(1));
    expect(called("mods_set_enabled")[0].args).toEqual({ id: "0123456789abcdef", enabled: false });
  });
});
