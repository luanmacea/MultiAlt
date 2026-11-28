import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CardJoinButton, FaceStack, ServerCard, ServerCardGrid, ServerIdButton } from "./ServerCard";

afterEach(cleanup);

describe("FaceStack", () => {
  it("shows at most five faces and a +N with the rest of the players", () => {
    const faces = Array.from({ length: 7 }, (_, i) => ({ key: `t${i}`, src: `https://img/${i}` }));
    const { container } = render(<FaceStack faces={faces} playing={20} />);
    expect(container.querySelectorAll("img")).toHaveLength(5);
    expect(screen.getByRole("img", { name: "15 more players" })).toHaveTextContent("+15");
  });

  it("draws a loading face, a silhouette and a friend ring differently", () => {
    const { container } = render(
      <FaceStack
        faces={[
          { key: "a", src: undefined },
          { key: "b", src: null },
          { key: "c", src: "https://img/c", label: "Ana", friend: true },
        ]}
        playing={3}
      />
    );
    const faces = container.querySelectorAll(".srv-face");
    expect(faces[0]).toHaveAttribute("data-loading", "true");
    expect(faces[1].querySelector("svg")).not.toBeNull();
    expect(screen.getByRole("img", { name: "Ana" })).toHaveAttribute("data-friend", "true");
    expect(screen.queryByRole("img", { name: /more players/ })).toBeNull();
  });

  it("shows one neutral people icon when there is no face to show", () => {
    const { container } = render(<FaceStack faces={[]} playing={12} />);
    expect(container.querySelector('.srv-faces[data-empty="true"]')).not.toBeNull();
    expect(container.querySelectorAll(".srv-face")).toHaveLength(1);
  });
});

describe("ServerIdButton", () => {
  it("shows the short ID and copies the whole Job ID", async () => {
    const onCopy = vi.fn();
    render(<ServerIdButton jobId="b0a84f25-1c2d-4e5f-9a8b-7c6d5e4f3a2b" onCopy={onCopy} />);
    const button = screen.getByRole("button", { name: "Copy the Job ID" });
    expect(button).toHaveTextContent("ID: b0a8-4f25");
    await userEvent.setup().click(button);
    expect(onCopy).toHaveBeenCalledWith("b0a84f25-1c2d-4e5f-9a8b-7c6d5e4f3a2b");
  });
});

describe("ServerCard", () => {
  it("shows the occupancy only when it is known", () => {
    render(
      <ServerCardGrid label="Servers">
        <ServerCard
          testId="known"
          occupancy={{ playing: 15, maxPlayers: 25, incoming: 1, fits: true }}
          action={<CardJoinButton onClick={() => {}} />}
        />
        <ServerCard testId="unknown" occupancy={null} action={<CardJoinButton onClick={() => {}} busy />} />
      </ServerCardGrid>
    );
    expect(screen.getByTestId("known")).toHaveTextContent("15 of 25 people max");
    expect(screen.getByTestId("known").querySelector(".srv-meter")).not.toBeNull();
    expect(screen.getByTestId("unknown").querySelector(".srv-meter")).toBeNull();
    expect(screen.getByTestId("unknown")).toHaveTextContent("Joining...");
    expect(screen.getByRole("list", { name: "Servers" })).toBeInTheDocument();
  });
});
