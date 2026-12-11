import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { LoadingScreen } from "./LoadingScreen";

const css = readFileSync("src/index.css", "utf8");
const source = readFileSync("src/components/layout/LoadingScreen.tsx", "utf8");

describe("LoadingScreen", () => {
  it("keeps the Loading... text and hides the decoration from assistive tech", () => {
    const { container } = render(<LoadingScreen label="Loading..." />);
    expect(screen.getByText("Loading...")).toBeInTheDocument();
    expect(container.querySelector(".app-loading-ring")).toHaveAttribute("aria-hidden", "true");
  });

  it("is CSS only: no timers, no minimum time", () => {
    expect(source).not.toMatch(/setTimeout|setInterval|requestAnimationFrame|useEffect/);
  });

  it("stops the spinner under prefers-reduced-motion", () => {
    const block = css.slice(css.indexOf("/* wave8-visual:start */"), css.indexOf("/* wave8-visual:end */"));
    expect(block).toMatch(/prefers-reduced-motion: reduce[\s\S]*\.app-loading-ring[\s\S]*animation: none/);
  });
});
