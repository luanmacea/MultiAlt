import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ReactNode } from "react";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());

import { GeneratorTab } from "../GeneratorTab";
import { useSettings, type UseSettingsReturn } from "../../../hooks/useSettings";
import { makeAccount, makeGeneratorStatus, setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";

/**
 * B10 contract: Settings › Advanced › Account Generator (docs/gpl-rewrite/specs/
 * B10-generator.md §7). Reads and writes the same INI keys as the dialog through
 * `useSettings`, shows the running state and starts/stops the generator.
 */

type Settings = Record<string, Record<string, string>>;

function Harness({ children }: { children: (s: UseSettingsReturn) => ReactNode }) {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return <>{children(s)}</>;
}

function route(settings: Settings = {}, extra: Record<string, (args: unknown) => unknown> = {}) {
  setInvokeHandler((cmd, args) => {
    if (cmd in extra) return extra[cmd](args);
    if (cmd === "get_all_settings") return settings;
    return undefined;
  });
}

async function renderTab(settings: Settings = {}, store: Parameters<typeof setStore>[0] = {}, extra = {}) {
  route(settings, extra);
  const s = setStore(store);
  render(<Harness>{(st) => <GeneratorTab s={st} />}</Harness>);
  await screen.findByText("Account Type");
  return s;
}

function updates() {
  return invokeMock.mock.calls.filter(([cmd]) => cmd === "update_setting").map(([, args]) => args);
}

const keyInput = () => screen.getByLabelText("API Key") as HTMLInputElement;
const toggleButton = () => screen.getByRole("button", { name: /^(Start|Stop)$/ });

beforeEach(() => {
  resetTauriMocks();
  setStore({});
});

afterEach(cleanup);

describe("what the section says", () => {
  it("explains that BloxGen is a paid third party and names the free alternative", async () => {
    await renderTab();
    const note = screen.getByRole("note");
    expect(note).toHaveTextContent(
      "BloxGen is a paid service run by someone else, not part of this app: you buy credit on their site, paste the API key below, and the accounts come from them. Check the API key shows the credit left."
    );
    expect(note).toHaveTextContent(
      "Free alternative: Create Accounts fills Roblox's own signup form for you — you solve the CAPTCHA and confirm, and nothing is charged."
    );
  });

  it("has the four headings in order", async () => {
    await renderTab();
    // eslint-disable-next-line testing-library/no-node-access
    const headings = Array.from(document.querySelectorAll(".set-heading-text")).map((h) => h.textContent);
    // O primeiro virou "Service" com os subgrupos (06/12/2026): o cabeçalho do
    // grupo é um botão, e "Account Generator" já é o nome do botão da seção.
    expect(headings).toEqual(["Service", "Provider", "BloxGen", "Generation"]);
  });

  it("labels every field", async () => {
    await renderTab();
    expect(screen.getByText("Gets new Roblox accounts from the provider and adds them for you")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Endpoint" })).toBeInTheDocument();
    expect(keyInput()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Account Type" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Account Generator" })).toBeInTheDocument();
    expect(screen.getByText("Checks the key and shows your balance")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Extra wait after the cooldown" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Put in group" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Stop After" })).toBeInTheDocument();
    expect(screen.getByText("With Stop after at 0, it keeps going until you stop it")).toBeInTheDocument();
    expect(screen.getByText("sec")).toBeInTheDocument();
    expect(screen.getByText("accounts")).toBeInTheDocument();
  });
});

describe("values and defaults", () => {
  it("missing keys show the BloxGen defaults", async () => {
    await renderTab({});
    expect(screen.getByRole("button", { name: "Account Generator" })).toHaveTextContent("BloxGen");
    expect(screen.getByRole("textbox", { name: "Endpoint" })).toHaveValue("https://core.bloxgen.net");
    expect(keyInput()).toHaveValue("");
    expect(screen.getByRole("button", { name: "Account Type" })).toHaveTextContent("alt");
    expect(screen.getByRole("textbox", { name: "Extra wait after the cooldown" })).toHaveValue("1");
    expect(screen.getByRole("combobox", { name: "Put in group" })).toHaveValue("BloxGen");
    expect(screen.getByRole("textbox", { name: "Stop After" })).toHaveValue("0");
  });

  it("an empty provider still shows BloxGen", async () => {
    await renderTab({ Generator: { Provider: "" } });
    expect(screen.getByRole("button", { name: "Account Generator" })).toHaveTextContent("BloxGen");
  });

  it("shows the saved values", async () => {
    await renderTab({
      Generator: { ExtraDelaySeconds: "9", TargetGroup: "Farm", MaxAccounts: "4" },
      BloxGen: { Endpoint: "https://e.test", ApiKey: "BLOX-S", AccountType: "5+ years old" },
    });
    expect(screen.getByRole("textbox", { name: "Endpoint" })).toHaveValue("https://e.test");
    expect(keyInput()).toHaveValue("BLOX-S");
    expect(screen.getByRole("button", { name: "Account Type" })).toHaveTextContent("5+ years old");
    expect(screen.getByRole("textbox", { name: "Extra wait after the cooldown" })).toHaveValue("9");
    expect(screen.getByRole("combobox", { name: "Put in group" })).toHaveValue("Farm");
    expect(screen.getByRole("textbox", { name: "Stop After" })).toHaveValue("4");
  });
});

describe("writing", () => {
  it("the API key is stored trimmed on every change, hidden by default", async () => {
    await renderTab();
    expect(screen.getByPlaceholderText("BLOX-XXXXXXXXXXXXXXXX")).toHaveAttribute("type", "password");
    await userEvent.type(screen.getByPlaceholderText("BLOX-XXXXXXXXXXXXXXXX"), " K1 ");
    await waitFor(() => expect(updates()).toContainEqual({ section: "BloxGen", key: "ApiKey", value: "K1" }));
    expect(screen.getByPlaceholderText("BLOX-XXXXXXXXXXXXXXXX")).toHaveValue("K1");
  });

  it("the eye button shows and hides the key", async () => {
    await renderTab();
    await userEvent.click(screen.getByRole("button", { name: "Reveal the API key" }));
    expect(keyInput()).toHaveAttribute("type", "text");
    await userEvent.click(screen.getByRole("button", { name: "Mask the API key" }));
    expect(screen.getByPlaceholderText("BLOX-XXXXXXXXXXXXXXXX")).toHaveAttribute("type", "password");
  });

  // Owner decision on spec §11 Q7 (15/11/2026): like the dialog, the section
  // stores endpoint and group trimmed; the field keeps what is being typed.
  it("endpoint and group are stored trimmed, while the field keeps what is typed", async () => {
    await renderTab();
    const endpoint = screen.getByRole("textbox", { name: "Endpoint" });
    await userEvent.clear(endpoint);
    await userEvent.type(endpoint, " https://x.test ");
    await waitFor(() =>
      expect(updates()).toContainEqual({ section: "BloxGen", key: "Endpoint", value: "https://x.test" })
    );
    expect(endpoint).toHaveValue(" https://x.test ");
    const group = screen.getByRole("combobox", { name: "Put in group" });
    await userEvent.clear(group);
    await userEvent.type(group, " My Farm ");
    await waitFor(() => expect(updates()).toContainEqual({ section: "Generator", key: "TargetGroup", value: "My Farm" }));
    expect(group).toHaveValue(" My Farm ");
    const stored = updates() as Array<{ key: string; value: string }>;
    for (const { key, value } of stored.filter((u) => u.key === "Endpoint" || u.key === "TargetGroup")) {
      expect(value, key).toBe(value.trim());
    }
  });

  it("the account type offers the five BloxGen types", async () => {
    await renderTab();
    await userEvent.click(screen.getByRole("button", { name: "Account Type" }));
    for (const c of ["+30 days old", "+1 year old", "5+ years old", "dump"]) {
      expect(screen.getByRole("button", { name: c })).toBeInTheDocument();
    }
    await userEvent.click(screen.getByRole("button", { name: "dump" }));
    await waitFor(() => expect(updates()).toContainEqual({ section: "BloxGen", key: "AccountType", value: "dump" }));
  });

  it("the numbers are stored as numbers", async () => {
    await renderTab();
    const stopAfter = screen.getByRole("textbox", { name: "Stop After" });
    await userEvent.clear(stopAfter);
    await userEvent.type(stopAfter, "25");
    await userEvent.tab();
    await waitFor(() => expect(updates()).toContainEqual({ section: "Generator", key: "MaxAccounts", value: "25" }));
  });

  it("Add To Group suggests the raw groups that already exist", async () => {
    await renderTab({}, { accounts: [makeAccount({ UserID: 1, Group: "3 Farm" }), makeAccount({ UserID: 2, Group: "Mains" })] });
    const input = screen.getByRole("combobox", { name: "Put in group" });
    // eslint-disable-next-line testing-library/no-node-access
    const list = document.getElementById(input.getAttribute("list")!) as HTMLDataListElement;
    expect(Array.from(list.options).map((o) => o.value)).toEqual(["3 Farm", "Mains"]);
  });
});

describe("status row", () => {
  it("reads Idle with a Start button when nothing runs", async () => {
    await renderTab();
    expect(screen.getByText("Idle")).toBeInTheDocument();
    expect(toggleButton()).toHaveAccessibleName("Start");
    expect(toggleButton()).toHaveTextContent("Start");
  });

  it("reads Running · N generated with a Stop button while running", async () => {
    await renderTab({}, { generatorStatus: makeGeneratorStatus({ active: true, totalGenerated: 3 }) });
    expect(screen.getByText(/^Running · 3 generated$/)).toBeInTheDocument();
    expect(toggleButton()).toHaveAccessibleName("Stop");
  });

  it("does not show a count of zero", async () => {
    await renderTab({}, { generatorStatus: makeGeneratorStatus({ active: false, totalGenerated: 0 }) });
    expect(screen.getByText(/^Idle$/)).toBeInTheDocument();
  });

  it("shows the last error", async () => {
    await renderTab({}, { generatorStatus: makeGeneratorStatus({ lastError: "Invalid API key" }) });
    expect(screen.getByRole("status")).toHaveTextContent("Invalid API key");
  });

  it("Open live view opens the dialog", async () => {
    const store = await renderTab();
    await userEvent.click(screen.getByRole("button", { name: "Open the live view" }));
    expect(store.setGeneratorDialogOpen).toHaveBeenCalledWith(true);
  });
});

describe("start and stop", () => {
  it("without a key it says so and does not start", async () => {
    const store = await renderTab();
    await userEvent.click(toggleButton());
    expect(screen.getByRole("status")).toHaveTextContent("Type an API key first");
    expect(store.startGenerator).not.toHaveBeenCalled();
  });

  it("starts with the saved settings and their defaults", async () => {
    const store = await renderTab({ BloxGen: { ApiKey: "BLOX-GO" } });
    await userEvent.click(toggleButton());
    expect(store.startGenerator).toHaveBeenCalledWith({
      provider: "bloxgen",
      endpoint: "https://core.bloxgen.net",
      apiKey: "BLOX-GO",
      accountType: "alt",
      extraDelaySeconds: 1,
      targetGroup: "BloxGen",
      maxAccounts: 0,
    });
  });

  it("passes the saved values as they are", async () => {
    const store = await renderTab({
      Generator: { Provider: "bloxgen", ExtraDelaySeconds: "6", TargetGroup: " G ", MaxAccounts: "3" },
      BloxGen: { Endpoint: "https://e.test/", ApiKey: "BLOX-GO", AccountType: "dump" },
    });
    await userEvent.click(toggleButton());
    expect(store.startGenerator).toHaveBeenCalledWith({
      provider: "bloxgen",
      endpoint: "https://e.test/",
      apiKey: "BLOX-GO",
      accountType: "dump",
      extraDelaySeconds: 6,
      targetGroup: " G ",
      maxAccounts: 3,
    });
  });

  it("while running the button stops", async () => {
    const store = await renderTab({ BloxGen: { ApiKey: "BLOX-GO" } }, { generatorStatus: makeGeneratorStatus({ active: true }) });
    await userEvent.click(toggleButton());
    expect(store.stopGenerator).toHaveBeenCalledTimes(1);
    expect(store.startGenerator).not.toHaveBeenCalled();
  });

  it("shows ... and ignores clicks while busy", async () => {
    let release: () => void = () => {};
    const store = await renderTab({ BloxGen: { ApiKey: "BLOX-GO" } });
    vi.mocked(store.startGenerator).mockImplementationOnce(
      () => new Promise((r) => (release = () => r(makeGeneratorStatus())))
    );
    await userEvent.click(toggleButton());
    expect(toggleButton()).toBeDisabled();
    expect(toggleButton()).toHaveTextContent("...");
    await act(async () => release());
    await waitFor(() => expect(toggleButton()).toBeEnabled());
    expect(store.startGenerator).toHaveBeenCalledTimes(1);
  });

  it("a failed start is swallowed", async () => {
    const store = await renderTab({ BloxGen: { ApiKey: "BLOX-GO" } });
    vi.mocked(store.startGenerator).mockRejectedValueOnce("nope");
    await userEvent.click(toggleButton());
    await waitFor(() => expect(toggleButton()).toBeEnabled());
  });
});

describe("Check the API key", () => {
  it("needs a key", async () => {
    await renderTab();
    expect(screen.getByRole("button", { name: "Check the API key" })).toBeDisabled();
  });

  it("a good key shows the balance with four decimals", async () => {
    await renderTab(
      { BloxGen: { ApiKey: "BLOX-OK", Endpoint: "https://e.test" } },
      {},
      { generator_test_key: () => 3 }
    );
    await userEvent.click(screen.getByRole("button", { name: "Check the API key" }));
    expect(await screen.findByText("The key works — balance 3.0000")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("generator_test_key", {
      provider: "bloxgen",
      endpoint: "https://e.test",
      apiKey: "BLOX-OK",
    });
  });

  it("a refused key shows the error in place of the hint", async () => {
    await renderTab(
      { BloxGen: { ApiKey: "BLOX-BAD" } },
      {},
      {
        generator_test_key: () => {
          throw "Unknown key";
        },
      }
    );
    await userEvent.click(screen.getByRole("button", { name: "Check the API key" }));
    expect(await screen.findByText("Unknown key")).toBeInTheDocument();
    expect(screen.queryByText("Checks the key and shows your balance")).toBeNull();
  });
});
