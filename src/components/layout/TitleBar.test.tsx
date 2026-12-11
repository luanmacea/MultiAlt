import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/window", async () => (await import("../../test-utils/tauriMocks")).tauriWindowMock());
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "2.3.0" }));
// Sem o rótulo do build local de teste: o título mostra o que `getVersion` diz.
vi.mock("../../buildInfo", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../buildInfo")>()),
  TEST_BUILD_LABEL: "",
}));

import { TitleBar } from "./TitleBar";
import { titleVersion } from "../../buildInfo";
import { ModalWindowControls as WindowPill } from "./ModalWindowControls";
import { resetTauriMocks, setInvokeHandler, windowMock } from "../../test-utils/tauriMocks";
import { setStore } from "../../test-utils/renderWithStore";

/** Ordem fixa de render; os nomes acessíveis são checados em teste próprio. */
const TITLEBAR_BUTTONS = ["github", "minimize", "maximize", "close"] as const;

function titleBarButton(which: (typeof TITLEBAR_BUTTONS)[number]): HTMLElement {
  return screen.getAllByRole("button")[TITLEBAR_BUTTONS.indexOf(which)];
}

beforeEach(resetTauriMocks);
afterEach(cleanup);

describe("TitleBar", () => {
  it("shows the app name", () => {
    render(<TitleBar />);
    expect(screen.getByText("MultiAlt")).toBeInTheDocument();
  });

  // Pedido do dono (24/10/2026): a versão sempre no título.
  it("shows the app version in the title", async () => {
    render(<TitleBar />);
    expect(await screen.findByTestId("titlebar-version")).toHaveTextContent("v2.3.0");
  });

  it("a local test build says it is a test build, not the stale package version", () => {
    expect(titleVersion("2.0.0", "v2.3.0-beta + test 13c3b4f")).toBe("v2.3.0-beta + test 13c3b4f");
    expect(titleVersion("2.3.0", "")).toBe("v2.3.0");
    expect(titleVersion(null, "")).toBeNull();
  });

  it("keeps the name on one line and never lets the middle strip push it", () => {
    render(<TitleBar />);
    // O nome não quebra nem encolhe (a 900 px "MultiAlt TESTE" ia para duas linhas).
    expect(screen.getByTestId("titlebar-name")).toHaveClass("whitespace-nowrap", "shrink-0");
    // A coluna da marca e a dos botões têm como mínimo o próprio conteúdo; a do meio pode encolher.
    const header = screen.getByTestId("titlebar-name").closest("header")!;
    expect(header.className).toContain("grid-cols-[minmax(min-content,1fr)_minmax(0,auto)_minmax(min-content,1fr)]");
    // Estreita, o subtítulo e o separador somem primeiro.
    expect(screen.getByTestId("titlebar-subtitle")).toHaveClass("hidden", "min-[87.5rem]:inline");
    expect(screen.getByTestId("titlebar-sep")).toHaveClass("hidden", "min-[87.5rem]:inline");
  });

  // Dono, 07/12/2026: os atalhos do rodapé da barra lateral moram na barra de título, só na janela principal.
  it("shows the app shortcuts only when asked, with one GitHub icon", async () => {
    render(<TitleBar />);
    expect(screen.queryByTestId("titlebar-app-links")).toBeNull();
    cleanup();
    setStore();
    render(<TitleBar appLinks />);
    expect(screen.getByTestId("titlebar-app-links")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /GitHub/ })).toHaveLength(1);
    // Os controles da janela continuam os últimos, com o fechar na ponta.
    const buttons = screen.getAllByRole("button");
    await waitFor(() => expect(buttons[buttons.length - 1]).toHaveAccessibleName("Close"));
  });

  it("keeps the old name as a subtitle so people still recognize the app", () => {
    // Até a v0.1.8 o app se chamava Roblox Account Manager (docs/rebrand-multialt.md).
    render(<TitleBar />);
    expect(screen.getByText("Roblox Account Manager")).toBeInTheDocument();
  });

  /**
   * Os quatro botões da barra de título são só ícone: sem nome acessível eles
   * não existem para leitor de tela. O do GitHub é, na prática, a porta da
   * documentação (docs/ mora no repositório), então o nome precisa dizer isso.
   */
  it("names every icon-only button", async () => {
    setInvokeHandler(() => "false");
    render(<TitleBar />);

    expect(screen.getByRole("button", { name: /docs/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Minimize" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Maximize" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument());
  });

  it("minimizes and maximizes the window", async () => {
    render(<TitleBar />);
    await userEvent.click(titleBarButton("minimize"));
    expect(windowMock.minimize).toHaveBeenCalledTimes(1);

    await userEvent.click(titleBarButton("maximize"));
    expect(windowMock.toggleMaximize).toHaveBeenCalledTimes(1);
  });

  it("closes the window when MinimizeToTray is off", async () => {
    setInvokeHandler(() => "false");
    render(<TitleBar />);
    await waitFor(() => expect(windowMock.isMaximized).toHaveBeenCalled());

    await userEvent.click(titleBarButton("close"));
    expect(windowMock.close).toHaveBeenCalledTimes(1);
    expect(windowMock.hide).not.toHaveBeenCalled();
  });

  it("hides to the tray instead of closing when MinimizeToTray is on", async () => {
    setInvokeHandler((cmd, args) =>
      cmd === "get_setting" && (args as { key: string }).key === "MinimizeToTray" ? "true" : ""
    );
    render(<TitleBar />);

    await waitFor(async () => {
      await userEvent.click(titleBarButton("close"));
      expect(windowMock.hide).toHaveBeenCalled();
    });
    expect(windowMock.close).not.toHaveBeenCalled();
  });

  it("opens the repository through the backend", async () => {
    const opened: string[] = [];
    setInvokeHandler((cmd) => {
      opened.push(cmd);
      return undefined;
    });
    render(<TitleBar />);
    await userEvent.click(titleBarButton("github"));
    await waitFor(() => expect(opened).toContain("open_repo_url"));
  });

  it("keeps the controls mounted but inert when they are hidden", () => {
    render(<TitleBar controlsHidden />);
    const controls = titleBarButton("minimize").parentElement?.parentElement;
    expect(controls?.className).toContain("pointer-events-none");
  });
});

describe("ModalWindowControls", () => {
  it("exposes labelled window controls while a modal is open", async () => {
    setInvokeHandler(() => "false");
    render(<WindowPill visible />);

    await userEvent.click(screen.getByTitle("Minimize"));
    expect(windowMock.minimize).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByTitle("Maximize"));
    expect(windowMock.toggleMaximize).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByTitle("Close"));
    expect(windowMock.close).toHaveBeenCalledTimes(1);
  });

  it("does not query the window while hidden", () => {
    render(<WindowPill visible={false} />);
    expect(windowMock.isMaximized).not.toHaveBeenCalled();
  });

  it("switches the close control to tray mode", async () => {
    setInvokeHandler(() => "true");
    render(<WindowPill visible />);
    expect(await screen.findByTitle("Minimize to tray")).toBeInTheDocument();
  });
});
