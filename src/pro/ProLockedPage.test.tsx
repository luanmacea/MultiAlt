import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ProLockedPage } from "./ProLockedPage";
import { PRO_FEATURES } from "./catalog";
import { resetPlansRequest, usePlansRequest } from "./upgradeDialogState";

/** Mostra o pedido da página Plans, para o teste ver para onde o botão apontou. */
function DialogProbe() {
  const request = usePlansRequest();
  return <div data-testid="probe">{request ? `open:${request.feature}` : "closed"}</div>;
}

afterEach(() => {
  act(() => resetPlansRequest());
  cleanup();
});

describe("ProLockedPage", () => {
  it("shows the feature name, its description and the PRO badge", () => {
    render(<ProLockedPage feature="live" />);
    const info = PRO_FEATURES.find((f) => f.code === "live")!;
    expect(screen.getByTestId("pro-locked-live")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: new RegExp(info.title) })).toBeInTheDocument();
    expect(screen.getByText(info.description)).toBeInTheDocument();
    expect(screen.getByTestId("pro-badge")).toBeInTheDocument();
  });

  it("opens the Plans page pointing at this feature", async () => {
    render(
      <>
        <ProLockedPage feature="avatars" />
        <DialogProbe />
      </>,
    );
    expect(screen.getByTestId("probe")).toHaveTextContent("closed");
    await userEvent.click(screen.getByRole("button", { name: "Unlock with PRO" }));
    expect(screen.getByTestId("probe")).toHaveTextContent("open:avatars");
  });
});
