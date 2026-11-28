import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// A build grátis: a mesma página Plans, sem nada do PRO compilado.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { PlansPage } from "./PlansPage";
import { resetPlansRequest } from "../../pro/upgradeDialogState";
import { publishLicenseStatus } from "../../pro/licenseWatch";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import type { LicenseStatus } from "../../pro/license";
import { PRO_FEATURES } from "../../pro/catalog";

const NONE: LicenseStatus = {
  proBuild: false,
  state: "none",
  reason: null,
  plan: null,
  licenseExpiresAt: null,
  passExpiresAt: null,
  checkedAt: null,
  refreshDue: false,
};

let status: LicenseStatus = NONE;
const calls = (cmd: string) => invokeMock.mock.calls.filter((c) => c[0] === cmd);

beforeEach(() => {
  resetTauriMocks();
  resetPlansRequest();
  status = NONE;
  setInvokeHandler((cmd) => {
    if (cmd === "license_status") return status;
    if (cmd === "license_activate") {
      status = { ...NONE, state: "active", plan: "month", licenseExpiresAt: Math.floor(Date.now() / 1000) + 86_400 * 20 };
      return status;
    }
    return undefined;
  });
});

afterEach(() => {
  act(() => {
    resetPlansRequest();
    publishLicenseStatus(null);
  });
  cleanup();
});

describe("Plans page in the free build", () => {
  it("shows every PRO feature (free never hides PRO) with Buy PRO and the key field", async () => {
    render(<PlansPage active onLeave={() => {}} />);
    await screen.findByTestId("plans-table");
    for (const feature of PRO_FEATURES) expect(screen.getByTestId(`plans-row-${feature.code}`)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Unlock PRO" }));
    const dialog = await screen.findByRole("dialog", { name: "Unlock MultiAlt PRO" });
    expect(within(dialog).getByRole("button", { name: /Buy PRO/ })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Already have a key?")).toBeInTheDocument();
    // O selo PRO travado (violeta) no cabeçalho da coluna.
    expect(within(screen.getByTestId("plans-head-pro")).getByTestId("pro-badge")).toHaveClass("text-violet-300");
  });

  it("after activating a key, offers 'Update to PRO' (no end date here), which asks the backend to upgrade", async () => {
    render(<PlansPage active onLeave={() => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: "Unlock PRO" }));
    await userEvent.type(await screen.findByLabelText("Already have a key?"), "MA-AAAA-BBBB-CCCC-DDDD");
    await userEvent.click(screen.getByRole("button", { name: "Activate" }));
    expect(await screen.findByTestId("plans-active")).toHaveTextContent("Your PRO key is active on this PC.");
    expect(screen.queryByTestId("plans-time-left")).toBeNull();
    expect(screen.queryByRole("button", { name: /Manage/ })).toBeNull();
    // O botão flutuante passa a oferecer a atualização também.
    expect(screen.getByTestId("plans-unlock-button")).toHaveAccessibleName("Update to PRO");
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Update to PRO" }));
    await waitFor(() => expect(calls("license_upgrade_to_pro")).toHaveLength(1));
  });
});
