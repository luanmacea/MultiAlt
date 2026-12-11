import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());

import { ExecutorVersion, executorChange, type ExecutorChoice } from "./ExecutorVersion";
import { useSettings } from "../../../hooks/useSettings";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";

/**
 * Ideia 75 (02/12/2026): um cliente travou colando o hash que o executor pedia. Agora ele escolhe o executor numa
 * lista de terceiros e a versão vem sozinha. Desde 09/12/2026 (decisão do dono) a lista só é pedida quando a pessoa
 * clica para carregá-la: abrir Settings › Versions não fala com ninguém além do Roblox.
 */
const LOAD = "Load the executor list";

const LIST: ExecutorChoice[] = [
  { name: "Alpha", versionHash: "version-a6be0dc9d0dd480e", upToDate: true },
  { name: "Volt", versionHash: "version-2c6fd5e09aaf4cfa", upToDate: false },
];

let stored: Record<string, Record<string, string>> = {};

function Harness() {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return <ExecutorVersion installed={[]} onChanged={() => {}} settings={s} />;
}

function backend(list: () => unknown) {
  setInvokeHandler((cmd, args) => {
    if (cmd === "get_all_settings") return stored;
    if (cmd === "versions_executor_list") return list();
    if (cmd === "versions_install") {
      const { channel, versionHash } = args as { channel: string; versionHash: string };
      return { channel, versionHash, installPath: `C:/v/${versionHash}`, displayVersion: null, userLabel: "Executor" };
    }
    return undefined;
  });
}

beforeEach(() => {
  resetTauriMocks();
  stored = {};
});
afterEach(cleanup);

describe("executorChange", () => {
  it("offers a switch once when the chosen executor moved to another build", () => {
    expect(executorChange(LIST, "", "", "")).toBeNull();
    expect(executorChange(LIST, "volt", "version-2c6fd5e09aaf4cfa", "")).toBeNull();
    expect(executorChange(LIST, "Volt", "version-0000000000000000", "")?.name).toBe("Volt");
    expect(executorChange(LIST, "Volt", "version-0000000000000000", "version-2c6fd5e09aaf4cfa")).toBeNull();
    expect(executorChange(LIST, "Gone", "version-0000000000000000", "")).toBeNull();
  });
});

describe("ExecutorVersion — choosing the executor", () => {
  it("installs, sets as default and keeps the build of an executor that needs an older Roblox", async () => {
    backend(() => LIST);
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: LOAD }));
    await userEvent.click(await screen.findByRole("button", { name: "Your executor" }));
    await userEvent.click(screen.getByRole("button", { name: "Volt" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "versions_install",
        expect.objectContaining({ channel: "LIVE", versionHash: "version-2c6fd5e09aaf4cfa", label: "Executor" })
      )
    );
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("versions_set_keep_outdated", {
        versionId: "LIVE:version-2c6fd5e09aaf4cfa",
        keep: true,
      })
    );
    expect(invokeMock).toHaveBeenCalledWith("versions_set_default", { versionId: "LIVE:version-2c6fd5e09aaf4cfa" });
    expect(screen.getByText(/Volt runs on an older Roblox/)).toBeInTheDocument();
    await waitFor(
      () =>
        expect(invokeMock).toHaveBeenCalledWith(
          "update_setting",
          expect.objectContaining({ section: "Versions", key: "ExecutorName", value: "Volt" })
        ),
      { timeout: 3000 }
    );
  });

  it("installs nothing for an executor that runs on the current Roblox", async () => {
    backend(() => LIST);
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: LOAD }));
    await userEvent.click(await screen.findByRole("button", { name: "Your executor" }));
    await userEvent.click(screen.getByRole("button", { name: "Alpha" }));
    expect(await screen.findByText(/Alpha runs on the current Roblox/)).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("versions_install", expect.anything());
  });

  it("keeps the paste field and says why when the list is not available", async () => {
    backend(() => {
      throw new Error("offline");
    });
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: LOAD }));
    expect(await screen.findByText(/executor list is not available/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Your executor" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Version or folder" })).toBeInTheDocument();
  });

  it("asks once when the chosen executor moved to another build", async () => {
    stored = { Versions: { ExecutorName: "Volt", ExecutorVersionHash: "version-1111111111111111" } };
    backend(() => LIST);
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: LOAD }));
    const prompt = await screen.findByTestId("executor-change");
    expect(prompt).toHaveTextContent("Volt now needs Roblox");
    await userEvent.click(screen.getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByTestId("executor-change")).not.toBeInTheDocument());
  });

  it("never asks for the third-party list on mount, even with an executor already chosen", async () => {
    stored = { Versions: { ExecutorName: "Volt", ExecutorVersionHash: "version-1111111111111111" } };
    backend(() => LIST);
    render(<Harness />);
    expect(await screen.findByRole("textbox", { name: "Version or folder" })).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "versions_executor_list")).toHaveLength(0);
    expect(screen.queryByTestId("executor-change")).not.toBeInTheDocument();
    // Só o clique pede, uma vez.
    await userEvent.click(screen.getByRole("button", { name: LOAD }));
    await screen.findByRole("button", { name: "Your executor" });
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "versions_executor_list")).toHaveLength(1);
  });
});
