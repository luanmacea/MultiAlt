import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { AccountSessionsSection, sessionDevice, sessionPlace, type AccountSession } from "./AccountSessionsSection";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

const t = ((s: string, o?: Record<string, unknown>) =>
  o ? s.replace(/\{\{(\w+)\}\}/g, (_, k) => String(o[k])) : s) as Parameters<typeof sessionDevice>[1];

function session(over: Partial<AccountSession> = {}): AccountSession {
  return {
    kind: "Browser",
    agent: "Chrome",
    os: "Windows",
    city: "Recife",
    subdivision: "Pernambuco",
    country: "Brazil",
    lastUsedMs: Date.now() - 3 * 3_600_000,
    current: false,
    ...over,
  };
}

beforeEach(resetTauriMocks);
afterEach(cleanup);

describe("session text", () => {
  it("names the device and the place without empty or repeated parts", () => {
    expect(sessionDevice(session(), t)).toBe("Chrome on Windows");
    expect(sessionDevice(session({ agent: "", os: "" }), t)).toBe("Unknown device");
    expect(sessionPlace(session({ subdivision: "", city: "Brazil" }), t)).toBe("Brazil");
    expect(sessionPlace(session({ city: "", subdivision: "", country: "" }), t)).toBe("Unknown location");
  });
});

describe("AccountSessionsSection", () => {
  it("lists the sessions read-only and marks the one of this app", async () => {
    setInvokeHandler((cmd) =>
      cmd === "get_account_sessions" ? [session({ current: true }), session({ agent: "Roblox", os: "Android", kind: "App" })] : undefined
    );
    render(<AccountSessionsSection userId={7} hidden={false} />);
    expect(await screen.findByText("Active sessions (2)")).toBeInTheDocument();
    expect(screen.getByText("This app")).toBeInTheDocument();
    expect(screen.getByText("Roblox on Android")).toBeInTheDocument();
    expect(screen.getAllByText(/Recife, Pernambuco, Brazil/)).toHaveLength(2);
    expect(invokeMock).toHaveBeenCalledWith("get_account_sessions", { userId: 7 });
    // Nada aqui encerra sessão.
    expect(invokeMock.mock.calls.map((c) => c[0])).toEqual(["get_account_sessions"]);
  });

  it("hides the places while names are hidden", async () => {
    setInvokeHandler(() => [session()]);
    render(<AccountSessionsSection userId={7} hidden />);
    expect(await screen.findByText(/Location hidden/)).toBeInTheDocument();
    expect(screen.queryByText(/Recife/)).toBeNull();
  });

  it("shows why the list could not be read, and reads again on refresh", async () => {
    let calls = 0;
    setInvokeHandler(() => {
      calls += 1;
      return calls === 1 ? Promise.reject("This account's session is no longer valid.") : [];
    });
    render(<AccountSessionsSection userId={7} hidden={false} />);
    expect(await screen.findByText("This account's session is no longer valid.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Refresh the session list" }));
    expect(await screen.findByText("Roblox lists no sessions for this account.")).toBeInTheDocument();
  });
});
