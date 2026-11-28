/**
 * B08 contract: the Nexus page as the user and the backend see it
 * (docs/gpl-rewrite/specs/B08-nexus-webapi.md, "Página Nexus"). Real page with
 * the shared store/IPC doubles; only what reaches the screen and what goes out
 * through `invoke` is checked. Must keep passing after the rewrite.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());

import { NexusPage } from "../NexusPage";
import { setStore } from "../../../test-utils/renderWithStore";
import {
  emitTauriEvent,
  invokeMock,
  listenMock,
  resetTauriMocks,
  setInvokeHandler,
  unlistenMock,
  type InvokeArgs,
} from "../../../test-utils/tauriMocks";
import { REPO_URL } from "../../../repo";

interface Acc {
  username: string;
  status: string;
  is_checked: boolean; auto_relaunch: boolean;
  relaunch_delay: number; auto_execute: string;
  place_id: number; job_id: string; in_game_job_id: string;
}

function acc(username: string, over: Partial<Acc> = {}): Acc {
  return {
    username,
    auto_execute: "",
    place_id: 0,
    job_id: "",
    relaunch_delay: 30,
    auto_relaunch: false,
    is_checked: false,
    status: "Offline",
    in_game_job_id: "",
    ...over,
  };
}

let backend: {
  status: { running: boolean; port: number | null; connected_count: number };
  accounts: Acc[];
  elements: unknown[];
  log: string[];
  overrides: Record<string, (args: InvokeArgs) => unknown>;
};

function setClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
}

function calls(cmd: string): InvokeArgs[] {
  return invokeMock.mock.calls.filter((c) => c[0] === cmd).map((c) => c[1] as InvokeArgs);
}

function renderPage(settings?: Record<string, Record<string, string>>, extra: Record<string, unknown> = {}) {
  const store = setStore(settings ? { settings, ...extra } : extra);
  const onLeave = vi.fn();
  const view = render(<NexusPage active onLeave={onLeave} />);
  return { store, onLeave, view };
}

beforeEach(() => {
  resetTauriMocks();
  backend = {
    status: { running: false, port: null, connected_count: 0 },
    accounts: [],
    elements: [],
    log: [],
    overrides: {},
  };
  setInvokeHandler((cmd, args) => {
    if (backend.overrides[cmd]) return backend.overrides[cmd](args);
    switch (cmd) {
      case "get_nexus_status":
        return backend.status;
      case "get_nexus_accounts":
        return backend.accounts;
      case "get_nexus_elements":
        return backend.elements;
      case "get_nexus_log":
        return backend.log;
      default:
        return undefined;
    }
  });
  setClipboard(vi.fn(async () => {}));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Nexus page: frame and server state", () => {
  it("renders nothing and asks nothing while inactive", () => {
    setStore({});
    const { container } = render(<NexusPage active={false} onLeave={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
    expect(invokeMock).not.toHaveBeenCalled();
    expect(listenMock).not.toHaveBeenCalled();
  });

  it("is titled Nexus with Account Control as subtitle and leaves on Escape", async () => {
    const { onLeave } = renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Nexus" })).toBeInTheDocument();
    expect(screen.getByText("Account Control")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it("reads status, accounts, elements and log when it opens", async () => {
    renderPage();
    await waitFor(() => {
      for (const cmd of ["get_nexus_status", "get_nexus_accounts", "get_nexus_elements", "get_nexus_log"]) {
        expect(calls(cmd).length).toBeGreaterThan(0);
      }
    });
  });

  it("listens to the five Nexus events while open and unsubscribes when it closes", async () => {
    const view = renderPage().view;
    await waitFor(() => expect(listenMock).toHaveBeenCalledTimes(5));
    expect(listenMock.mock.calls.map((c) => c[0]).sort()).toEqual(
      [
        "nexus-account-connected",
        "nexus-account-disconnected",
        "nexus-element-created",
        "nexus-element-newline",
        "nexus-log",
      ].sort()
    );
    view.rerender(<NexusPage active={false} onLeave={vi.fn()} />);
    await waitFor(() => expect(unlistenMock).toHaveBeenCalledTimes(5));
  });

  it("polls the backend every 2 seconds only while active", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const view = renderPage().view;
    await act(async () => {
      await Promise.resolve();
    });
    const before = calls("get_nexus_status").length;
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(calls("get_nexus_status").length).toBeGreaterThan(before);

    view.rerender(<NexusPage active={false} onLeave={vi.fn()} />);
    const stopped = calls("get_nexus_status").length;
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(calls("get_nexus_status").length).toBe(stopped);
  });

  it("shows Offline and Start while stopped, port and clients while running", async () => {
    renderPage();
    expect(await screen.findByText("Offline")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start" })).toBeInTheDocument();

    cleanup();
    backend.status = { running: true, port: 5300, connected_count: 2 };
    renderPage();
    expect(await screen.findByText("Port 5300: 2 connected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
  });

  it("starts and stops the server with a toast", async () => {
    backend.overrides.start_nexus_server = () => {
      backend.status = { running: true, port: 5242, connected_count: 0 };
      return 5242;
    };
    backend.overrides.stop_nexus_server = () => {
      backend.status = { running: false, port: null, connected_count: 0 };
      return undefined;
    };
    const { store } = renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Nexus started on port 5242"));

    await userEvent.click(await screen.findByRole("button", { name: "Stop" }));
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Nexus is off"));
    expect(calls("stop_nexus_server")).toHaveLength(1);
  });

  it("reports a failed start as an error toast", async () => {
    backend.overrides.start_nexus_server = () => {
      throw "Failed to bind port 5242: in use";
    };
    const { store } = renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() =>
      expect(store.addToast).toHaveBeenCalledWith("Error: Failed to bind port 5242: in use")
    );
  });

  it("has three tabs: Control Panel, Settings and Help", async () => {
    renderPage();
    const control = screen.getByRole("button", { name: "Control Panel" });
    expect(control).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(screen.getByRole("button", { name: "Help" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Settings" })).toHaveAttribute("aria-pressed", "false");
  });
});

describe("Nexus page: control panel", () => {
  it("lists the accounts with a count and an empty state", async () => {
    renderPage();
    expect(await screen.findByText("No account here yet")).toBeInTheDocument();

    cleanup();
    backend.accounts = [acc("alice", { status: "Online", in_game_job_id: "1234567890abc" }), acc("bob")];
    renderPage();
    const list = await screen.findByRole("complementary", { name: "Accounts" });
    expect(await within(list).findByText("alice")).toBeInTheDocument();
    expect(within(list).getByText("bob")).toBeInTheDocument();
    expect(within(list).getByText("2")).toBeInTheDocument();
    // An online account shows the first 8 characters of its server's Job ID.
    expect(within(list).getByText("12345678")).toBeInTheDocument();
  });

  it("adds an account by username, trimmed, with Enter or the Add button", async () => {
    const { store } = renderPage();
    const input = screen.getByRole("textbox", { name: "Username" });
    await userEvent.type(input, "  alice  {Enter}");
    await waitFor(() => expect(calls("add_nexus_account")).toEqual([{ username: "alice" }]));
    expect(input).toHaveValue("");

    await userEvent.type(input, "   ");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(calls("add_nexus_account")).toHaveLength(1);

    backend.overrides.add_nexus_account = () => {
      throw "bob is already in the control list";
    };
    await userEvent.clear(input);
    await userEvent.type(input, "bob");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(store.addToast).toHaveBeenCalledWith("Error: bob is already in the control list")
    );
  });

  it("ticks one account or all of them through update_nexus_account", async () => {
    backend.accounts = [acc("alice"), acc("bob", { is_checked: true })];
    renderPage();
    await userEvent.click(await screen.findByRole("checkbox", { name: "alice" }));
    await waitFor(() =>
      expect(calls("update_nexus_account")).toContainEqual({ account: { ...acc("alice"), is_checked: true } })
    );

    invokeMock.mockClear();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    await waitFor(() => expect(calls("update_nexus_account")).toHaveLength(1));
    // Only the account whose state differs is written.
    expect(calls("update_nexus_account")[0]).toEqual({ account: { ...acc("alice"), is_checked: true } });
  });

  it("edits the selected account: Auto Relaunch, Place ID, Job ID and Auto Execute", async () => {
    backend.accounts = [acc("alice", { place_id: 0, job_id: "" })];
    renderPage();
    await userEvent.click(await screen.findByText("alice"));
    const section = await screen.findByRole("region", { name: "alice" });

    await userEvent.click(within(section).getByRole("switch", { name: "Auto Relaunch" }));
    await waitFor(() =>
      expect(calls("update_nexus_account")).toContainEqual({ account: { ...acc("alice"), auto_relaunch: true } })
    );

    const [place, job] = within(section).getAllByRole("textbox");
    await userEvent.type(place, "606849621");
    fireEvent.blur(place);
    await waitFor(() =>
      expect(calls("update_nexus_account")).toContainEqual({ account: { ...acc("alice"), place_id: 606849621 } })
    );
    await userEvent.clear(place);
    await userEvent.type(place, "abc");
    fireEvent.blur(place);
    await waitFor(() =>
      expect(calls("update_nexus_account")).toContainEqual({ account: { ...acc("alice"), place_id: 0 } })
    );

    await userEvent.type(job, "job-1");
    fireEvent.blur(job);
    await waitFor(() =>
      expect(calls("update_nexus_account")).toContainEqual({ account: { ...acc("alice"), job_id: "job-1" } })
    );

    const disclosure = within(section).getByRole("button", { name: "Auto Execute" });
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(disclosure);
    const script = within(section).getByRole("textbox", { name: "Auto Execute" });
    await userEvent.type(script, "print(1)");
    fireEvent.blur(script);
    await waitFor(() =>
      expect(calls("update_nexus_account")).toContainEqual({ account: { ...acc("alice"), auto_execute: "print(1)" } })
    );
  });

  it("fills the account fields from what the backend has", async () => {
    backend.accounts = [acc("alice", { place_id: 123, job_id: "jj", auto_execute: "x()" })];
    renderPage();
    await userEvent.click(await screen.findByText("alice"));
    const section = await screen.findByRole("region", { name: "alice" });
    const [place, job] = within(section).getAllByRole("textbox");
    expect(place).toHaveValue("123");
    expect(job).toHaveValue("jj");
  });

  // Decision D8 (15/11/2026): the 2-second refresh used to rewrite Place ID,
  // Job ID and Auto Execute with the backend's values while the user typed.
  it("keeps what the user is typing when the backend refreshes, and saves it on leaving the field", async () => {
    backend.accounts = [acc("alice", { place_id: 1 })];
    renderPage();
    await waitFor(() => expect(listenMock).toHaveBeenCalledTimes(5));
    await userEvent.click(await screen.findByText("alice"));
    const section = await screen.findByRole("region", { name: "alice" });
    const [place, job] = within(section).getAllByRole("textbox");
    await userEvent.type(place, "99");
    expect(place).toHaveValue("199");

    backend.accounts = [acc("alice", { place_id: 555, job_id: "from-server" })];
    act(() => emitTauriEvent("nexus-account-connected", { username: "alice" }));
    // The field nobody is in follows the backend; the one being typed in does not.
    await waitFor(() => expect(job).toHaveValue("from-server"));
    expect(place).toHaveValue("199");

    fireEvent.blur(place);
    await waitFor(() =>
      expect(calls("update_nexus_account")).toContainEqual({
        account: acc("alice", { place_id: 199, job_id: "from-server" }),
      })
    );
  });

  it("sends the command line as typed and clears it", async () => {
    renderPage();
    const command = screen.getByRole("textbox", { name: "Command" });
    await userEvent.type(command, "teleport 1818 abc{Enter}");
    await waitFor(() => expect(calls("nexus_send_command")).toEqual([{ message: "teleport 1818 abc" }]));
    expect(command).toHaveValue("");

    await userEvent.type(command, "  ");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(calls("nexus_send_command")).toHaveLength(1);

    await userEvent.clear(command);
    await userEvent.type(command, " mute");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls("nexus_send_command")).toContainEqual({ message: " mute" }));
  });

  it("executes the script panel as `execute <script>`", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Script" }));
    const script = screen.getByRole("textbox", { name: "Script" });
    await userEvent.type(script, "print('a')");
    await userEvent.click(screen.getByRole("button", { name: "Execute" }));
    await waitFor(() => expect(calls("nexus_send_command")).toEqual([{ message: "execute print('a')" }]));
    // The script stays after executing; Clear empties it.
    expect(script).toHaveValue("print('a')");
    const panel = script.parentElement as HTMLElement;
    await userEvent.click(within(panel).getByRole("button", { name: "Clear" }));
    expect(script).toHaveValue("");
  });

  it("draws the controls a client created and reports their use", async () => {
    backend.elements = [
      { name: "Go", element_type: "Button", content: "Go!", size: null, margin: null, decimal_places: null, increment: null, value: "Go!", is_newline: false },
      { name: "__newline_1", element_type: "NewLine", content: "", size: null, margin: null, decimal_places: null, increment: null, value: "", is_newline: true },
      { name: "Box", element_type: "TextBox", content: "start", size: [120, 20], margin: null, decimal_places: null, increment: null, value: "start", is_newline: false },
      { name: "Num", element_type: "Numeric", content: "5", size: null, margin: null, decimal_places: 0, increment: "1", value: "5", is_newline: false },
      { name: "Lbl", element_type: "Label", content: "Hello label", size: null, margin: null, decimal_places: null, increment: null, value: "", is_newline: false },
    ];
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Go!" }));
    await waitFor(() => expect(calls("nexus_send_command")).toEqual([{ message: "ButtonClicked:Go" }]));

    const box = screen.getByRole("textbox", { name: "Box" });
    expect(box).toHaveValue("start");
    fireEvent.change(box, { target: { value: "typed" } });
    await waitFor(() => expect(calls("set_nexus_element_value")).toContainEqual({ name: "Box", value: "typed" }));

    const num = screen.getByRole("textbox", { name: "Num" });
    expect(num).toHaveValue("5");
    fireEvent.change(num, { target: { value: "7" } });
    await waitFor(() => expect(calls("set_nexus_element_value")).toContainEqual({ name: "Num", value: "7" }));

    expect(screen.getByText("Hello label")).toBeInTheDocument();
  });

  it("shows the output log, appends nexus-log events and clears it", async () => {
    backend.log = ["first"];
    renderPage();
    const log = await screen.findByRole("log", { name: "Output" });
    expect(await within(log).findByText("first")).toBeInTheDocument();
    await waitFor(() => expect(listenMock).toHaveBeenCalledTimes(5));
    act(() => emitTauriEvent("nexus-log", { message: "from client" }));
    expect(await within(log).findByText("from client")).toBeInTheDocument();

    backend.log = [];
    const outputHead = screen.getByRole("button", { name: "Output" }).parentElement as HTMLElement;
    await userEvent.click(within(outputHead).getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(calls("clear_nexus_log")).toHaveLength(1));
    expect(await within(log).findByText("No output")).toBeInTheDocument();
  });

  it("refreshes when a client connects", async () => {
    renderPage();
    await waitFor(() => expect(listenMock).toHaveBeenCalledTimes(5));
    backend.accounts = [acc("late", { status: "Online" })];
    act(() => emitTauriEvent("nexus-account-connected", { username: "late" }));
    expect(await screen.findByText("late")).toBeInTheDocument();
  });

  it("offers Copy the Job ID and Remove on right click", async () => {
    backend.accounts = [acc("alice", { status: "Online", in_game_job_id: "job-full-id" })];
    renderPage();
    fireEvent.contextMenu(await screen.findByText("alice"));
    const menu = screen.getByRole("menu");
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Copy the Job ID" }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("job-full-id");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    const list = screen.getByRole("complementary", { name: "Accounts" });
    fireEvent.contextMenu(within(list).getByText("alice"));
    await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Remove" }));
    await waitFor(() => expect(calls("remove_nexus_accounts")).toEqual([{ usernames: ["alice"] }]));
  });

  it("masks the usernames when names are hidden", async () => {
    backend.accounts = [acc("secretnexus")];
    renderPage(undefined, { hideUsernames: true, hiddenNameLetters: 0 });
    expect(await screen.findByText("************")).toBeInTheDocument();
    expect(screen.queryByText("secretnexus")).not.toBeInTheDocument();
  });
});

describe("Nexus page: settings tab", () => {
  const configured = {
    AccountControl: {
      StartOnLaunch: "true",
      AllowExternalConnections: "false",
      InternetCheck: "false",
      UsePresence: "true",
      RelaunchDelay: "45",
      LauncherDelay: "9",
      NexusPort: "6000",
      AutoMinimizeEnabled: "false",
      AutoMinimizeInterval: "15",
      AutoCloseEnabled: "true",
      AutoCloseInterval: "5",
      AutoCloseType: "1",
      MaxInstances: "3",
    },
  };

  function updates() {
    return calls("update_setting");
  }

  it("shows the [AccountControl] values and saves each change right away", async () => {
    renderPage(configured);
    await userEvent.click(screen.getByRole("button", { name: "Settings" }));

    expect(screen.getByRole("switch", { name: "Start with the app" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("switch", { name: "Use the presence API" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("textbox", { name: "Port" })).toHaveValue("6000");
    expect(screen.getByRole("textbox", { name: "Relaunch Delay" })).toHaveValue("45");
    expect(screen.getByRole("textbox", { name: "Max Instances" })).toHaveValue("3");

    await userEvent.click(screen.getByRole("switch", { name: "Let other devices connect" }));
    await waitFor(() =>
      expect(updates()).toContainEqual({ section: "AccountControl", key: "AllowExternalConnections", value: "true" })
    );
    await userEvent.click(screen.getByRole("switch", { name: "Check the connection before launching" }));
    await waitFor(() =>
      expect(updates()).toContainEqual({ section: "AccountControl", key: "InternetCheck", value: "true" })
    );

    const port = screen.getByRole("textbox", { name: "Port" });
    await userEvent.clear(port);
    await userEvent.type(port, "7000");
    fireEvent.blur(port);
    await waitFor(() => {
      const ports = updates().filter((u) => (u as { key: string }).key === "NexusPort");
      expect(ports[ports.length - 1]).toEqual({ section: "AccountControl", key: "NexusPort", value: "7000" });
    });
  });

  it("uses the documented fallbacks when the section is missing", async () => {
    renderPage({});
    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByRole("switch", { name: "Start with the app" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("textbox", { name: "Port" })).toHaveValue("5242");
    expect(screen.getByRole("textbox", { name: "Relaunch Delay" })).toHaveValue("30");
    expect(screen.getByRole("textbox", { name: "Launcher Delay" })).toHaveValue("9");
  });

  it("shows the interval of Auto Minimize and the Auto Close options only when on", async () => {
    renderPage(configured);
    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    // Auto Close is on: interval, type and max instances are visible.
    expect(screen.getByRole("button", { name: "Type" })).toHaveTextContent("Global");
    expect(screen.getAllByRole("textbox", { name: "Interval" })).toHaveLength(1);

    await userEvent.click(screen.getByRole("switch", { name: "Minimize Roblox on its own" }));
    await waitFor(() =>
      expect(updates()).toContainEqual({ section: "AccountControl", key: "AutoMinimizeEnabled", value: "true" })
    );
    expect(screen.getAllByRole("textbox", { name: "Interval" })).toHaveLength(2);

    await userEvent.click(screen.getByRole("button", { name: "Type" }));
    await userEvent.click(screen.getByRole("button", { name: "Per Instance" }));
    await waitFor(() =>
      expect(updates()).toContainEqual({ section: "AccountControl", key: "AutoCloseType", value: "0" })
    );

    await userEvent.click(screen.getByRole("switch", { name: "Close Roblox on its own" }));
    await waitFor(() =>
      expect(updates()).toContainEqual({ section: "AccountControl", key: "AutoCloseEnabled", value: "false" })
    );
    expect(screen.queryByRole("textbox", { name: "Max Instances" })).not.toBeInTheDocument();
  });
});

describe("Nexus page: help tab", () => {
  it("shows the address with the live port, or the configured one while stopped", async () => {
    renderPage({ AccountControl: { NexusPort: "6100" } });
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(await screen.findByText("ws://localhost:6100/Nexus")).toBeInTheDocument();

    cleanup();
    backend.status = { running: true, port: 5300, connected_count: 0 };
    renderPage({ AccountControl: { NexusPort: "6100" } });
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(await screen.findByText("ws://localhost:5300/Nexus")).toBeInTheDocument();
  });

  it("lists the client commands", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    for (const command of ["execute <script>", "teleport <placeId> [jobId]", "rejoin", "mute", "unmute", "performance [fps]"]) {
      expect(screen.getByText(command)).toBeInTheDocument();
    }
  });

  it("saves Nexus.lua, copies the path and says where it went", async () => {
    backend.overrides.export_nexus_lua = () => "C:/MultiAlt/Nexus.lua";
    const { store } = renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    await userEvent.click(screen.getByRole("button", { name: "Save Nexus.lua" }));
    await waitFor(() =>
      expect(store.addToast).toHaveBeenCalledWith("Nexus.lua saved in C:/MultiAlt/Nexus.lua (path copied)")
    );
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("C:/MultiAlt/Nexus.lua");
  });

  it("still reports the path when the clipboard refuses, and the folder when there is no path", async () => {
    setClipboard(vi.fn(async () => { throw new Error("denied"); }));
    backend.overrides.export_nexus_lua = () => "C:/MultiAlt/Nexus.lua";
    const { store } = renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    await userEvent.click(screen.getByRole("button", { name: "Save Nexus.lua" }));
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Nexus.lua saved in C:/MultiAlt/Nexus.lua"));

    backend.overrides.export_nexus_lua = () => "  ";
    await userEvent.click(screen.getByRole("button", { name: "Save Nexus.lua" }));
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Nexus.lua saved in the app folder"));

    backend.overrides.export_nexus_lua = () => {
      throw "Nexus is disabled in this build";
    };
    await userEvent.click(screen.getByRole("button", { name: "Save Nexus.lua" }));
    await waitFor(() =>
      expect(store.addToast).toHaveBeenCalledWith("Could not save Nexus.lua: Nexus is disabled in this build")
    );
  });

  it("opens the Nexus documentation of the public repository", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    await userEvent.click(screen.getByRole("button", { name: "Documentation" }));
    expect(open).toHaveBeenCalledWith(`${REPO_URL}/blob/main/docs/features/nexus.md`);
    open.mockRestore();
  });
});
