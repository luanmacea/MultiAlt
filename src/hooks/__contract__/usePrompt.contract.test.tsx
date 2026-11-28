/**
 * B15 contract: the app-wide prompt / confirm dialogs (`PromptProvider`,
 * `usePrompt`, `useConfirm`, `useConfirmWithOptOut`) as callers and users see
 * them (docs/gpl-rewrite/specs/B15-app-shell.md §4.1). Only roles, names and
 * the resolved values are pinned, never markup.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

import { PromptProvider, useConfirm, useConfirmWithOptOut, usePrompt, type ConfirmOptions } from "../usePrompt";

afterEach(cleanup);

type Api = {
  prompt: ReturnType<typeof usePrompt>;
  confirm: ReturnType<typeof useConfirm>;
  confirmWithOptOut: ReturnType<typeof useConfirmWithOptOut>;
};

function Capture({ into }: { into: { current: Api | null } }) {
  const hooks: Api = {
    confirmWithOptOut: useConfirmWithOptOut(),
    prompt: usePrompt(),
    confirm: useConfirm(),
  };
  useEffect(() => {
    into.current = hooks;
  });
  return null;
}

function mount() {
  const api: { current: Api | null } = { current: null };
  render(
    <PromptProvider>
      <Capture into={api} />
    </PromptProvider>
  );
  return api as { current: Api };
}

async function gone() {
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
}

describe("without a provider", () => {
  it("answers with the cancel value at once", async () => {
    const api: { current: Api | null } = { current: null };
    render(<Capture into={api} />);
    await expect(api.current!.prompt("Name?")).resolves.toBeNull();
    await expect(api.current!.confirm("Sure?")).resolves.toBe(false);
    await expect(api.current!.confirmWithOptOut("Sure?")).resolves.toEqual({ confirmed: false, dontShowAgain: false });
  });
});

describe("prompt", () => {
  it("shows the message as a dialog with a text field holding the default, focused and selected", async () => {
    const api = mount();
    void api.current.prompt("Group name 7f3a", "Farm");
    const dialog = await screen.findByRole("dialog", { name: "Group name 7f3a" });
    expect(dialog).toHaveTextContent("Group name 7f3a");
    const field = screen.getByRole("textbox", { name: "Group name 7f3a" }) as HTMLInputElement;
    expect(field.value).toBe("Farm");
    await waitFor(() => expect(field).toHaveFocus());
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(4);
  });

  it("resolves with the typed text on OK", async () => {
    const api = mount();
    const answer = api.current.prompt("Group name 7f3a");
    const field = await screen.findByRole("textbox", { name: "Group name 7f3a" });
    await userEvent.type(field, "Main");
    await userEvent.click(screen.getByRole("button", { name: "OK" }));
    await expect(answer).resolves.toBe("Main");
    await gone();
  });

  it("resolves with the text on Enter and with null on Escape", async () => {
    const api = mount();
    const first = api.current.prompt("Q1 7f3a", "abc");
    fireEvent.keyDown(await screen.findByRole("textbox", { name: "Q1 7f3a" }), { key: "Enter" });
    await expect(first).resolves.toBe("abc");
    await gone();

    const second = api.current.prompt("Q2 7f3a", "abc");
    fireEvent.keyDown(await screen.findByRole("textbox", { name: "Q2 7f3a" }), { key: "Escape" });
    await expect(second).resolves.toBeNull();
  });

  it("resolves with null on Cancel, even with text typed", async () => {
    const api = mount();
    const answer = api.current.prompt("Q 7f3a", "keep");
    await screen.findByRole("textbox", { name: "Q 7f3a" });
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await expect(answer).resolves.toBeNull();
  });

  it("caps the field at maxLength and shows the counter", async () => {
    const api = mount();
    void api.current.prompt("Alias 7f3a", "abc", { maxLength: 10 });
    const field = (await screen.findByRole("textbox", { name: "Alias 7f3a" })) as HTMLInputElement;
    expect(field.maxLength).toBe(10);
    expect(screen.getByText("3/10")).toBeInTheDocument();
    await userEvent.type(field, "de");
    expect(screen.getByText("5/10")).toBeInTheDocument();
  });

  it("shows no counter without maxLength", async () => {
    const api = mount();
    void api.current.prompt("Alias 7f3a", "abc");
    await screen.findByRole("textbox", { name: "Alias 7f3a" });
    expect(screen.queryByText(/^\d+\/\d+$/)).not.toBeInTheDocument();
  });

  it("masks the field when asked (the masked-input class the app styles as dots)", async () => {
    const api = mount();
    void api.current.prompt("Alias 7f3a", "secret", { masked: true });
    const field = await screen.findByRole("textbox", { name: "Alias 7f3a" });
    expect(field).toHaveClass("masked-input");
  });
});

describe("confirm", () => {
  it("is an alert dialog with Cancel and Confirm; the confirm button gets the focus", async () => {
    const api = mount();
    void api.current.confirm("Remove 2 accounts 7f3a?");
    const dialog = await screen.findByRole("alertdialog", { name: "Remove 2 accounts 7f3a?" });
    expect(dialog).toHaveTextContent("Remove 2 accounts 7f3a?");
    const ok = screen.getByRole("button", { name: "Confirm" });
    await waitFor(() => expect(ok).toHaveFocus());
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });

  it("resolves true on Confirm and false on Cancel", async () => {
    const api = mount();
    const yes = api.current.confirm("A 7f3a");
    await userEvent.click(await screen.findByRole("button", { name: "Confirm" }));
    await expect(yes).resolves.toBe(true);
    await gone();

    const no = api.current.confirm("B 7f3a");
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await expect(no).resolves.toBe(false);
  });

  it("answers Enter/Escape pressed on the focused confirm button", async () => {
    const api = mount();
    const yes = api.current.confirm("A 7f3a");
    fireEvent.keyDown(await screen.findByRole("button", { name: "Confirm" }), { key: "Enter" });
    await expect(yes).resolves.toBe(true);
    await gone();

    const no = api.current.confirm("B 7f3a");
    fireEvent.keyDown(await screen.findByRole("button", { name: "Confirm" }), { key: "Escape" });
    await expect(no).resolves.toBe(false);
  });

  it("uses the caller's confirm label and shows the details and the note", async () => {
    const api = mount();
    const options: ConfirmOptions = { confirmLabel: "Close 2 clients", details: ["ann", "bob"], note: "They can rejoin." };
    const answer = api.current.confirm("Close clients 7f3a?", true, options);
    const button = await screen.findByRole("button", { name: "Close 2 clients" });
    expect(screen.queryByRole("button", { name: "Confirm" })).not.toBeInTheDocument();
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual(["ann", "bob"]);
    expect(screen.getByText("They can rejoin.")).toBeInTheDocument();
    await userEvent.click(button);
    await expect(answer).resolves.toBe(true);
  });

  it("shows no list when details is empty", async () => {
    const api = mount();
    void api.current.confirm("A 7f3a", false, { details: [] });
    await screen.findByRole("alertdialog");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });
});

describe("confirmWithOptOut", () => {
  it("defaults to Confirm / Cancel / Don't show this again, unchecked", async () => {
    const api = mount();
    void api.current.confirmWithOptOut("Join online 7f3a?");
    await screen.findByRole("alertdialog", { name: "Join online 7f3a?" });
    expect(screen.getByRole("button", { name: "Confirm" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Don't show this again" })).not.toBeChecked();
  });

  it("reports the checkbox only when confirmed", async () => {
    const api = mount();
    const labels = { confirmLabel: "Join", cancelLabel: "Stay", optOutLabel: "Never ask" };
    const first = api.current.confirmWithOptOut("A 7f3a", labels);
    await userEvent.click(await screen.findByRole("checkbox", { name: "Never ask" }));
    await userEvent.click(screen.getByRole("button", { name: "Join" }));
    await expect(first).resolves.toEqual({ confirmed: true, dontShowAgain: true });
    await gone();

    const second = api.current.confirmWithOptOut("B 7f3a", labels);
    await userEvent.click(await screen.findByRole("checkbox", { name: "Never ask" }));
    await userEvent.click(screen.getByRole("button", { name: "Stay" }));
    await expect(second).resolves.toEqual({ confirmed: false, dontShowAgain: false });
  });

  it("starts unchecked again on the next question", async () => {
    const api = mount();
    const first = api.current.confirmWithOptOut("A 7f3a");
    await userEvent.click(await screen.findByRole("checkbox", { name: "Don't show this again" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await first;
    await gone();
    void api.current.confirmWithOptOut("B 7f3a");
    expect(await screen.findByRole("checkbox", { name: "Don't show this again" })).not.toBeChecked();
  });

  it("answers Enter on the confirm button", async () => {
    const api = mount();
    const answer = api.current.confirmWithOptOut("A 7f3a");
    fireEvent.keyDown(await screen.findByRole("button", { name: "Confirm" }), { key: "Enter" });
    await expect(answer).resolves.toEqual({ confirmed: true, dontShowAgain: false });
  });
});
