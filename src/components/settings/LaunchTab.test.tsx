import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { LaunchTab } from "./LaunchTab";
import { useSettings } from "../../hooks/useSettings";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

let stored: Record<string, Record<string, string>> = {};
let userAgent: { mockRestore: () => void } | null = null;

function Harness() {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return <LaunchTab s={s} />;
}

beforeEach(() => {
  resetTauriMocks();
  stored = {};
  setInvokeHandler((cmd) => {
    if (cmd === "get_all_settings") return stored;
    return undefined;
  });
  userAgent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
});
afterEach(() => {
  cleanup();
  userAgent?.mockRestore();
});

/**
 * Pedido do Discord (05/11/2026): abrir as contas com a build do Voidstrap /
 * Froststrap (mods e FastFlags deles). `General.RobloxBuildSource`.
 */
describe("Settings › Launch › Roblox build", () => {
  it("defaults to the app's own build and saves a chosen bootstrapper", async () => {
    render(<Harness />);
    const select = await screen.findByRole("button", { name: "Roblox build" });
    expect(select).toHaveTextContent("Official (downloaded by the app)");
    expect(screen.queryByRole("textbox", { name: "Bootstrapper folder" })).not.toBeInTheDocument();

    await userEvent.click(select);
    await userEvent.click(screen.getByRole("button", { name: "Voidstrap" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", {
        section: "General",
        key: "RobloxBuildSource",
        value: "Voidstrap",
      })
    );
  });

  it("asks for the folder only with a custom bootstrapper", async () => {
    stored = { General: { RobloxBuildSource: "custom" } };
    render(<Harness />);
    const field = await screen.findByRole("textbox", { name: "Bootstrapper folder" });
    await userEvent.type(field, "D:\\Strap");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "update_setting",
        expect.objectContaining({ section: "General", key: "RobloxBuildSourcePath" })
      )
    );
  });
});

/** Ideia 63: o captcha com o nome de outra conta. Ligado por padrão. */
describe("Settings › Launch › Clear the last Roblox sign-in", () => {
  it("is on by default and turns off", async () => {
    render(<Harness />);
    const toggle = await screen.findByRole("switch", { name: /Clear the last Roblox sign-in before launching/ });
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", {
        section: "General",
        key: "ClearRobloxSignInBeforeLaunch",
        value: "false",
      })
    );
  });
});

/** Onda 3 do lote RAM+ (D4): limite das tentativas automáticas, grátis. */
describe("Settings › Launch › Retry limit", () => {
  it("defaults to no limit and saves a number", async () => {
    render(<Harness />);
    const field = await screen.findByLabelText("Automatic retries before giving up");
    expect(field).toHaveValue("0");
    await userEvent.clear(field);
    await userEvent.type(field, "3{Enter}");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", { section: "General", key: "LaunchRetryLimit", value: "3" })
    );
  });
});

/**
 * Item 14 (dono, 06/12): o atraso segue o valor salvo, com piso técnico de
 * 1 s; abaixo de 6 s a tela avisa, sem nunca recusar.
 */
describe("Settings › Launch › Delay between accounts", () => {
  const WARNING = "Under 6 seconds between accounts: expect more captchas or refused logins. The launch still goes on.";

  async function typeDelay(value: string) {
    const delay = await screen.findByRole("textbox", { name: "Delay between accounts" });
    await userEvent.clear(delay);
    await userEvent.type(delay, value);
    await userEvent.tab();
  }

  function savedDelays() {
    return invokeMock.mock.calls
      .filter(([cmd, args]) => cmd === "update_setting" && (args as { key?: string })?.key === "AccountJoinDelay")
      .map(([, args]) => (args as { value: string }).value);
  }

  it("a_delay_of_three_is_saved_as_three", async () => {
    stored = { General: { AccountJoinDelay: "20" } };
    render(<Harness />);
    await typeDelay("3");
    await waitFor(() => expect(savedDelays()).toContain("3"));
  });

  it("warning_shows_below_six_including_a_saved_value", async () => {
    stored = { General: { AccountJoinDelay: "4" } };
    render(<Harness />);
    expect(await screen.findByText(WARNING)).toBeInTheDocument();
  });

  it("no_warning_at_six_or_more", async () => {
    stored = { General: { AccountJoinDelay: "6" } };
    render(<Harness />);
    await screen.findByRole("textbox", { name: "Delay between accounts" });
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
  });

  it("the_field_accepts_one_as_minimum", async () => {
    stored = { General: { AccountJoinDelay: "20" } };
    render(<Harness />);
    await typeDelay("0");
    await waitFor(() => expect(savedDelays()).toContain("1"));
    expect(await screen.findByText(WARNING)).toBeInTheDocument();
  });
});
