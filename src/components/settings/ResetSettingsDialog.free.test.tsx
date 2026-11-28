import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

// Build grátis: o reset não mexe nas opções PRO, e a confirmação diz isso.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));

import { ResetSettingsDialog } from "./ResetSettingsDialog";

afterEach(cleanup);

describe("ResetSettingsDialog (free build)", () => {
  it("lists the PRO options among what is kept and offers no PRO gate", () => {
    render(<ResetSettingsDialog open busy={false} onCancel={() => {}} onConfirm={() => {}} />);
    expect(screen.getByText("PRO options")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset to default" })).toBeEnabled();
  });
});
