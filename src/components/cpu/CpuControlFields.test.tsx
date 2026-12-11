import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { CpuControlFields } from "./CpuControlFields";
import { CpuControlCard } from "../session/CpuControl";
import { PerformanceTab } from "../settings/PerformanceTab";
import { useSettings } from "../../hooks/useSettings";
import { setStore, storeRef } from "../../test-utils/renderWithStore";
import { resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import type { PlatformCapabilities } from "../../types";
import i18n from "../../i18n";

// Controle de CPU em Settings › Performance (06/12/2026): um componente só,
// o mesmo do cartão da Session, com as mesmas chaves.

beforeEach(async () => {
  resetTauriMocks();
  await i18n.changeLanguage("en");
  setInvokeHandler((cmd) =>
    cmd === "get_cpu_control_info" ? { logicalThreads: 8, hybrid: true, performanceThreads: 4, efficiencyThreads: 4 } : cmd === "get_all_settings" ? {} : undefined
  );
});
afterEach(cleanup);

async function changeEach() {
  await userEvent.selectOptions(await screen.findByLabelText("CPU priority for every client"), "low");
  await userEvent.selectOptions(screen.getByLabelText("CPU limit for every client"), screen.getAllByRole("option", { name: "1 core" })[0]);
  await userEvent.selectOptions(screen.getByLabelText("Efficiency mode for every client"), "on");
  await waitFor(() => expect(screen.getByLabelText("Cores for every client")).toBeEnabled());
  await userEvent.selectOptions(screen.getByLabelText("Cores for every client"), "efficiency");
  await userEvent.selectOptions(screen.getByLabelText("Only limit clients in the background"), "on");
  return vi.mocked(storeRef.current.updateSetting).mock.calls.map((c) => [...c]);
}

function PerformanceHarness() {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return null;
  return <PerformanceTab s={s} />;
}

describe("CpuControlFields", () => {
  it("settings_layout_writes_the_same_keys_as_the_card", async () => {
    setStore({});
    render(<CpuControlFields layout="card" />);
    const card = await changeEach();
    cleanup();
    setStore({});
    render(<CpuControlFields layout="settings" />);
    const settings = await changeEach();
    expect(card.length).toBe(5);
    expect(settings).toEqual(card);
  });

  it("session_card_still_renders_session_cpu_control", async () => {
    setStore({});
    render(<CpuControlCard />);
    expect(await screen.findByTestId("session-cpu-control")).toBeInTheDocument();
    // No cartão as explicações moram no (i) de cada campo (07/12/2026).
    expect(screen.getByRole("button", { name: /really slows the client down/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /no GPU limit/ })).toBeInTheDocument();
  });

  it("performance_tab_shows_cpu_control_on_windows", async () => {
    setStore({ platformCapabilities: { os: "windows" } as PlatformCapabilities });
    render(<PerformanceHarness />);
    expect(await screen.findByTestId("settings-cpu-control")).toBeInTheDocument();
    expect(document.querySelector('[data-settings-group="performance-cpu"]')).not.toBeNull();
  });

  it("hidden_off_windows", async () => {
    setStore({ platformCapabilities: { os: "macos" } as PlatformCapabilities });
    render(<PerformanceHarness />);
    await screen.findByText("Optimization Profiles");
    expect(screen.queryByTestId("settings-cpu-control")).toBeNull();
  });

  /**
   * Um caminho de gravação só: nenhum arquivo novo grava as chaves de padrão
   * de todas (teto, eficiência, prioridade). Quem grava hoje: os campos, o
   * chip por conta (session/CpuControl.tsx), as escritas do Easy setup e o
   * "medir ao vivo" (easy-setup/), e as tabelas que descrevem as chaves.
   */
  it("one_write_path", () => {
    const root = join(__dirname, "..", "..");
    const allowed = new Set([
      "components/cpu/CpuControlFields.tsx",
      "components/cpu/cpuShared.ts",
      "components/session/CpuControl.tsx",
      "components/easy-setup/oneClickSetupWrites.ts",
      "components/easy-setup/liveMeasure.ts",
      "utils/cpuControl.ts",
      "utils/changePreview.ts",
      "utils/groupDefaults.ts",
    ]);
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== "locales" && name !== "node_modules") walk(path);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(name) || /\.test\.(ts|tsx)$/.test(name)) continue;
        const rel = relative(root, path).split(sep).join("/");
        const text = readFileSync(path, "utf8");
        if (/CPU_(CAP|ECO|PRIORITY)_SETTING|"CpuCapCores"|"CpuPriority"/.test(text) && !allowed.has(rel)) offenders.push(rel);
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
