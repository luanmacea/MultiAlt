import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { useConfirmChanges } from "./ConfirmChangesDialog";
import type { PreviewChange } from "../../utils/changePreview";

// "Review the changes" (dono, 05/12/2026): nada é aplicado antes do "Apply", e
// o "Cancel" não muda nada.
const CHANGES: PreviewChange[] = [
  { id: "s1", scope: "setting", label: "General › MaxFps", key: "General › MaxFps", before: "60", after: "30" },
  { id: "a1", scope: "account", label: "CpuCap", key: "CpuCap", account: "Farm", before: null, after: "1" },
  { id: "s2", scope: "setting", label: "Unlock FPS", key: "General › UnlockFPS", before: "false", after: "true" },
];

function Caller({ apply, changes = CHANGES }: { apply: () => void; changes?: PreviewChange[] }) {
  const confirm = useConfirmChanges();
  const [answer, setAnswer] = useState("none");
  return (
    <>
      <button
        onClick={async () => {
          const ok = await confirm.ask({ title: "Review the changes", changes });
          setAnswer(String(ok));
          if (ok) apply();
        }}
      >
        Optimize
      </button>
      <span data-testid="answer">{answer}</span>
      {confirm.dialog}
    </>
  );
}

afterEach(cleanup);

describe("ConfirmChangesDialog", () => {
  it("shows every change as old value to new value, with the account name, and applies nothing yet", async () => {
    const apply = vi.fn();
    render(<Caller apply={apply} />);
    await userEvent.click(screen.getByText("Optimize"));
    const dialog = await screen.findByTestId("confirm-changes-dialog");
    const rows = within(dialog).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText("General › MaxFps")).toBeInTheDocument();
    expect(within(rows[0]).getByTestId("confirm-changes-before")).toHaveTextContent("60");
    expect(within(rows[0]).getByTestId("confirm-changes-after")).toHaveTextContent("30");
    expect(within(rows[1]).getByText("Account: Farm")).toBeInTheDocument();
    expect(within(rows[1]).getByTestId("confirm-changes-before")).toHaveTextContent("not set");
    // Interruptor como On/Off, com a chave do INI só no tooltip.
    expect(within(rows[2]).getByTestId("confirm-changes-before")).toHaveTextContent("Off");
    expect(within(rows[2]).getByTestId("confirm-changes-after")).toHaveTextContent("On");
    expect(within(rows[2]).getByText("Unlock FPS")).toHaveAttribute("title", "General › UnlockFPS");
    expect(apply).not.toHaveBeenCalled();
  });

  it("Cancel closes and changes nothing", async () => {
    const apply = vi.fn();
    render(<Caller apply={apply} />);
    await userEvent.click(screen.getByText("Optimize"));
    await userEvent.click(await screen.findByTestId("confirm-changes-cancel"));
    await waitFor(() => expect(screen.getByTestId("answer")).toHaveTextContent("false"));
    await waitFor(() => expect(screen.queryByTestId("confirm-changes-dialog")).toBeNull());
    expect(apply).not.toHaveBeenCalled();
  });

  it("Escape cancels too", async () => {
    const apply = vi.fn();
    render(<Caller apply={apply} />);
    await userEvent.click(screen.getByText("Optimize"));
    await screen.findByTestId("confirm-changes-dialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByTestId("answer")).toHaveTextContent("false"));
    expect(apply).not.toHaveBeenCalled();
  });

  it("Apply confirms, and only then the caller applies", async () => {
    const apply = vi.fn();
    render(<Caller apply={apply} />);
    await userEvent.click(screen.getByText("Optimize"));
    await userEvent.click(await screen.findByTestId("confirm-changes-apply"));
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("answer")).toHaveTextContent("true");
  });

  it("with nothing to change, says so and Apply is disabled", async () => {
    const apply = vi.fn();
    render(<Caller apply={apply} changes={[]} />);
    await userEvent.click(screen.getByText("Optimize"));
    expect(await screen.findByTestId("confirm-changes-empty")).toBeInTheDocument();
    expect(screen.getByTestId("confirm-changes-apply")).toBeDisabled();
  });
});
