import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { AccountSaveBanner } from "./AccountSaveBanner";
import { emitTauriEvent, invokeMock, listenMock, resetTauriMocks, setInvokeMap } from "../../test-utils/tauriMocks";
import { ACCOUNT_SAVE_FAILURE_EVENT, type AccountSaveFailure } from "../../types";

/**
 * RAM+ item B: gravação de contas que falhou nunca fica calada. A faixa aparece
 * com o motivo em palavras simples, fica até o backend gravar de novo e tem
 * "Retry".
 */
const diskFull: AccountSaveFailure = {
  code: "diskFull",
  path: "C:\\data\\AccountData.json",
  detail: "There is not enough space on the disk. (os error 112)",
};

beforeEach(resetTauriMocks);
afterEach(cleanup);

describe("AccountSaveBanner", () => {
  it("draws nothing while saves work", async () => {
    setInvokeMap({ account_save_failure: null });
    render(<AccountSaveBanner />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("account_save_failure"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows a failure that already happened, with the plain reason, path and detail", async () => {
    setInvokeMap({ account_save_failure: diskFull });
    render(<AccountSaveBanner />);
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveAttribute("data-tone", "danger");
    expect(banner).toHaveTextContent("Your accounts were not saved: the disk is full. MultiAlt keeps trying.");
    expect(banner).toHaveTextContent("C:\\data\\AccountData.json");
    expect(banner).toHaveTextContent("os error 112");
  });

  it("appears on the event from a background save and clears on the next good save", async () => {
    setInvokeMap({ account_save_failure: null });
    render(<AccountSaveBanner />);
    await waitFor(() => expect(listenMock).toHaveBeenCalledWith(ACCOUNT_SAVE_FAILURE_EVENT, expect.any(Function)));
    act(() => emitTauriEvent(ACCOUNT_SAVE_FAILURE_EVENT, { ...diskFull, code: "noPermission" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/read-only, or blocked by an antivirus/);
    act(() => emitTauriEvent(ACCOUNT_SAVE_FAILURE_EVENT, null));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("Retry saves again now; a retry that fails keeps the banner", async () => {
    let fail = true;
    setInvokeMap({
      account_save_failure: diskFull,
      retry_account_save: () => {
        if (fail) throw new Error("still full");
        return null;
      },
    });
    render(<AccountSaveBanner />);
    await userEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(invokeMock).toHaveBeenCalledWith("retry_account_save");
    expect(screen.getByRole("alert")).toBeInTheDocument();

    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });
});
