import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { ProLockedRow } from "./ProLockedRow";
import { ProLockedSetting } from "./ProLockedSetting";

const INDEX_CSS = readFileSync(path.resolve(__dirname, "../index.css"), "utf8");

afterEach(cleanup);

/**
 * Pedido do dono (14/11/2026): na grátis, a opção travada num cartão estreito
 * (Session, duas colunas) espremia a descrição numa coluna de oito linhas, com
 * o botão "Unlock with PRO" ao lado, e o interruptor travado aparecia só como
 * uma bolinha por cima do título. Agora o botão desce quando falta espaço e o
 * interruptor tem a largura dele.
 */
describe("locked PRO rows in narrow cards", () => {
  it("wraps the unlock button below the text instead of squeezing it (ProLockedSetting)", () => {
    render(<ProLockedSetting feature="session_history" label="Reconnect accounts that drop" description="Reopens an account." />);
    const row = screen.getByTestId("pro-locked-setting-session_history");
    expect(row.className).toMatch(/flex-wrap/);
    // O texto tem um mínimo (15rem) e fica junto do interruptor.
    const text = screen.getByText("Reopens an account.").closest("span.min-w-0")!.parentElement!;
    expect(text.className).toMatch(/flex-\[1_1_15rem\]/);
    expect(text).toContainElement(screen.getByRole("switch"));
  });

  it("wraps the unlock button below the text instead of squeezing it (ProLockedRow)", () => {
    render(<ProLockedRow feature="background_windows" />);
    const row = screen.getByTestId("pro-locked-row-background_windows");
    expect(row.className).toMatch(/flex-wrap/);
    expect(row.firstElementChild!.className).toMatch(/flex-\[1_1_15rem\]/);
  });

  it("gives the locked switch (a span) its own width", () => {
    const rule = INDEX_CSS.match(/\n\s*\.ui-switch\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![1]).toMatch(/display:\s*inline-block/);
  });
});
