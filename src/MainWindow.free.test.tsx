import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("./test-utils/tauriMocks")).tauriCoreMock());
vi.mock("./App", () => ({ default: () => <div data-testid="app-root" /> }));
// A build grátis.
vi.mock("./pro/edition", () => ({ IS_PRO_BUILD: false }));
// O exe instalado também é o grátis (o portão, a linha da licença e a edição seguem este).
vi.mock("./pro/compiledEdition", () => ({ PRO_COMPILED: false }));

import { MainWindow } from "./MainWindow";
import { invokeMock, resetTauriMocks } from "./test-utils/tauriMocks";

beforeEach(resetTauriMocks);
afterEach(cleanup);

describe("Main window in the free build", () => {
  it("is the app as always: no key screen, no license check before it", () => {
    render(<MainWindow />);
    // Na hora, sem esperar nada carregar.
    expect(screen.getByTestId("app-root")).toBeInTheDocument();
    expect(screen.queryByTestId("license-gate-screen")).toBeNull();
    expect(screen.queryByTestId("license-gate-loading")).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
