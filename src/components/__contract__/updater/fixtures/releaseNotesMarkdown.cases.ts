/**
 * Inputs for the B12 release-notes renderer golden
 * (releaseNotesMarkdown.contract.test.tsx). Each entry is one markdown text;
 * the expected semantic tree lives in releaseNotesMarkdown.golden.json under
 * the same name. Cases marked "quirk" pin current behaviour that the spec
 * lists as an open question (docs/gpl-rewrite/specs/B12-updater.md, §11);
 * cases marked "D3" follow the owner's decision on those questions.
 */
const REPO = "https://github.com/luanmacea/MultiAlt";

// Linha "Chave: valor" do cabeçalho técnico das releases antigas.
const field = (key: string, value: string) => `${key}: ${value}`;

export const RELEASE_NOTES_CASES: Record<string, string> = {
  // The dev preview body the store opens (`openUpdatePreviewDialog`): the
  // release format of the 0.x era.
  "era-0x-preview": [
    ["> [!", "WARNING", "]"].join(""),
    `> This is a beta release. ${["Missing features", "bugs and crashes are possible"].join(", ")}. Run at your own risk.`,
    "",
    field("Channel", "Beta"),
    field("Release commit", "d9530e6"),
    "Release commit message: Merge pull request #21 from luanmacea/fix/windows-client-settings-runtime-overrides",
    field("App version", "4.2.6"),
    "",
    "## " + "What's Changed",
    "",
    "\\* fix(client-settings): add Windows runtime overrides via GlobalBasicSettings_13.xml by @luanmacea in #21",
    "* " + "fix(update-dialog): render release notes with GitHub-style bullets, callouts, and links",
    "* " + "chore(ui): improve update modal note spacing for long changelogs",
    "",
    `Full Changelog: ${REPO}/compare/v4.2.5-beta...v4.2.6-beta`,
    "",
    "## Contributors",
    "",
    '<a href="https://github.com/luanmacea"><img src="https://github.com/luanmacea.png?size=64" width="32" height="32" alt="@luanmacea" /></a>',
    "",
    "[@luanmacea](https://github.com/luanmacea)",
  ].join("\n"),

  // Today's body (since 04/10/2026), raw — before `notesForUpdateDialog`.
  "era-today-raw": [
    "<!-- release-kind: fix -->",
    "**🩹 Hotfix**",
    "",
    "## Download",
    "",
    `### [⬇ Download MultiAlt-Setup.msi](${REPO}/releases/download/v0.2.1-beta/MultiAlt-Setup.msi)`,
    "",
    "Open the file and follow the installer. That's it.",
    "",
    "## What's Changed",
    "- Fixed: the account list no longer jumps when a game opens.",
    "- Fixed: VIP servers stay saved after a restore.",
    "",
    "<details>",
    "<summary>Technical details</summary>",
    "",
    "* Sidebar navigation by @luanmacea in #16",
    "",
    "</details>",
    "",
    "## All Commit Messages",
    "Range: v0.2.0...v0.2.1",
    "",
    `- Bug fixes ([abc1234](${REPO}/commit/abc1234def5678))`,
  ].join("\n"),

  headings: ["# Title one", "## Section two", "### Third", "###### Sixth", "####### seven hashes", "#nospace"].join("\n"),

  paragraphs: [
    "First line of a paragraph",
    "continues here.",
    "",
    "Second paragraph",
    "- a list starts and breaks it",
    "Third paragraph",
    "## a heading breaks it",
    "Fourth paragraph",
    "Label: a metadata line breaks it",
    "Fifth paragraph",
    "<b>an html line breaks it</b>",
  ].join("\n"),

  "inline-styles": [
    "Code `npm run build` and **bold** and __bold too__ and *italic* and _italic too_.",
    "Escaped \\*stars\\* and \\_underscores\\_ and \\# hash and \\[brackets\\].",
    "Inside code `**not bold**` stays literal.",
  ].join("\n"),

  "inline-links": [
    // Owner decision D3 (15/11/2026): the line keeps its text; <https://…> is a link.
    "See [the docs](https://example.test/docs) or <https://example.test/auto>.",
    "",
    "Bare https://example.test/plain, then https://example.test/end.",
    "",
    "Wrapped (https://example.test/wrapped) and https://example.test/a_(b) and https://example.test/q?x=1!",
    "",
    "Not linked: [rel](/relative) [ftp](ftp://example.test) javascript:alert(1)",
  ].join("\n"),

  "inline-mentions": [
    "Thanks @luanmacea and @some-user-123 for #21 and #7.",
    "",
    // quirk: an e-mail address becomes a profile link; "C#1" links PR 1.
    "Mail me at someone@example.com, see C#1.",
  ].join("\n"),

  // Owner decision D3 (15/11/2026): underscores inside identifiers stay text.
  "inline-snake-case": "Setting update_setting_value and RUN_ON_START changed.",

  "unordered-lists": [
    "- dash",
    "* star",
    "+ plus",
    "\\* escaped star",
    "- [ ] open task",
    "- [x] done task",
    "- [X] done task upper",
    "  - two spaces",
    "    - four spaces",
    "\t- one tab",
    "          - ten spaces (capped)",
    "-no space is text",
  ].join("\n"),

  "ordered-lists": ["1. first", "2) second", "  3. nested third", "10. tenth", "", "1.no space"].join("\n"),

  "list-then-paragraph": ["- one", "- two", "after the list", "", "- again"].join("\n"),

  "quote-plain": ["> first line", "> same paragraph", ">", "> second paragraph", "", "> another quote"].join("\n"),

  "callout-warning-and-note": [
    "> [!WARNING]",
    "> Back up first.",
    ">",
    "> Second paragraph of the warning.",
    "",
    "> [!note]",
    "> Lowercase type works.",
  ].join("\n"),

  "callout-unknown-type": ["> [!TIP]", "> Tips are shown as a plain quote."].join("\n"),

  "callout-content-on-next-lines": [
    "> [!WARNING]",
    "This text is outside the quote",
    "but belongs to the warning.",
    "",
    "Separate paragraph.",
  ].join("\n"),

  "callout-empty-before-list": ["> [!NOTE]", "- a list is not taken into the note"].join("\n"),

  "quote-empty": [">", ">", "after empty quote"].join("\n"),

  "code-fences": [
    "```ts",
    "const a = 1;",
    "  indented();",
    "```",
    "",
    "~~~",
    "plain tilde block",
    "~~~",
    "",
    "````Bash",
    "echo four",
    "```",
    "still inside",
    "````",
    "",
    "```",
    "   ",
    "```",
    "after the empty fence",
  ].join("\n"),

  "code-fence-unclosed": ["```json", '{ "a": 1 }', "", "never closed"].join("\n"),

  rules: ["above", "", "---", "***", "___", "- - -", "below"].join("\n"),

  "metadata-lines": [
    "Channel: Beta",
    "Release commit: d9530e6",
    "Release commit: not-a-sha",
    "release COMMIT: ABCDEF1234",
    "App version: 4.2.6",
    "Note: a sentence that looks like metadata",
    "A label that is far too long to be a metadata label at all: value",
    "1abel: starts with a digit",
    "Label:no space after colon",
  ].join("\n"),

  "avatars-and-html": [
    '<a href="https://github.com/u1"><img src="https://github.com/u1.png" alt="@u1" /></a> <a href=\'https://github.com/u2\'><img src=\'https://github.com/u2.png\'></a>',
    '<a href="https://github.com/u3">no image</a>',
    "<details>",
    "<summary>Hidden summary</summary>",
    "<br/>",
    // Owner decision D3 (15/11/2026): a closing tag alone on a line is HTML too.
    "</details>",
    "text after",
  ].join("\n"),

  crlf: "## Title\r\n- item one\r\n- item two\r\n\r\nParagraph\r\n",
};
