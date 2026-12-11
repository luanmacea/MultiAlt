import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/window", async () => (await import("../../test-utils/tauriMocks")).tauriWindowMock());
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "2.3.0" }));

const label = vi.hoisted(() => ({ value: "v3.0.2 + test abc1234" }));
vi.mock("../../buildInfo", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../buildInfo")>()),
  get TEST_BUILD_LABEL() {
    return label.value;
  },
}));

import { TitleBar } from "./TitleBar";
import { appTitle } from "../../buildInfo";
import { resetTauriMocks, windowMock } from "../../test-utils/tauriMocks";

beforeEach(resetTauriMocks);
afterEach(cleanup);

describe("test build window title", () => {
  it("names the app MultiAlt TESTE only in a test build", () => {
    expect(appTitle("v3.0.2 + test abc1234")).toBe("MultiAlt TESTE");
    expect(appTitle("")).toBe("MultiAlt");
  });

  it("a test build says TESTE in the title bar and in the OS window title", async () => {
    label.value = "v3.0.2 + test abc1234";
    render(<TitleBar />);
    expect(screen.getByText("MultiAlt TESTE")).toBeInTheDocument();
    await waitFor(() => expect(windowMock.setTitle).toHaveBeenCalledWith(expect.stringMatching(/^MultiAlt TESTE/)));
  });

  it("a release build keeps the title and never touches the OS window title", async () => {
    label.value = "";
    render(<TitleBar />);
    expect(screen.getByText("MultiAlt")).toBeInTheDocument();
    expect(screen.queryByText(/TESTE/)).toBeNull();
    await Promise.resolve();
    expect(windowMock.setTitle).not.toHaveBeenCalled();
  });
});
