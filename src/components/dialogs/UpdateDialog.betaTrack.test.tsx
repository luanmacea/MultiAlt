/**
 * Os três textos da atualização (docs/pro/beta-testers.md): normal, versão de
 * teste ("may have bugs") e a stable da versão de teste instalada, na janela e
 * na faixa.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { UpdateDialog } from "./UpdateDialog";
import { UpdateBanner } from "../layout/UpdateBanner";
import i18n, { DEFAULT_LANGUAGE } from "../../i18n/index";
import { setStore } from "../../test-utils/renderWithStore";
import { resetTauriMocks } from "../../test-utils/tauriMocks";

const info = (currentVersion: string, version: string) => ({
  version,
  currentVersion,
  date: "",
  body: "",
  releaseChannel: "beta" as const,
  featureChannel: "standard" as const,
});

function show(currentVersion: string, version: string) {
  setStore({ updateDialogOpen: true, updateInfo: info(currentVersion, version), setUpdateDialogOpen: vi.fn() });
  render(
    <>
      <UpdateBanner />
      <UpdateDialog />
    </>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage(DEFAULT_LANGUAGE);
  resetTauriMocks();
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, json: async () => ({}) }) as Response));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("update texts by track", () => {
  it("a normal update keeps the usual texts", () => {
    show("3.0.0", "3.0.1");
    expect(screen.getByText("Update Available")).toBeInTheDocument();
    expect(screen.getByText("v3.0.1 available")).toBeInTheDocument();
    expect(screen.queryByText(/may have bugs/)).not.toBeInTheDocument();
    expect(screen.queryByText(/stable version of your build/)).not.toBeInTheDocument();
  });

  it("a test version says so and warns about bugs", () => {
    show("3.0.0", "3.1.0-beta.1");
    expect(screen.getByText("Test version available")).toBeInTheDocument();
    expect(screen.getByText("Test version 3.1.0-beta.1 is available. It may have bugs. Update?")).toBeInTheDocument();
    expect(screen.getByText("Test version v3.1.0-beta.1 available")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download Update" })).toBeInTheDocument();
  });

  it("the stable of an installed test version asks to switch to it", () => {
    show("3.1.0-beta.2", "3.1.0");
    expect(screen.getByText("Stable version available")).toBeInTheDocument();
    expect(screen.getByText("The stable version of your build (3.1.0) has arrived. Switch to it?")).toBeInTheDocument();
    expect(screen.getByText("Stable version v3.1.0 available")).toBeInTheDocument();
  });

  it("speaks Portuguese and Spanish", async () => {
    await i18n.changeLanguage("pt");
    show("3.0.0", "3.1.0-beta.1");
    expect(screen.getByText("Versão de teste 3.1.0-beta.1 disponível. Pode ter bugs. Atualizar?")).toBeInTheDocument();
    cleanup();
    await i18n.changeLanguage("es");
    show("3.1.0-beta.2", "3.1.0");
    expect(
      screen.getByText("Llegó la versión estable de tu versión de prueba (3.1.0). ¿Cambiar a ella?"),
    ).toBeInTheDocument();
  });
});
