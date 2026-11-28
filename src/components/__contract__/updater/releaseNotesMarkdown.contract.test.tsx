/**
 * B12 contract: how release notes (GitHub-flavoured markdown written by the
 * release workflow) are drawn inside the app — `renderReleaseNotes` and
 * `ReleaseNotesMarkdown` (docs/gpl-rewrite/specs/B12-updater.md, §6).
 *
 * Every case in `fixtures/releaseNotesMarkdown.cases.ts` is rendered and
 * reduced to a semantic tree (see `semanticTree` below: generic wrappers are
 * flattened, classes and inline styles are ignored, icons are dropped). The
 * tree must match `fixtures/releaseNotesMarkdown.golden.json`.
 *
 * A missing golden is written next to it as `.actual.json` and the test fails:
 * a new golden is always a conscious rename, checked against the spec. Whoever
 * rewrites the renderer never regenerates the golden to make this pass.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ReleaseNotesMarkdown, renderReleaseNotes } from "../../ReleaseNotesMarkdown";
import { REPO_URL } from "../../../repo";
import { RELEASE_NOTES_CASES } from "./fixtures/releaseNotesMarkdown.cases";

type SemanticNode = string | { tag: string; attrs?: Record<string, string>; children?: SemanticNode[] };

const GOLDEN = path.join(__dirname, "fixtures", "releaseNotesMarkdown.golden.json");

/** Elements that only group or style: their children are hoisted. */
const FLATTEN = new Set(["span", "div", "section", "header", "small", "label"]);
/** Elements a heading may use: all count as one "block". */
const BLOCKISH = new Set(["div", "section", "h1", "h2", "h3", "h4", "h5", "h6", "header", "figure"]);
const KEPT_ATTRS = ["href", "target", "rel", "src", "alt", "title"];

