/**
 * B04 contract: the Missing Assets dialog (`MissingAssetsDialog`), opened when
 * an outfit could not be worn because the account lacks items. It spends
 * Robux, so the rule that matters most: **nothing is bought without the
 * person confirming, and the purchase carries the price and seller it showed**.
 * See docs/gpl-rewrite/specs/B04-versions-windows-optimization.md, §11.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());

import { MissingAssetsDialog } from "../../dialogs/MissingAssetsDialog";
import { PromptProvider } from "../../../hooks/usePrompt";
import { setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";

const DETAILS: Record<number, unknown> = {
  11: { Id: 11, Name: "Red Cap", IsForSale: true, PriceInRobux: 25, ProductId: 9011, Creator: { Id: 77 } },
  12: { Id: 12, Name: "Old Shirt", IsForSale: false, PriceInRobux: null, ProductId: null, Creator: { Id: 78 } },
};

let purchase: () => unknown = () => ({ purchased: true, errorMsg: null });

beforeEach(() => {
  resetTauriMocks();
  purchase = () => ({ purchased: true, errorMsg: null });
  setInvokeHandler((cmd, args) => {
    const a = args as Record<string, unknown> | undefined;
    if (cmd === "get_asset_thumbnails") return [{ targetId: 11, imageUrl: "https://t/11.png" }, { targetId: 13, imageUrl: null }];
    if (cmd === "get_asset_details") {
      const d = DETAILS[a?.assetId as number];
      if (!d) throw "not found";
      return d;
    }
    if (cmd === "purchase_product") return purchase();
    return undefined;
  });
});

afterEach(cleanup);

function open(withPrompt: boolean, assetIds = [11, 12, 13]) {
  const store = setStore({ missingAssets: { userId: 5, username: "alpha", assetIds }, hideUsernames: false, hiddenNameLetters: 0 });
  render(withPrompt ? <PromptProvider><MissingAssetsDialog /></PromptProvider> : <MissingAssetsDialog />);
  return store;
}

describe("MissingAssetsDialog contract", () => {
  it("loads thumbnails once and details asset by asset, with the account's id", async () => {
    open(false);
    expect(screen.getByText("Items alpha does not own")).toBeInTheDocument();
    expect(screen.getByText("Getting the item details...")).toBeInTheDocument();
    expect(await screen.findByText("Red Cap")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("get_asset_thumbnails", { assetIds: [11, 12, 13], size: "75x75", userId: 5 });
    for (const assetId of [11, 12, 13]) {
      expect(invokeMock).toHaveBeenCalledWith("get_asset_details", { assetId, userId: 5 });
    }
    expect(screen.getByText("R$ 25")).toBeInTheDocument();
    expect(screen.getByText("Old Shirt")).toBeInTheDocument();
    // An asset whose details failed still shows, by id, not for sale.
    expect(screen.getByText("Asset 13")).toBeInTheDocument();
    expect(screen.getAllByText("Not on sale")).toHaveLength(2);
    // Only an item for sale with a product id can be bought.
    expect(screen.getAllByRole("button", { name: "Buy" })).toHaveLength(1);
  });

  it("never buys without a confirmation", async () => {
    open(false);
    await userEvent.click(await screen.findByRole("button", { name: "Buy" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(invokeMock).not.toHaveBeenCalledWith("purchase_product", expect.anything());
  });

  it("asks with the name and price, then buys at that price from that seller", async () => {
    const store = open(true);
    await userEvent.click(await screen.findByRole("button", { name: "Buy" }));
    expect(await screen.findByText('Spend R$ 25 on "Red Cap"?')).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("purchase_product", {
        userId: 5,
        productId: 9011,
        expectedPrice: 25,
        expectedSellerId: 77,
      })
    );
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Purchased Red Cap"));
  });

  it("cancelling the question buys nothing", async () => {
    open(true);
    await userEvent.click(await screen.findByRole("button", { name: "Buy" }));
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await new Promise((r) => setTimeout(r, 300));
    expect(invokeMock).not.toHaveBeenCalledWith("purchase_product", expect.anything());
  });

  it("a refused purchase shows the reason, a thrown one the error", async () => {
    purchase = () => ({ purchased: false, errorMsg: "Price changed" });
    const store = open(true);
    await userEvent.click(await screen.findByRole("button", { name: "Buy" }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Price changed"));
    cleanup();

    purchase = () => {
      throw "network";
    };
    const store2 = open(true);
    await userEvent.click(await screen.findByRole("button", { name: "Buy" }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(store2.addToast).toHaveBeenCalledWith("Error: network"));
  });

  it("closing clears the store's request", async () => {
    const store = open(false);
    await screen.findByText("Red Cap");
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(store.setMissingAssets).toHaveBeenCalledWith(null));
  });

  it("renders nothing without a request", () => {
    setStore({ missingAssets: null });
    const { container } = render(<MissingAssetsDialog />);
    expect(container).toBeEmptyDOMElement();
  });
});
