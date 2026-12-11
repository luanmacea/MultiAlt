import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { BatchPanel } from "./BatchPanel";
import { IDLE_BATCH } from "./shared";

afterEach(cleanup);

function renderPanel(nextAtMs: number | null) {
  render(
    <BatchPanel
      batch={{ ...IDLE_BATCH, running: true, total: 3, done: 1, nextAtMs }}
      cancelling={false}
      onCancel={() => {}}
      onDismiss={() => {}}
      accountName={() => "x"}
      avatarName={() => null}
      headshot={() => undefined}
    />
  );
}

/** Investigação das contas trancadas (06/12/2026): pausa sorteada entre as contas do lote. */
describe("BatchPanel — pausa entre contas", () => {
  it("shows when the next account starts during the pause", () => {
    renderPanel(Date.now() + 42_000);
    expect(screen.getByText(/Next account in 0:4[12]/)).toBeInTheDocument();
  });

  it("says starting when there is no pause", () => {
    renderPanel(null);
    expect(screen.getByText("Starting...")).toBeInTheDocument();
  });
});
