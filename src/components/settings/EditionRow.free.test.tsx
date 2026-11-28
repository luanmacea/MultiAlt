import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
// A build grátis: o PRO aparece na lista e só instala com uma key ativada.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
// O exe instalado também é o grátis (o portão, a linha da licença e a edição seguem este).
vi.mock("../../pro/compiledEdition", () => ({ PRO_COMPILED: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { EditionRow } from "./EditionRow";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { publishLicenseStatus } from "../../pro/licenseWatch";
import type { LicenseStatus } from "../../pro/license";
import { useSettings } from "../../hooks/useSettings";
import { PromptProvider } from "../../hooks/usePrompt";
import { setStore, storeRef } from "../../test-utils/renderWithStore";
import { emitTauriEvent, invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import i18n from "../../i18n";

const NO_KEY: LicenseStatus = {
  proBuild: false,
  state: "none",
  reason: null,
  plan: null,
  licenseExpiresAt: null,
  passExpiresAt: null,
  checkedAt: null,
  refreshDue: false,
};
const ACTIVE: LicenseStatus = { ...NO_KEY, state: "active", plan: "lifetime", checkedAt: 1 };

let license: LicenseStatus = NO_KEY;
let upgrade: () => Promise<unknown> = async () => undefined;

function Harness() {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return (
    <PromptProvider>
      <EditionRow s={s} />
    </PromptProvider>
  );
}

async function renderRow() {
  render(<Harness />);
  return screen.findByTestId("edition-row");
}

async function pick(label: string) {
  await userEvent.click(screen.getByRole("button", { name: "Edition" }));
  await userEvent.click(screen.getByRole("button", { name: label }));
}

const changeNow = () => screen.getByRole("button", { name: "Change now" });

beforeEach(async () => {
  resetTauriMocks();
  await i18n.changeLanguage("en");
  vi.mocked(openUpgradeDialog).mockClear();
  license = NO_KEY;
  upgrade = async () => undefined;
  publishLicenseStatus(null);
  setStore({ runningFeatureChannel: "standard" });
  setInvokeHandler((cmd) => {
    switch (cmd) {
      case "get_all_settings":
        return {};
      case "license_status":
        return license;
      case "license_upgrade_to_pro":
        return upgrade();
      default:
        return undefined;
    }
  });
});
afterEach(cleanup);

describe("Settings › Updates › Edition in the free build", () => {
  it("shows the installed edition, with nothing to change yet", async () => {
    await renderRow();
    expect(screen.getByTestId("edition-installed")).toHaveTextContent("Installed: Free — Standard.");
    expect(screen.getByRole("button", { name: "Edition" })).toHaveTextContent("Free — Standard");
    expect(changeNow()).toBeDisabled();
  });

  it("shows the complete edition as installed when that is what runs", async () => {
    setStore({ runningFeatureChannel: "nexus-ws" });
    await renderRow();
    expect(screen.getByTestId("edition-installed")).toHaveTextContent("Installed: Free — Full (Nexus + WebServer).");
  });

  it("lists the four editions: the two free and the two PRO", async () => {
    await renderRow();
    await userEvent.click(screen.getByRole("button", { name: "Edition" }));
    for (const label of [
      "Free — Standard",
      "Free — Full (Nexus + WebServer)",
      "PRO — Standard",
      "PRO — Full (Nexus + WebServer)",
    ]) {
      expect(screen.getAllByRole("button", { name: label }).length).toBeGreaterThan(0);
    }
  });

  it("without a key, both PRO editions are in the list but cannot be picked, and the row leads to activating one", async () => {
    await renderRow();
    expect(await screen.findByText("PRO needs a key activated on this PC.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Edition" }));
    const proStandard = screen.getByRole("button", { name: "PRO — Standard" });
    expect(proStandard).toBeDisabled();
    expect(screen.getByRole("button", { name: "PRO — Full (Nexus + WebServer)" })).toBeDisabled();
    await userEvent.click(proStandard);
    expect(changeNow()).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "Activate a key" }));
    expect(openUpgradeDialog).toHaveBeenCalledTimes(1);
  });

  it("switches between the free editions through the updater", async () => {
    await renderRow();
    await pick("Free — Full (Nexus + WebServer)");
    expect(changeNow()).toBeEnabled();
    await userEvent.click(changeNow());
    expect(storeRef.current.switchEdition).toHaveBeenCalledWith("nexus-ws");
    expect(invokeMock.mock.calls.map((c) => c[0])).not.toContain("license_upgrade_to_pro");
  });

  it("says in the row when the other edition can't be found", async () => {
    setStore({ runningFeatureChannel: "standard", switchEdition: vi.fn(async () => "unavailable" as const) });
    await renderRow();
    await pick("Free — Full (Nexus + WebServer)");
    await userEvent.click(changeNow());
    expect(await screen.findByTestId("edition-error")).toHaveTextContent(
      "Free — Full (Nexus + WebServer) isn't available to download right now."
    );
  });

  it("says in the row when the check for the other edition fails", async () => {
    setStore({ runningFeatureChannel: "standard", switchEdition: vi.fn(async () => "failed" as const) });
    await renderRow();
    await pick("Free — Full (Nexus + WebServer)");
    await userEvent.click(changeNow());
    expect(await screen.findByTestId("edition-error")).toHaveTextContent(/Check your internet connection/);
  });

  it("with a key activated here, PRO installs through the PRO upgrade, with the progress in the row", async () => {
    license = ACTIVE;
    let finish: (value?: unknown) => void = () => {};
    upgrade = () => new Promise((resolve) => (finish = resolve));
    await renderRow();
    await waitFor(() => expect(screen.queryByText("PRO needs a key activated on this PC.")).not.toBeInTheDocument());

    await pick("PRO — Standard");
    await userEvent.click(changeNow());
    expect(invokeMock).toHaveBeenCalledWith("license_upgrade_to_pro", { edition: "pro-standard" });
    expect(await screen.findByTestId("edition-progress")).toHaveTextContent("Downloading MultiAlt PRO...");
    act(() => emitTauriEvent("update-download-progress", { downloaded: 512, total: 1024 }));
    expect(await screen.findByText("Downloading MultiAlt PRO... 50%")).toBeInTheDocument();
    // Baixando, nada mais muda de edição.
    expect(changeNow()).toBeDisabled();
    expect(storeRef.current.switchEdition).not.toHaveBeenCalled();
    await act(async () => finish());
  });

  it("shows the PRO download errors in the row, never a link", async () => {
    license = ACTIVE;
    upgrade = async () => Promise.reject("no_pro_build");
    await renderRow();
    await waitFor(() => expect(screen.queryByText("PRO needs a key activated on this PC.")).not.toBeInTheDocument());
    await pick("PRO — Standard");
    await userEvent.click(changeNow());
    const error = await screen.findByTestId("edition-error");
    expect(error).toHaveTextContent("MultiAlt PRO isn't available to download right now.");
    expect(error.textContent).not.toMatch(/http|github/i);
    expect(changeNow()).toBeEnabled();
  });

  it("installs the PRO edition picked, the complete one included", async () => {
    license = ACTIVE;
    await renderRow();
    await waitFor(() => expect(screen.queryByText("PRO needs a key activated on this PC.")).not.toBeInTheDocument());
    await pick("PRO — Full (Nexus + WebServer)");
    await userEvent.click(changeNow());
    expect(invokeMock).toHaveBeenCalledWith("license_upgrade_to_pro", { edition: "pro" });
  });

  it("warns that PRO — Standard leaves Nexus and the Web Server behind when coming from the complete edition", async () => {
    license = ACTIVE;
    setStore({ runningFeatureChannel: "nexus-ws" });
    await renderRow();
    await waitFor(() => expect(screen.queryByText("PRO needs a key activated on this PC.")).not.toBeInTheDocument());
    await pick("PRO — Standard");
    expect(screen.getByText("PRO — Standard doesn't include Nexus or the Web Server.")).toBeInTheDocument();
    // A PRO completa leva os dois: nada a avisar.
    await pick("PRO — Full (Nexus + WebServer)");
    expect(screen.queryByText(/doesn't include Nexus/)).not.toBeInTheDocument();
  });

  it("says when the next update will install another edition chosen earlier", async () => {
    setStore({
      runningFeatureChannel: "standard",
      settings: { General: { UpdaterFeatureChannel: "nexus-ws", UpdaterFeatureChannelChosen: "true" } },
    });
    await renderRow();
    expect(screen.getByText("The next update installs Free — Full (Nexus + WebServer).")).toBeInTheDocument();
  });

  it("never asks for the PRO downgrade in the free build", async () => {
    await renderRow();
    await pick("Free — Full (Nexus + WebServer)");
    await userEvent.click(changeNow());
    expect(invokeMock.mock.calls.map((c) => c[0])).not.toContain("license_downgrade_to_free");
  });
});
