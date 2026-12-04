import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));

import { SavedVipLinks } from "./SavedVipLinks";
import { saveFavorites } from "../server-list/types";
import { renderWithStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks } from "../../test-utils/tauriMocks";

beforeEach(() => {
  resetTauriMocks();
  localStorage.clear();
});
afterEach(cleanup);

/** 03/12/2026: o link "dadwad" salvo aparecia normal. O aviso de formato vale nas duas builds e nunca tira o Join. */
describe("Saved VIP links in the free build", () => {
  it("flags a saved link that is not a VIP link, and Join still works", async () => {
    saveFavorites([
      { placeId: 606849621, name: "Jailbreak", iconUrl: null, addedAt: 1, vipServers: [{ id: "v1", name: "Bad", link: "dadwad" }] },
    ]);
    const onJoinVip = vi.fn();
    renderWithStore(<SavedVipLinks placeId={606849621} name="Jailbreak" iconUrl={null} onJoinVip={onJoinVip} />);
    const section = await screen.findByRole("region", { name: "Saved VIP links" });
    expect(within(section).getByTestId("vip-status-format")).toHaveTextContent("Not a private server link or VIP code");
    const join = within(section).getByRole("button", { name: "Join Bad" });
    expect(join).toBeEnabled();
    await userEvent.click(join);
    expect(onJoinVip).toHaveBeenCalledWith(expect.objectContaining({ placeId: 606849621 }), expect.objectContaining({ link: "dadwad" }));
    expect(invokeMock).not.toHaveBeenCalledWith("check_vip_links", expect.anything());
  });

  it("refuses to save a bare word as a VIP link", async () => {
    saveFavorites([{ placeId: 606849621, name: "Jailbreak", iconUrl: null, addedAt: 1, vipServers: [] }]);
    renderWithStore(<SavedVipLinks placeId={606849621} name="Jailbreak" iconUrl={null} />);
    const section = await screen.findByRole("region", { name: "Saved VIP links" });
    await userEvent.click(within(section).getByRole("button", { name: "Add VIP Server" }));
    await userEvent.type(within(section).getByLabelText("Private server link or VIP code"), "dadwad");
    await userEvent.click(within(section).getByRole("button", { name: "Save" }));
    expect(within(section).getByText("That doesn't look like a private server link or VIP code.")).toBeInTheDocument();
  });
});
