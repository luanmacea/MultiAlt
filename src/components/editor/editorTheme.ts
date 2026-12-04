import { EditorView } from "@codemirror/view";
import { HighlightStyle } from "@codemirror/language";
import { tags } from "@lezer/highlight";

/**
 * Colors come from CSS variables (`--cm-*` in index.css) so the editor follows
 * the dark and light themes of the app without rebuilding the extension.
 */
export const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    color: "var(--panel-fg)",
    backgroundColor: "transparent",
    fontSize: "12px",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', monospace", lineHeight: "1.55" },
  ".cm-content": { caretColor: "var(--accent-color)", padding: "6px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent-color)" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "var(--cm-gutter)",
    border: "none",
    borderRight: "1px solid var(--border-color)",
  },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 10px 0 12px" },
  ".cm-activeLine": { backgroundColor: "var(--cm-active-line)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--cm-active-line)", color: "var(--panel-fg)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "var(--cm-selection)",
  },
  ".cm-selectionMatch": { backgroundColor: "var(--cm-match)" },
  ".cm-searchMatch": { backgroundColor: "var(--cm-match)", outline: "1px solid var(--accent-color)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--cm-selection)" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "var(--cm-match)", outline: "1px solid var(--border-color)" },
  ".cm-panels": {
    backgroundColor: "var(--panel-bg)",
    color: "var(--panel-fg)",
    borderColor: "var(--border-color)",
  },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border-color)" },
  ".cm-panel.cm-search": { padding: "6px 8px", fontSize: "12px" },
  ".cm-panel.cm-search input, .cm-panel.cm-search button": {
    fontSize: "12px",
    color: "var(--panel-fg)",
    backgroundColor: "var(--textboxes-bg)",
    border: "1px solid var(--border-color)",
    borderRadius: "4px",
    margin: "0 4px 0 0",
    padding: "2px 6px",
  },
  ".cm-panel.cm-search label": { fontSize: "12px", marginRight: "6px" },
  ".cm-panel.cm-search [name=close]": { color: "var(--panel-muted)", background: "transparent", border: "none" },
});

export const editorHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.moduleKeyword], color: "var(--cm-keyword)" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--cm-string)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--cm-number)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--cm-comment)", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "var(--cm-function)" },
  { tag: [tags.definition(tags.variableName), tags.className], color: "var(--cm-definition)" },
  { tag: [tags.self, tags.standard(tags.variableName)], color: "var(--cm-builtin)" },
  { tag: [tags.propertyName, tags.attributeName], color: "var(--cm-property)" },
  { tag: [tags.operator, tags.punctuation], color: "var(--cm-punctuation)" },
  { tag: tags.meta, color: "var(--cm-builtin)" },
]);
