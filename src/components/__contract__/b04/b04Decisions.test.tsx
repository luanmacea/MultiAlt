/**
 * Decisões da reescrita B04 nas telas (docs/gpl-rewrite/specs/B04-versions-windows-optimization.md,
 * "Decisões (16/11/2026)"): D2 (a barra mostra as etapas que o backend manda,
 * com o nome traduzido) e D6 (desinstalar pergunta pelo diálogo do app, nunca
 * pela caixa nativa do WebView). D1 está em `versionsTab.contract.test.tsx`.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());

import { VersionsDialog } from "../../dialogs/VersionsDialog";
import { PromptProvider } from "../../../hooks/usePrompt";
import { setStore } from "../../../test-utils/renderWithStore";
import { emitTauriEvent, invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";

const ENTRY = {
  channel: "LIVE",
  versionHash: "version-abcdef0123456789",
  binaryType: "WindowsPlayer",
  displayVersion: "0.700.1",
  installPath: "C:/v",
  installSizeBytes: 1,
  installedAt: null,
  lastLaunchedAt: null,
  userLabel: null,
};

let installId = "";

beforeEach(() => {
  resetTauriMocks();
  installId = "";
  setInvokeHandler((cmd, args) => {
    if (cmd === "versions_list_installed") return [ENTRY];
    if (cmd === "get_all_settings") return { Versions: { DefaultVersion: "" } };
    if (cmd === "versions_install") installId = (args as { installId: string }).installId;
    return undefined;
  });
});

afterEach(cleanup);

function open() {
  setStore({});
  render(
    <PromptProvider>
      <VersionsDialog open onClose={vi.fn()} />
    </PromptProvider>
  );
}

async function startManualInstall() {
  await userEvent.click(screen.getByRole("button", { name: "Manual install" }));
  await userEvent.type(screen.getByPlaceholderText("version-abcdef0123456789"), "version-9999999999999999");
  await userEvent.click(screen.getByRole("button", { name: "Install" }));
  await waitFor(() => expect(installId).not.toBe(""));
}

function progress(stage: string, current: number, total: number, pkg: string | null = null) {
  emitTauriEvent("version-install-progress", {
    installId,
    channel: "LIVE",
    versionHash: "version-9999999999999999",
    stage,
    package: pkg,
    current,
    total,
    message: null,
  });
}

describe("B04 decisions — install progress (D2)", () => {
  it("names the stages the backend sends instead of showing the raw stage", async () => {
    open();
    await startManualInstall();
    expect(await screen.findByText("Preparing...")).toBeInTheDocument();

    await act(async () => progress("resolving", 0, 0));
    expect(screen.getByText("Preparing...")).toBeInTheDocument();
    expect(screen.queryByText("resolving")).not.toBeInTheDocument();

    await act(async () => progress("installing", 3, 10, "content-sky.zip"));
    expect(screen.getByText("Installing 3/10")).toBeInTheDocument();
    expect(screen.queryByText("installing")).not.toBeInTheDocument();
    expect(screen.getByText("content-sky.zip")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "30");
  });
});

describe("B04 decisions — uninstall question (D6)", () => {
  it("asks with the app's dialog and never with window.confirm", async () => {
    const nativeConfirm = vi.fn(() => true);
    const original = window.confirm;
    window.confirm = nativeConfirm as unknown as typeof window.confirm;
    try {
      open();
      await screen.findByText("0.700.1");
      await userEvent.click(screen.getByTitle("Uninstall"));
      expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
      expect(nativeConfirm).not.toHaveBeenCalled();
      expect(invokeMock).not.toHaveBeenCalledWith("versions_uninstall", expect.anything());
    } finally {
      window.confirm = original;
    }
  });
});
