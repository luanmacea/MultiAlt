import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// A build grátis (14/11/2026): reconectar as contas que caem é PRO
// (`auto_reconnect`). O Auto Rejoin continua grátis. Toda opção da reconexão
// aparece no lugar, travada, e nada do que estava gravado muda.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { ReconnectBulkChip, ReconnectChip } from "./ReconnectChip";
import { SessionPage } from "../pages/SessionPage";
import { KeepInGameTab } from "../settings/KeepInGameTab";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { useSettings } from "../../hooks/useSettings";
import { makeAccount, renderWithStore } from "../../test-utils/renderWithStore";
import { resetPromptMocks } from "../../test-utils/promptMocks";
import { invokeMock, resetTauriMocks, setInvokeHandler, setInvokeMap } from "../../test-utils/tauriMocks";
import { reconnectChoice } from "../../utils/autoReconnect";

let userAgent: { mockRestore: () => void } | null = null;

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  vi.mocked(openUpgradeDialog).mockClear();
  userAgent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
});
afterEach(() => {
  cleanup();
  userAgent?.mockRestore();
});

describe("Auto-reconnect in the free build", () => {
  it("the chip of an account is locked with the PRO badge and never saves", async () => {
    const onChange = vi.fn();
    render(<ReconnectChip name="alpha" choice={reconnectChoice({ AutoReconnect: "true" }, true, false)} onChange={onChange} />);
    const chip = screen.getByTestId("reconnect-chip-locked");
    expect(within(chip).getByTestId("pro-badge")).toBeInTheDocument();
    expect(screen.queryByTestId("reconnect-chip")).toBeNull();
    await userEvent.click(chip);
    expect(openUpgradeDialog).toHaveBeenCalledWith("auto_reconnect");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("the batch chip is locked too", async () => {
    const onChange = vi.fn();
    render(<ReconnectBulkChip count={2} globalDefault onChange={onChange} />);
    await userEvent.click(screen.getByTestId("reconnect-bulk-chip-locked"));
    expect(openUpgradeDialog).toHaveBeenCalledWith("auto_reconnect");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("the Session page shows the option locked in the Keep accounts in game card", async () => {
    setInvokeMap({ get_nexus_accounts: [] });
    const { store } = renderWithStore(<SessionPage active onLeave={vi.fn()} />, {
      accounts: [makeAccount({ UserID: 10, Username: "alpha" })],
      launchQueue: null,
      launchedByProgram: new Set([10]),
      settings: { General: { AutoReconnect: "true" } },
    });
    const rail = within(screen.getByRole("complementary", { name: "Session settings" }));
    expect(rail.queryByRole("switch", { name: "Reconnect accounts that drop" })).not.toHaveAttribute("aria-checked", "true");
    const locked = rail.getByTestId("pro-locked-setting-auto_reconnect");
    expect(within(locked).getByTestId("pro-badge")).toBeInTheDocument();
    await userEvent.click(within(locked).getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenCalledWith("auto_reconnect");
    expect(store.updateSetting).not.toHaveBeenCalled();
  });

  it("Settings › Keep in game keeps Auto Rejoin free and shows both reconnect options locked", async () => {
    setInvokeHandler((cmd) =>
      cmd === "get_all_settings" ? { General: { AutoReconnect: "true", ReconnectSameServer: "false" } } : undefined
    );
    function Harness() {
      const s = useSettings();
      useEffect(() => {
        void s.load();
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      if (!s.loaded) return <div>Loading settings...</div>;
      return <KeepInGameTab s={s} />;
    }
    render(<Harness />);
    expect(await screen.findByRole("switch", { name: /Auto Rejoin/ })).not.toHaveAttribute("aria-disabled");
    for (const id of ["pro-locked-setting-auto-reconnect", "pro-locked-setting-reconnect-same-server"]) {
      const row = screen.getByTestId(id);
      expect(within(row).getByRole("switch")).toHaveAttribute("aria-disabled", "true");
      await userEvent.click(within(row).getByRole("button", { name: "Unlock with PRO" }));
      expect(openUpgradeDialog).toHaveBeenLastCalledWith("auto_reconnect");
    }
    expect(screen.queryByRole("button", { name: "Change it on the Session page" })).toBeNull();
    // Ideia 56: reiniciar o cliente que vaza memória é PRO, travado no lugar.
    const growth = screen.getByTestId("pro-locked-setting-memory-growth-restart");
    expect(within(growth).getByRole("switch")).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(within(growth).getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenLastCalledWith("memory_growth_restart");
    // Ideia 43: a notificação do Windows é das duas builds.
    expect(screen.getByRole("switch", { name: /Show a Windows notification when an account drops/ })).not.toHaveAttribute(
      "aria-disabled"
    );
    expect(invokeMock).not.toHaveBeenCalledWith("update_setting", expect.anything());
  });
});
