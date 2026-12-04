import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { SetupGuide, type SetupStep } from "./SetupGuide";

afterEach(cleanup);

function step(id: string, state: SetupStep["state"], extra: Partial<SetupStep> = {}): SetupStep {
  return {
    id,
    title: `Step ${id}`,
    description: `Why ${id}`,
    summary: `Done ${id}`,
    state,
    children: <button type="button">Action {id}</button>,
    ...extra,
  };
}

function stepItem(id: string) {
  return screen.getByTestId(`setup-step-${id}`);
}

describe("SetupGuide", () => {
  it("counts what is done and opens only the first step still to do", () => {
    render(<SetupGuide title="Set up" steps={[step("a", "done"), step("b", "todo"), step("c", "todo")]} />);
    expect(screen.getByText("1 of 3 done")).toBeInTheDocument();
    expect(stepItem("b")).toHaveAttribute("data-current", "true");
    expect(screen.getByRole("button", { name: "Action b" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Action c" })).not.toBeInTheDocument();
    // O passo pronto vira uma linha com o resumo e o "Change".
    expect(screen.getByText("Done a")).toBeInTheDocument();
    expect(screen.queryByText("Why a")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change" })).toBeInTheDocument();
  });

  it("reopens a finished step with Change, and any step opens from its title", async () => {
    render(<SetupGuide title="Set up" steps={[step("a", "done"), step("b", "todo"), step("c", "todo")]} />);
    await userEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(screen.getByRole("button", { name: "Action a" })).toBeInTheDocument();

    const titleC = screen.getByRole("button", { name: /Step c/ });
    expect(titleC).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(titleC);
    expect(titleC).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Action c" })).toBeInTheDocument();
  });

  it("closes a finished step by itself and opens the next one", () => {
    const { rerender } = render(<SetupGuide title="Set up" steps={[step("a", "todo"), step("b", "todo")]} />);
    expect(screen.getByRole("button", { name: "Action a" })).toBeInTheDocument();
    rerender(<SetupGuide title="Set up" steps={[step("a", "done"), step("b", "todo")]} />);
    expect(screen.queryByRole("button", { name: "Action a" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Action b" })).toBeInTheDocument();
  });

  /** A senha chegava a 6 letras e o passo fechava no meio da digitação, levando o campo junto. */
  it("keeps a confirm step open, field and all, until Continue", async () => {
    function Typing() {
      const [value, setValue] = useState("");
      const steps: SetupStep[] = [
        step("pw", value.length >= 3 ? "done" : "todo", {
          confirm: true,
          children: <input aria-label="Password" value={value} onChange={(e) => setValue(e.target.value)} />,
        }),
        step("next", "todo"),
      ];
      return <SetupGuide title="Set up" steps={steps} />;
    }
    render(<Typing />);
    const field = screen.getByRole("textbox", { name: "Password" });
    await userEvent.type(field, "abcdef");
    // Continua o mesmo campo, com tudo o que foi digitado.
    expect(screen.getByRole("textbox", { name: "Password" })).toBe(field);
    expect(field).toHaveValue("abcdef");
    expect(screen.queryByRole("button", { name: "Action next" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.queryByRole("textbox", { name: "Password" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Action next" })).toBeInTheDocument();
  });

  it("shows the ready line only when every step is done", () => {
    const { rerender } = render(
      <SetupGuide title="Set up" steps={[step("a", "done"), step("b", "todo")]} ready={<p>All set</p>} />
    );
    expect(screen.queryByText("All set")).not.toBeInTheDocument();
    rerender(<SetupGuide title="Set up" steps={[step("a", "done"), step("b", "done")]} ready={<p>All set</p>} />);
    expect(screen.getByText("All set")).toBeInTheDocument();
    expect(screen.getByText("2 of 2 done")).toBeInTheDocument();
  });
});
