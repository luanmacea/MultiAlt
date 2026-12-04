import { StreamLanguage, type StreamParser } from "@codemirror/language";

/**
 * Lua for the Nexus script editor (01/12/2026): a small stream tokenizer, enough to color keywords, strings, numbers,
 * comments and the Roblox/executor globals people use most. No new dependency: `StreamLanguage` comes with
 * `@codemirror/language`.
 */
const KEYWORDS = new Set([
  "and", "break", "do", "else", "elseif", "end", "for", "function", "goto", "if", "in", "local", "not", "or",
  "repeat", "return", "then", "until", "while", "continue",
]);
const ATOMS = new Set(["true", "false", "nil", "self"]);
const BUILTINS = new Set([
  "game", "workspace", "script", "print", "warn", "error", "pcall", "xpcall", "require", "loadstring", "wait",
  "task", "spawn", "delay", "tick", "typeof", "type", "pairs", "ipairs", "next", "tostring", "tonumber", "select",
  "setmetatable", "getmetatable", "rawget", "rawset", "math", "string", "table", "coroutine", "os", "Vector3",
  "CFrame", "Instance", "Enum", "UDim2", "Color3", "getgenv", "request", "Nexus",
]);

interface LuaState {
  /** Inside a long string or long comment: the closing bracket to look for. */
  long: string | null;
  longStyle: string;
}

/** `[[`, `[=[` ... at the stream: the matching `]]`, `]=]`, or null. */
function longBracket(stream: Parameters<StreamParser<LuaState>["token"]>[0]): string | null {
  const match = stream.match(/^\[(=*)\[/);
  if (!match || typeof match === "boolean") return null;
  return `]${match[1]}]`;
}

function readLong(stream: Parameters<StreamParser<LuaState>["token"]>[0], state: LuaState): string {
  const close = state.long ?? "]]";
  const at = stream.string.indexOf(close, stream.pos);
  if (at < 0) {
    stream.skipToEnd();
  } else {
    stream.pos = at + close.length;
    state.long = null;
  }
  return state.longStyle;
}

const luaParser: StreamParser<LuaState> = {
  name: "lua",
  startState: () => ({ long: null, longStyle: "string" }),
  token(stream, state) {
    if (state.long) return readLong(stream, state);
    if (stream.eatSpace()) return null;

    if (stream.match("--")) {
      const close = longBracket(stream);
      if (close) {
        state.long = close;
        state.longStyle = "comment";
        return readLong(stream, state);
      }
      stream.skipToEnd();
      return "comment";
    }
    const close = longBracket(stream);
    if (close) {
      state.long = close;
      state.longStyle = "string";
      return readLong(stream, state);
    }
    const ch = stream.next();
    if (ch === undefined) return null;
    if (ch === '"' || ch === "'") {
      let escaped = false;
      for (let next = stream.next(); next; next = stream.next()) {
        if (next === ch && !escaped) break;
        escaped = !escaped && next === "\\";
      }
      return "string";
    }
    if (/\d/.test(ch)) {
      stream.match(/^[xX][0-9a-fA-F]+/) || stream.match(/^[\d_]*(\.\d+)?([eE][+-]?\d+)?/);
      return "number";
    }
    if (/[A-Za-z_]/.test(ch)) {
      stream.eatWhile(/[\w]/);
      const word = stream.current();
      if (KEYWORDS.has(word)) return "keyword";
      if (ATOMS.has(word)) return "atom";
      if (BUILTINS.has(word)) return "builtin";
      return "variableName";
    }
    if (/[+\-*/%^#=<>~:.]/.test(ch)) {
      stream.eatWhile(/[=<>~.]/);
      return "operator";
    }
    return null;
  },
  languageData: { commentTokens: { line: "--", block: { open: "--[[", close: "]]" } } },
};

export const lua = () => StreamLanguage.define(luaParser);
