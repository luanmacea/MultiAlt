import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { GroupDefaultsDialog } from "./GroupDefaultsDialog";
import { AccountGroupDefaultsSection } from "./AccountGroupDefaultsSection";
import { defaultSettings, makeAccount, setStore } from "../../test-utils/renderWithStore";

afterEach(() => cleanup());

function settingsWith(groupDefaults: string) {
  const base = defaultSettings();
  return { ...base, General: { ...(base.General ?? {}), GroupDefaults: groupDefaults } };
}

describe("GroupDefaultsDialog", () => {
  it("saves the group's defaults in one settings write and never rewrites an account", async () => {
    const accounts = [makeAccount({ UserID: 1, Group: "Farm" }), makeAccount({ UserID: 2, Group: "Farm" })];
    const store = setStore({ accounts, settings: settingsWith('{"Other":{"MemoryLimit":"512"}}') });
    const onClose = vi.fn();
    render(<GroupDefaultsDialog group="Farm" open onClose={onClose} />);

    const dialog = screen.getByTestId("group-defaults-dialog");
    fireEvent.change(within(dialog).getByLabelText("FPS"), { target: { value: "60" } });
    expect(screen.queryByTestId("group-memory-warning")).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Memory limit (MB)"), { target: { value: "2048" } });
    expect(screen.getByTestId("group-memory-warning")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(store.updateSetting).toHaveBeenCalledTimes(1));

    const [section, key, value] = vi.mocked(store.updateSetting).mock.calls[0];
    expect([section, key]).toEqual(["General", "GroupDefaults"]);
    expect(JSON.parse(value)).toEqual({
      Other: { MemoryLimit: "512" },
      Farm: { ClientOverrideMaxFPS: "60", MemoryLimit: "2048" },
    });
    expect(store.updateAccount).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("shows the members and opens with the saved values", () => {
    const accounts = [
      makeAccount({ UserID: 1, Group: "Farm", Fields: { AutoReconnect: "false" } }),
      makeAccount({ UserID: 2, Group: "Farm" }),
      makeAccount({ UserID: 3, Group: "Else" }),
    ];
    setStore({ accounts, settings: settingsWith('{"Farm":{"ClientOverrideMaxFPS":"30"}}') });
    render(<GroupDefaultsDialog group="Farm" open onClose={() => {}} />);
    expect(screen.getByLabelText("FPS")).toHaveValue("30");
    expect(screen.getByTestId("group-defaults-members")).toHaveTextContent("2 accounts in this group, 1 with their own values");
  });

  it("does not save custom fast flags that are not a JSON object", () => {
    setStore({ accounts: [], settings: settingsWith('{"Farm":{"ClientOverrideFastFlagsMode":"custom"}}') });
    render(<GroupDefaultsDialog group="Farm" open onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText("FastFlags for this group"), { target: { value: "[1,2]" } });
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });
});

describe("AccountGroupDefaultsSection", () => {
  it("shows where each setting comes from and puts an own value back to the group's", async () => {
    const account = makeAccount({
      UserID: 7,
      Group: "Farm",
      Fields: { MemoryLimit: "4096", ClientOverridesEnabled: "false", ClientOverrideMaxFPS: "144", Note: "n" },
    });
    const store = setStore({
      accounts: [account],
      settings: settingsWith('{"Farm":{"ClientOverrideMaxFPS":"60","MemoryLimit":"2048"}}'),
    });
    render(<AccountGroupDefaultsSection account={account} />);

    const row = (name: string) => document.querySelector(`[data-setting='${name}']`) as HTMLElement;
    expect(row("fps")).toHaveAttribute("data-source", "group");
    expect(row("fps")).toHaveTextContent("60");
    expect(row("memory")).toHaveAttribute("data-source", "account");
    expect(row("graphics")).toHaveAttribute("data-source", "global");

    fireEvent.click(within(row("memory")).getByRole("button", { name: "Use group value" }));
    await vi.waitFor(() => expect(store.updateAccount).toHaveBeenCalledTimes(1));
    const saved = vi.mocked(store.updateAccount).mock.calls[0][0];
    expect(saved.Fields).toEqual({ ClientOverridesEnabled: "false", ClientOverrideMaxFPS: "144", Note: "n" });
    // Só os campos mudam; o resto da conta vai como estava (o backend ainda
    // tira cookie e senha do guardado, keep_credentials_from).
    expect({ ...saved, Fields: account.Fields }).toEqual(account);
  });
});
