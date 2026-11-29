import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/window", async () => (await import("../../test-utils/tauriMocks")).tauriWindowMock());

import { PasswordScreen } from "./PasswordScreen";
import { defaultSettings, setStore } from "../../test-utils/renderWithStore";
import { resetTauriMocks } from "../../test-utils/tauriMocks";
import type { StoreValue } from "../../store";

function renderScreen(mode: "unlock" | "lock" = "unlock", overrides: Partial<StoreValue> = {}) {
  const settings = defaultSettings();
  settings.General.RestrictedBackgroundStyle = "waves";
  const store = setStore({ settings, ...overrides });
  render(<PasswordScreen mode={mode} />);
  return store;
}

async function openDialog() {
  await userEvent.click(screen.getByRole("button", { name: "Forgot password? Start over" }));
  return screen.getByRole("alertdialog");
}

function confirmButton() {
  return screen.getByRole("button", { name: "Start over without my accounts" });
}

beforeEach(resetTauriMocks);
afterEach(cleanup);

describe("Forgot password? Start over", () => {
  it("is offered on the password screen at startup, not on the inactivity lock", () => {
    renderScreen("unlock");
    expect(screen.getByRole("button", { name: "Forgot password? Start over" })).toBeInTheDocument();
    cleanup();
    renderScreen("lock");
    expect(screen.queryByRole("button", { name: "Forgot password? Start over" })).toBeNull();
  });

  it("explains that the password cannot be recovered and that nothing is deleted", async () => {
    renderScreen();
    const dialog = await openDialog();
    expect(dialog).toHaveTextContent("The password cannot be recovered");
    expect(dialog).toHaveTextContent("will not open");
    expect(dialog).toHaveTextContent("Nothing is deleted");
    expect(dialog).toHaveTextContent("AccountData.locked-");
    expect(dialog).toHaveTextContent("Settings, themes and history stay");
  });

  it("keeps the button disabled until the phrase is typed", async () => {
    const store = renderScreen();
    await openDialog();
    const box = screen.getByLabelText("Type START OVER to confirm");
    expect(confirmButton()).toBeDisabled();

    await userEvent.type(box, "START");
    expect(confirmButton()).toBeDisabled();
    await userEvent.click(confirmButton());
    expect(store.startOverForgottenPassword).not.toHaveBeenCalled();

    await userEvent.type(box, " OVER");
    expect(confirmButton()).toBeEnabled();
  });

  it("starts over through the store once confirmed", async () => {
    const store = renderScreen();
    await openDialog();
    await userEvent.type(screen.getByLabelText("Type START OVER to confirm"), "start over");
    await userEvent.click(confirmButton());
    await waitFor(() => expect(store.startOverForgottenPassword).toHaveBeenCalledTimes(1));
    // A senha digitada nunca vai junto.
    expect(store.unlock).not.toHaveBeenCalled();
  });

  it("shows the reason and stays on the password screen when it fails", async () => {
    const store = renderScreen();
    vi.mocked(store.startOverForgottenPassword).mockRejectedValueOnce("disk is read-only");
    await openDialog();
    await userEvent.type(screen.getByLabelText("Type START OVER to confirm"), "START OVER");
    await userEvent.click(confirmButton());
    expect(await screen.findByText("disk is read-only")).toBeInTheDocument();
    expect(screen.getByText("Restricted Access")).toBeInTheDocument();
  });

  it("Cancel closes the dialog without doing anything", async () => {
    const store = renderScreen();
    await openDialog();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(store.startOverForgottenPassword).not.toHaveBeenCalled();
  });
});
