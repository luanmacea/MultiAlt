import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
// Build grátis: o guarda-roupa e o código de roupa são PRO desde 05/12/2026 (dono).
vi.mock("../../../pro/edition", () => ({ IS_PRO_BUILD: false }));

import { AvatarTab } from "./AvatarTab";
import { makeAccount, setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks } from "../../../test-utils/tauriMocks";
import { resetPlansRequest, takePlansNavigation } from "../../../pro/upgradeDialogState";

const ACCOUNT = makeAccount({ UserID: 4242, Username: "alt-default" });

function section(title: string): HTMLElement {
  const heading = screen.getByRole("heading", { name: new RegExp(`^${title}`) });
  return heading.closest("section") as HTMLElement;
}

beforeEach(() => {
  resetTauriMocks();
  resetPlansRequest();
  setStore({ accounts: [ACCOUNT], selectedAccounts: [ACCOUNT] });
});
afterEach(cleanup);

describe("Avatar tab in the free build", () => {
  for (const [title, code] of [
    ["Wardrobe", "avatar_wardrobe"],
    ["Outfit code", "outfit_codes"],
  ] as const) {
    it(`shows ${title} locked, with the PRO badge next to its name and the way to PRO`, async () => {
      render(<AvatarTab account={ACCOUNT} />);
      const box = section(title);
      const badge = within(box).getByTestId("pro-badge");
      expect(badge).toHaveAttribute("data-pro-feature", code);
      expect(within(box).getAllByTestId("pro-badge")).toHaveLength(1);
      expect(within(box).getByTestId(`pro-locked-${code}`)).toBeInTheDocument();
      await userEvent.click(within(box).getByRole("button", { name: "Unlock with PRO" }));
      expect(takePlansNavigation()?.feature).toBe(code);
    });
  }

  it("never calls the wardrobe or outfit code commands", async () => {
    render(<AvatarTab account={ACCOUNT} />);
    expect(screen.queryByRole("button", { name: "Accessories" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Check code" })).toBeNull();
    const avatarCommands = invokeMock.mock.calls.filter((c) => /^avatar_(worn|inventory|wear_item|restore_worn|code_)/.test(String(c[0])));
    expect(avatarCommands).toEqual([]);
  });
});
