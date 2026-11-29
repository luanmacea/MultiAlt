import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { AnnouncementBanner } from "./AnnouncementBanner";
import {
  ANNOUNCEMENTS_DISMISSED_KEY,
  ANNOUNCEMENTS_FIRST_DELAY_MS,
  ANNOUNCEMENTS_REFRESH_MS,
  KEY_NOTICES_POLL_MS,
  announceAnnouncementsSetting,
  type Announcement,
} from "../../announcements";
import i18n from "../../i18n";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

const NOW = new Date(2026, 10, 27, 12, 0).getTime();
const calls = (cmd: string) => invokeMock.mock.calls.filter((c) => c[0] === cmd);

let items: Announcement[] = [];
let keyItems: Announcement[] = [];
let setting: string | null = null;

function notice(id: string, extra: Partial<Announcement> = {}): Announcement {
  return { id, text: { en: `English ${id}`, pt: `Portugues ${id}` }, url: null, endsAt: null, ...extra };
}

async function openAfterFirstDelay() {
  render(<AnnouncementBanner visible />);
  await act(async () => {}); // the setting read settles, then the first-delay timer exists
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ANNOUNCEMENTS_FIRST_DELAY_MS + 10);
  });
}

beforeEach(async () => {
  resetTauriMocks();
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.setSystemTime(NOW);
  items = [];
  keyItems = [];
  setting = null;
  await i18n.changeLanguage("en");
  setInvokeHandler((cmd) => {
    if (cmd === "get_setting") return setting;
    if (cmd === "get_announcements") return items;
    if (cmd === "get_key_notices") return keyItems;
    return undefined;
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("AnnouncementBanner", () => {
  it("does not ask for anything before the first delay (off the startup path)", async () => {
    items = [notice("ann_1")];
    render(<AnnouncementBanner visible />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ANNOUNCEMENTS_FIRST_DELAY_MS - 100);
    });
    expect(calls("get_announcements")).toHaveLength(0);
    expect(screen.queryByTestId("announcement-banner")).toBeNull();
  });

  it("shows the newest notice after the first delay", async () => {
    items = [notice("ann_2"), notice("ann_1")];
    await openAfterFirstDelay();
    expect(screen.getByTestId("announcement-banner")).toHaveTextContent("English ann_2");
    expect(calls("get_announcements")).toHaveLength(1);
  });

  it("asks again every 6 hours while open", async () => {
    await openAfterFirstDelay();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ANNOUNCEMENTS_REFRESH_MS);
    });
    expect(calls("get_announcements")).toHaveLength(2);
  });

  it("uses the UI language and falls back to English", async () => {
    items = [notice("ann_1", { text: { en: "Only English", pt: "So portugues" } })];
    await i18n.changeLanguage("pt");
    await openAfterFirstDelay();
    expect(screen.getByTestId("announcement-banner")).toHaveTextContent("So portugues");
    cleanup();
    await i18n.changeLanguage("es");
    await openAfterFirstDelay();
    expect(screen.getByTestId("announcement-banner")).toHaveTextContent("Only English");
  });

  it("dismiss remembers the id: the same notice does not come back, a new id does", async () => {
    items = [notice("ann_1")];
    await openAfterFirstDelay();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("announcement-banner")).toBeNull();
    expect(localStorage.getItem(ANNOUNCEMENTS_DISMISSED_KEY)).toContain("ann_1");
    cleanup();
    await openAfterFirstDelay();
    expect(screen.queryByTestId("announcement-banner")).toBeNull();
    items = [notice("ann_2"), notice("ann_1")];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ANNOUNCEMENTS_REFRESH_MS);
    });
    expect(screen.getByTestId("announcement-banner")).toHaveTextContent("English ann_2");
  });

  it("hides a notice whose endsAt has passed", async () => {
    items = [notice("ann_1", { endsAt: NOW - 1 })];
    await openAfterFirstDelay();
    expect(screen.queryByTestId("announcement-banner")).toBeNull();
  });

  it("has the Open button only with a url, and it goes through the Rust command", async () => {
    items = [notice("ann_1", { url: "https://discord.gg/abc" })];
    await openAfterFirstDelay();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(calls("open_announcement_link")[0]?.[1]).toEqual({ url: "https://discord.gg/abc" });
    cleanup();
    items = [notice("ann_2")];
    await openAfterFirstDelay();
    expect(screen.getByTestId("announcement-banner")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
  });

  it("the setting off hides the banner and never calls the command", async () => {
    setting = "false";
    items = [notice("ann_1")];
    await openAfterFirstDelay();
    expect(calls("get_announcements")).toHaveLength(0);
    expect(screen.queryByTestId("announcement-banner")).toBeNull();
  });

  it("turning the setting off while open hides it; turning it on asks again", async () => {
    items = [notice("ann_1")];
    await openAfterFirstDelay();
    expect(screen.getByTestId("announcement-banner")).toBeInTheDocument();
    act(() => announceAnnouncementsSetting(false));
    expect(screen.queryByTestId("announcement-banner")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ANNOUNCEMENTS_REFRESH_MS);
    });
    expect(calls("get_announcements")).toHaveLength(1);
    act(() => announceAnnouncementsSetting(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ANNOUNCEMENTS_FIRST_DELAY_MS + 10);
    });
    expect(calls("get_announcements")).toHaveLength(2);
    expect(screen.getByTestId("announcement-banner")).toBeInTheDocument();
  });

  it("a failing command shows nothing and does not throw", async () => {
    setInvokeHandler((cmd) => {
      if (cmd === "get_announcements") throw new Error("boom");
      return null;
    });
    await openAfterFirstDelay();
    expect(screen.queryByTestId("announcement-banner")).toBeNull();
  });

  it("stays out of the way when not visible (other pages)", async () => {
    items = [notice("ann_1")];
    render(<AnnouncementBanner visible={false} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ANNOUNCEMENTS_FIRST_DELAY_MS + 10);
    });
    expect(screen.queryByTestId("announcement-banner")).toBeNull();
  });

  it("a notice sent only to this PC's key shows before the public ones, and a new one shows up within 10 minutes", async () => {
    items = [notice("ann_public")];
    keyItems = [notice("ann_mine")];
    await openAfterFirstDelay();
    expect(screen.getByTestId("announcement-banner")).toHaveTextContent("English ann_mine");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.getByTestId("announcement-banner")).toHaveTextContent("English ann_public");
    keyItems = [notice("ann_mine"), notice("ann_new")];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(KEY_NOTICES_POLL_MS + 10);
    });
    expect(screen.getByTestId("announcement-banner")).toHaveTextContent("English ann_new");
    expect(calls("get_announcements")).toHaveLength(1);
  });

  it("with announcements turned off, the key notices are not read either", async () => {
    setting = "false";
    keyItems = [notice("ann_mine")];
    await openAfterFirstDelay();
    expect(calls("get_key_notices")).toHaveLength(0);
    expect(screen.queryByTestId("announcement-banner")).toBeNull();
  });
});
