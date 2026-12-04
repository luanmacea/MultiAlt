import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { VersionsTab } from "./VersionsTab";
import { useSettings } from "../../hooks/useSettings";
import { emitTauriEvent, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

const installed = [
  { channel: "LIVE", versionHash: "version-oldoldoldold0001", installPath: "C:\v1", displayVersion: "0.711.0", userLabel: null },
  { channel: "LIVE", versionHash: "version-newnewnewnew0002", installPath: "C:\v2", displayVersion: "0.712.1", userLabel: null },
];

function Harness() {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return <VersionsTab s={s} />;
}

function backend(check: () => unknown) {
  setInvokeHandler((cmd) => {
    if (cmd === "get_all_settings") return {};
    if (cmd === "versions_list_installed") return installed;
    if (cmd === "versions_check_outdated") return check();
    return undefined;
  });
}

beforeEach(resetTauriMocks);
afterEach(cleanup);

/**
 * Pedido do dono (02/11/2026): um botão para ver se as versões instaladas
 * ficaram para trás do Roblox, sem esperar o launch perguntar.
 */
describe("Settings › Versions › Check for updates", () => {
  it("marks each installed version as outdated or up to date", async () => {
    backend(() => [
      { versionId: "LIVE:version-oldoldoldold0001", current: "version-newnewnewnew0002", outdated: true },
      { versionId: "LIVE:version-newnewnewnew0002", current: "version-newnewnewnew0002", outdated: false },
    ]);
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    expect(await screen.findByText(/Outdated\. The current build is/)).toBeInTheDocument();
    expect(screen.getByText("Up to date")).toBeInTheDocument();
  });

  it("says so when Roblox can't be reached, without calling anything outdated", async () => {
    backend(() => {
      throw new Error("offline");
    });
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    expect(await screen.findByText(/Couldn't reach Roblox/)).toBeInTheDocument();
    expect(screen.queryByText(/Outdated/)).not.toBeInTheDocument();
  });

  it("shows 'Couldn't check' for a version whose build lookup had no answer", async () => {
    backend(() => [
      { versionId: "LIVE:version-oldoldoldold0001", current: null, outdated: null },
      { versionId: "LIVE:version-newnewnewnew0002", current: null, outdated: null },
    ]);
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    expect((await screen.findAllByText("Couldn't check")).length).toBe(2);
  });
});

/**
 * E2E do B04 (20/11/2026): desinstalar a versão padrão pelo diálogo deixava o
 * seletor "Default" mostrando a versão que já não existia (o backend já tinha
 * limpado `DefaultVersion`), até trocar de página. O backend avisa
 * `versions-changed` quando muda o catálogo ou o padrão, e a tela relê os dois.
 */
describe("Settings › Versions follows changes made elsewhere", () => {
  it("drops an uninstalled default from the picker when the backend announces versions-changed", async () => {
    let settings: Record<string, Record<string, string>> = {
      Versions: { DefaultVersion: "LIVE:version-oldoldoldold0001" },
    };
    let list = installed;
    setInvokeHandler((cmd) => {
      if (cmd === "get_all_settings") return settings;
      if (cmd === "versions_list_installed") return list;
      return undefined;
    });
    render(<Harness />);
    const picker = await screen.findByRole("button", { name: "Default" });
    await waitFor(() => expect(picker).toHaveTextContent("0.711.0"));

    // O diálogo desinstalou a versão: o backend tirou do catálogo e do padrão.
    settings = { Versions: { DefaultVersion: "" } };
    list = installed.slice(1);
    await act(async () => {
      emitTauriEvent("versions-changed", null);
    });

    await waitFor(() => expect(picker).toHaveTextContent("Roblox official install"));
    await userEvent.click(picker);
    expect(screen.queryByRole("button", { name: /0\.711\.0/ })).not.toBeInTheDocument();
  });
});

/**
 * Executor que só roda numa versão velha (cliente PRO com o Volt, 01/12/2026): a versão mantida de propósito aparece
 * marcada, com a pasta para copiar e um botão para desfazer; o atalho instala a versão colada e a deixa padrão e mantida.
 */
describe("Settings › Versions › versions kept for an executor", () => {
  function keptBackend(list: unknown[], calls: Array<[string, unknown]>) {
    setInvokeHandler((cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === "get_all_settings") return {};
      if (cmd === "versions_list_installed") return list;
      if (cmd === "versions_install") {
        const a = args as { channel: string; versionHash: string };
        return { channel: a.channel, versionHash: a.versionHash, installPath: "C:/MultiAlt/Versions/x", displayVersion: null, userLabel: "Executor" };
      }
      return undefined;
    });
  }

  it("shows a kept version with its folder and undoes it", async () => {
    const calls: Array<[string, unknown]> = [];
    keptBackend([{ ...installed[0], installPath: "C:/MultiAlt/Versions/volt", userLabel: "Volt", keepOutdated: true }, installed[1]], calls);
    render(<Harness />);
    expect(await screen.findByText("Volt: kept on purpose")).toBeInTheDocument();
    expect(screen.getAllByTestId("kept-version")).toHaveLength(1);
    expect(screen.getByTitle("C:/MultiAlt/Versions/volt")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Stop keeping" }));
    await waitFor(() =>
      expect(calls).toContainEqual(["versions_set_keep_outdated", { versionId: "LIVE:version-oldoldoldold0001", keep: false }])
    );
  });

  it("installs a pasted version (or a folder path that has it), makes it the default and keeps it", async () => {
    const calls: Array<[string, unknown]> = [];
    keptBackend(installed, calls);
    render(<Harness />);
    const field = await screen.findByRole("textbox", { name: "Version or folder" });
    await userEvent.type(field, "C:\\Volt\\Roblox\\VERSION-2C6FD5E09AAF4CFA\\");
    await userEvent.click(screen.getByRole("button", { name: "Use this version" }));
    await waitFor(() => expect(calls.map(([cmd]) => cmd)).toContain("versions_set_keep_outdated"));
    const install = calls.find(([cmd]) => cmd === "versions_install")?.[1] as { versionHash: string; channel: string };
    expect(install).toMatchObject({ channel: "LIVE", versionHash: "version-2c6fd5e09aaf4cfa" });
    expect(calls).toContainEqual(["versions_set_default", { versionId: "LIVE:version-2c6fd5e09aaf4cfa" }]);
    expect(calls).toContainEqual(["versions_set_keep_outdated", { versionId: "LIVE:version-2c6fd5e09aaf4cfa", keep: true }]);
    expect(await screen.findByTitle("C:/MultiAlt/Versions/x")).toBeInTheDocument();
  });

  it("uses an installed version without installing it again", async () => {
    const calls: Array<[string, unknown]> = [];
    const executor = { channel: "LIVE", versionHash: "version-0123456789abcdef", installPath: "C:/v3", displayVersion: null, userLabel: null };
    keptBackend([...installed, executor], calls);
    render(<Harness />);
    await userEvent.type(await screen.findByRole("textbox", { name: "Version or folder" }), "version-0123456789ABCDEF");
    await userEvent.click(screen.getByRole("button", { name: "Use this version" }));
    await waitFor(() =>
      expect(calls).toContainEqual(["versions_set_keep_outdated", { versionId: "LIVE:version-0123456789abcdef", keep: true }])
    );
    expect(calls.map(([cmd]) => cmd)).not.toContain("versions_install");
  });

  it("says what to paste when the text has no version", async () => {
    keptBackend(installed, []);
    render(<Harness />);
    await userEvent.type(await screen.findByRole("textbox", { name: "Version or folder" }), "Volt");
    await userEvent.click(screen.getByRole("button", { name: "Use this version" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("version-");
  });
});