function attrsOf(el: Element): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const name of KEPT_ATTRS) {
    const value = el.getAttribute(name);
    if (value !== null) out[name] = value;
  }
  if (el.tagName === "LI") {
    const depth = listIndent(el);
    if (depth > 0) out.indent = String(depth);
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Indent level of a list item, whatever the renderer uses to show it: nested
 * lists count one level each, and a `margin-left` counts one level per 10px
 * (the current renderer's step).
 */
function listIndent(li: Element): number {
  let nested = 0;
  for (let p = li.parentElement?.parentElement ?? null; p; p = p.parentElement) {
    if (p.tagName === "LI") nested += 1;
  }
  const margin = parseFloat((li as HTMLElement).style.marginLeft || "0");
  return nested + (Number.isFinite(margin) ? Math.round(margin / 10) : 0);
}

function pushText(out: SemanticNode[], text: string) {
  if (!text) return;
  const last = out[out.length - 1];
  if (typeof last === "string") out[out.length - 1] = last + text;
  else out.push(text);
}

function inline(nodes: NodeListOf<ChildNode> | ChildNode[], out: SemanticNode[] = []): SemanticNode[] {
  for (const node of Array.from(nodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      pushText(out, node.textContent ?? "");
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === "svg") continue;
    if (FLATTEN.has(tag)) {
      inline(el.childNodes, out);
      continue;
    }
    const children = inline(el.childNodes);
    const attrs = attrsOf(el);
    out.push({ tag: tag === "b" ? "strong" : tag === "i" ? "em" : tag, ...(attrs ? { attrs } : {}), ...(children.length ? { children } : {}) });
  }
  return out;
}

/** One entry per top-level block the renderer produced. */
function semanticTree(container: Element): SemanticNode[] {
  return Array.from(container.children).map((el) => {
    const tag = el.tagName.toLowerCase();
    const children = inline(el.childNodes);
    const hasContent = children.length > 0 || el.querySelector("img") !== null;
    const kind = tag === "hr" || (BLOCKISH.has(tag) && !hasContent) ? "rule" : BLOCKISH.has(tag) ? "block" : tag;
    const attrs = attrsOf(el);
    return { tag: kind, ...(attrs ? { attrs } : {}), ...(children.length ? { children } : {}) };
  });
}

function renderCase(source: string): SemanticNode[] {
  const view = render(<div data-testid="notes">{renderReleaseNotes(source)}</div>);
  const tree = semanticTree(view.getByTestId("notes"));
  view.unmount();
  return tree;
}

afterEach(() => cleanup());

describe("release notes renderer — golden", () => {
  it("every case renders to the pinned semantic tree", () => {
    const actual: Record<string, SemanticNode[]> = {};
    for (const [name, source] of Object.entries(RELEASE_NOTES_CASES)) actual[name] = renderCase(source);

    if (!existsSync(GOLDEN)) {
      writeFileSync(GOLDEN.replace(/\.json$/, ".actual.json"), JSON.stringify(actual, null, 2) + "\n");
      throw new Error(`Golden missing: wrote ${path.basename(GOLDEN).replace(/\.json$/, ".actual.json")} for review`);
    }
    const golden = JSON.parse(readFileSync(GOLDEN, "utf8")) as Record<string, SemanticNode[]>;
    expect(Object.keys(actual).sort()).toEqual(Object.keys(golden).sort());
    for (const name of Object.keys(golden)) {
      expect({ name, tree: actual[name] }).toEqual({ name, tree: golden[name] });
    }
  });
});

describe("release notes renderer — rules that matter most", () => {
  it("returns no nodes for empty or blank text", () => {
    expect(renderReleaseNotes("")).toEqual([]);
    expect(renderReleaseNotes("\n  \n\t\n")).toEqual([]);
  });

  it("links a #number to a pull request of this project and @login to the GitHub profile", () => {
    render(<div>{renderReleaseNotes("Smoother updates by @luanmacea in #21")}</div>);
    expect(screen.getByRole("link", { name: "#21" })).toHaveAttribute("href", `${REPO_URL}/pull/21`);
    expect(screen.getByRole("link", { name: "@luanmacea" })).toHaveAttribute("href", "https://github.com/luanmacea");
  });

  it("opens every link outside the app window, without a referrer", () => {
    render(
      <div>
        {renderReleaseNotes(
          // `<https://…>` is a link in a list item (and, since the owner's
          // decision D3, in a paragraph line too).
          "- [docs](https://example.test/a) <https://example.test/b> https://example.test/c @x #1\n\n" +
            '<a href="https://github.com/u"><img src="https://github.com/u.png" alt="@u" /></a>'
        )}
      </div>
    );
    const links = screen.getAllByRole("link");
    expect(links.length).toBe(6);
    for (const link of links) {
      expect(link).toHaveAttribute("target", "_blank");
      expect(link.getAttribute("rel") ?? "").toMatch(/noreferrer/);
    }
  });

  it("never turns a non-http markdown link into a link", () => {
    render(<div>{renderReleaseNotes("[click](javascript:alert(1)) and [file](file:///c:/x)")}</div>);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });

  it("shows WARNING and NOTE callouts with an English label, and other quotes as plain quotes", () => {
    render(<div>{renderReleaseNotes("> [!WARNING]\n> Beta.\n\n> [!NOTE]\n> Read me.\n\n> Just a quote")}</div>);
    expect(screen.getByText("Warning")).toBeInTheDocument();
    expect(screen.getByText("Note")).toBeInTheDocument();
    expect(screen.getByText("Just a quote").closest("blockquote")).not.toBeNull();
  });

  it("drops lines that are only HTML tags (details, summary)", () => {
    // Uma parte por item: tag, quebra e tag na mesma linha o locales.test lê como texto JSX.
    const notes = ["<details>", "<summary>Technical details</summary>", "", "Visible"].join("\n");
    render(<div data-testid="n">{renderReleaseNotes(notes)}</div>);
    expect(screen.getByTestId("n").textContent).toBe("Visible");
  });

  it("ReleaseNotesMarkdown wraps the same nodes in one element with the given class", () => {
    const source = "## What's Changed\n- New menu";
    const view = render(<ReleaseNotesMarkdown source={source} className="my-notes" />);
    const wrapper = view.container.firstElementChild as HTMLElement;
    expect(wrapper.tagName).toBe("DIV");
    expect(wrapper).toHaveClass("my-notes");
    expect(semanticTree(wrapper)).toEqual(renderCase(source));
  });

  it("ReleaseNotesMarkdown re-renders when the text changes", () => {
    const view = render(<ReleaseNotesMarkdown source="- one" />);
    expect(screen.getByText("one").tagName).toBe("LI");
    view.rerender(<ReleaseNotesMarkdown source="- two" />);
    expect(screen.queryByText("one")).toBeNull();
    expect(screen.getByText("two").tagName).toBe("LI");
  });
});
