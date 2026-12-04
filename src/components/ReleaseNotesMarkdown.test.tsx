/**
 * Decisões do dono sobre as esquisitices do desenho das notas (D3 da spec B12,
 * 15/11/2026). O golden do contrato cobre os casos dele; aqui ficam os que só
 * existem por causa da decisão.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { renderReleaseNotes } from "./ReleaseNotesMarkdown";

afterEach(() => cleanup());

// Uma linha por argumento: com tag, quebra e tag na mesma linha, a varredura de
// escape em texto JSX do locales.test lê a quebra como texto JSX.
const joinLines = (...parts: string[]) => parts.join("\n");

function textOf(source: string): string {
  const view = render(<div data-testid="notes">{renderReleaseNotes(source)}</div>);
  const text = view.getByTestId("notes").textContent ?? "";
  view.unmount();
  return text;
}

describe("release notes — owner decisions (D3)", () => {
  it("a paragraph line with <https://…> keeps its text and links the address", () => {
    render(<div>{renderReleaseNotes("Read the guide at <https://example.test/guide> first.")}</div>);
    const link = screen.getByRole("link", { name: "https://example.test/guide" });
    expect(link).toHaveAttribute("href", "https://example.test/guide");
    expect(link.closest("p")).toHaveTextContent("Read the guide at https://example.test/guide first.");
  });

  it("a paragraph line with < and a letter in the middle keeps its text", () => {
    expect(textOf("Press <ctrl> and C to copy.")).toBe("Press <ctrl> and C to copy.");
    expect(textOf("First line\nsecond line has a<b and goes on")).toBe("First line second line has a<b and goes on");
  });

  it("a line that starts with a tag is still dropped, opening or closing", () => {
    expect(textOf(joinLines("<details>", "<summary>Technical details</summary>", "", "Visible", "", "</details>"))).toBe("Visible");
    expect(textOf("</details>")).toBe("");
    expect(textOf("Before\n</details>\nafter")).toBe("Beforeafter");
  });

  it("underscores inside a word are not italics, around a word they still are", () => {
    render(<div>{renderReleaseNotes("Use snake_case_name and __init__ but _this_ is italic.")}</div>);
    expect(screen.getByText("this").tagName).toBe("EM");
    expect(screen.queryByText("case")).toBeNull();
    expect(document.body).toHaveTextContent("Use snake_case_name and");
  });
});

// A-03 (auditoria 19/11/2026): a fileira de avatares vem do texto da release.
// Só imagem do GitHub e link para o GitHub; o resto vira texto puro.
describe("release notes — contributor avatars only from GitHub", () => {
  const avatar = (href: string, src: string, alt = "@who") =>
    `<a href="${href}"><img src="${src}" alt="${alt}" /></a>`;

  function renderLine(line: string) {
    const view = render(<div data-testid="notes">{renderReleaseNotes(line)}</div>);
    const root = view.getByTestId("notes");
    const out = {
      imgs: Array.from(root.querySelectorAll("img")).map((i) => i.getAttribute("src")),
      links: Array.from(root.querySelectorAll("a")).map((a) => a.getAttribute("href")),
      text: root.textContent ?? "",
    };
    view.unmount();
    return out;
  }

  it("keeps GitHub avatars linked to GitHub", () => {
    expect(renderLine(avatar("https://github.com/u1", "https://github.com/u1.png?size=64"))).toEqual({
      imgs: ["https://github.com/u1.png?size=64"],
      links: ["https://github.com/u1"],
      text: "",
    });
    expect(
      renderLine(avatar("https://github.com/u2", "https://avatars.githubusercontent.com/u/123?v=4")).imgs,
    ).toEqual(["https://avatars.githubusercontent.com/u/123?v=4"]);
  });

  it.each([
    ["image from another host", avatar("https://github.com/u", "https://evil.test/u.png")],
    ["image over http", avatar("https://github.com/u", "http://avatars.githubusercontent.com/u/1")],
    ["github.com image that is not an avatar", avatar("https://github.com/u", "https://github.com/u/repo/raw/x.png")],
    ["look-alike host", avatar("https://github.com/u", "https://avatars.githubusercontent.com.evil.test/u")],
    ["image with credentials", avatar("https://github.com/u", "https://x@avatars.githubusercontent.com/u/1")],
    ["link to another host", avatar("https://evil.test/u", "https://github.com/u.png")],
    ["javascript link", avatar("javascript:alert(1)", "https://github.com/u.png")],
    ["link over http", avatar("http://github.com/u", "https://github.com/u.png")],
    ["data image", avatar("https://github.com/u", "data:image/png;base64,AAAA")],
  ])("%s renders as plain text", (_case, line) => {
    expect(renderLine(line)).toEqual({ imgs: [], links: [], text: "@who" });
  });
});

// Pedido do dono (03/12/2026): o bloco "Now free" das notas sai em destaque.
describe("release notes — the 'Now free' block stands out", () => {
  it("renders the heading and its list inside a highlighted box", () => {
    render(<div>{renderReleaseNotes(joinLines("### 🎁 Now free", "- Avatars", "- WebView", "", "- Fixed: a bug"))}</div>);
    const box = screen.getByTestId("now-free-block");
    expect(box).toHaveTextContent("Now free");
    expect(box).toHaveTextContent("Avatars");
    expect(box).toHaveTextContent("WebView");
    expect(box).not.toHaveTextContent("Fixed: a bug");
  });

  it("the PRO wording is highlighted too", () => {
    render(<div>{renderReleaseNotes(joinLines("### 🎁 Now also in the free version", "- Avatars"))}</div>);
    expect(screen.getByTestId("now-free-block")).toHaveTextContent("Avatars");
  });

  it("any other heading stays a plain heading", () => {
    render(<div>{renderReleaseNotes(joinLines("### Other changes", "- Fixed: a bug"))}</div>);
    expect(screen.queryByTestId("now-free-block")).toBeNull();
  });
});
