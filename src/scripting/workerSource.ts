/**
 * The sandbox every user script runs in: a classic Web Worker built from one
 * self-contained JavaScript Blob. The worker only talks to the page through the
 * message protocol of docs/gpl-rewrite/specs/B07-scripts.md (section 4); the
 * page decides what each request may do.
 *
 * Inside the worker, before any user code runs:
 * - the function constructors become unreachable from function values and the
 *   base prototypes are frozen;
 * - network, storage and code-loading globals are pinned to `undefined`;
 * - the script and its lib/ files are compiled as the body of a strict async
 *   function whose parameters shadow every hidden global name.
 *
 * The worker text is plain JavaScript inside `String.raw`, so it must not
 * contain backticks or a dollar sign followed by a brace. The name lists below
 * are injected into it and exported for the editor's API catalog tests.
 */

/** Names the script sees in front of its code (besides the standard JavaScript built-ins). */
export const SCRIPT_SANDBOX_GLOBALS: readonly string[] = Object.freeze([
  "ram",
  "script",
  "metadata",
  "console",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "queueMicrotask",
]);

/** Names that read as `undefined` inside scripts and lib/ files. */
export const SCRIPT_SANDBOX_HIDDEN_NAMES: readonly string[] = Object.freeze([
  "globalThis",
  "self",
  "window",
  "document",
  "navigator",
  "location",
  "origin",
  "postMessage",
  "close",
  "onmessage",
  "onerror",
  "onunhandledrejection",
  "addEventListener",
  "removeEventListener",
  "dispatchEvent",
  "fetch",
  "WebSocket",
  "XMLHttpRequest",
  "Worker",
  "SharedWorker",
  "BroadcastChannel",
  "EventSource",
  "WebTransport",
  "WebSocketStream",
  "RTCPeerConnection",
  "webkitRTCPeerConnection",
  "RTCDataChannel",
  "importScripts",
  "indexedDB",
  "caches",
  "localStorage",
  "sessionStorage",
  "Function",
  "AsyncFunction",
  "GeneratorFunction",
  "AsyncGeneratorFunction",
]);

/** Worker globals pinned to `undefined` (non-configurable) before the first script. */
const DISABLED_WORKER_GLOBALS: readonly string[] = [
  "eval",
  "Function",
  "fetch",
  "WebSocket",
  "WebSocketStream",
  "XMLHttpRequest",
  "EventSource",
  "WebTransport",
  "RTCPeerConnection",
  "webkitRTCPeerConnection",
  "RTCDataChannel",
  "Worker",
  "SharedWorker",
  "BroadcastChannel",
  "importScripts",
  "indexedDB",
  "caches",
  "localStorage",
  "sessionStorage",
];

/** Events `ram.on` accepts. */
export const SCRIPT_SANDBOX_EVENTS: readonly string[] = Object.freeze(["window:update", "ws", "ui"]);

const WORKER_NAME = "ram-script-worker";

const WORKER_TEXT = String.raw`"use strict";
(function sandboxMain() {
  var G = globalThis;
  var VISIBLE_NAMES = ${JSON.stringify(SCRIPT_SANDBOX_GLOBALS)};
  var HIDDEN_NAMES = ${JSON.stringify(SCRIPT_SANDBOX_HIDDEN_NAMES)};
  var DISABLED_GLOBALS = ${JSON.stringify(DISABLED_WORKER_GLOBALS)};
  var EVENT_NAMES = ${JSON.stringify(SCRIPT_SANDBOX_EVENTS)};

  var SOURCE_BYTE_CAP = 262144;
  var LIB_FILE_CAP = 64;
  var LIB_BYTE_CAP = 524288;
  var LIB_PATH_CAP = 200;
  var LOG_CHAR_CAP = 4000;
  var PENDING_CAP = 64;
  var REQUEST_TIMEOUT_MS = 20000;
  var PER_EVENT_HANDLER_CAP = 32;
  var TOTAL_HANDLER_CAP = 96;

  // ---- Host capabilities, captured before anything is locked ----
  var hostPost = G.postMessage;
  var hostClose = G.close;
  var hostListen = G.addEventListener;
  var hostSetTimeout = G.setTimeout;
  var hostClearTimeout = G.clearTimeout;
  var hostSetInterval = G.setInterval;
  var hostClearInterval = G.clearInterval;
  var clock = Date.now;
  var toJson = JSON.stringify;
  var freeze = Object.freeze;
  var defineProp = Object.defineProperty;
  var protoOf = Object.getPrototypeOf;
  var ownKeys = Object.keys;
  var isArray = Array.isArray;
  var RealmObject = Object;
  var RealmError = Error;
  var RealmPromise = Promise;
  var construct = Reflect.construct;
  var AsyncBodyCompiler = protoOf(async function () {}).constructor;

  var closed = false;
  var started = false;
  var setupProblem = null;

  function nowMs() {
    return clock();
  }

  function emit(message) {
    if (closed) return;
    hostPost.call(G, message);
  }

  function later(fn, ms) {
    return hostSetTimeout.call(G, fn, ms);
  }

  // ---- Locking the realm ----
  function lockRealm() {
    var functionPrototypes = [
      protoOf(function () {}),
      protoOf(async function () {}),
      protoOf(function* () {}),
      protoOf(async function* () {}),
    ];
    for (var i = 0; i < functionPrototypes.length; i += 1) {
      defineProp(functionPrototypes[i], "constructor", {
        value: undefined,
        writable: false,
        enumerable: false,
        configurable: false,
      });
      freeze(functionPrototypes[i]);
    }
    freeze(RealmObject.prototype);

    var samples = [function () {}, async function () {}, function* () {}, async function* () {}, function () { return 0; }];
    samples.push(() => 0);
    for (var j = 0; j < samples.length; j += 1) {
      if (samples[j].constructor !== undefined) throw new RealmError("a function constructor is still reachable");
    }
    if (!RealmObject.isFrozen(RealmObject.prototype) || !RealmObject.isFrozen(functionPrototypes[0])) {
      throw new RealmError("base prototypes are not frozen");
    }

    for (var k = 0; k < DISABLED_GLOBALS.length; k += 1) {
      var name = DISABLED_GLOBALS[k];
      try {
        defineProp(G, name, { value: undefined, writable: false, enumerable: false, configurable: false });
      } catch (pinError) {
        try {
          G[name] = undefined;
        } catch (assignError) {
          // A host that refuses both keeps its own value; scripts still cannot name it.
        }
      }
    }
  }

  try {
    lockRealm();
  } catch (error) {
    setupProblem = describeError(error);
  }

  // ---- Small helpers ----
  function describeError(error) {
    if (error && typeof error === "object") {
      var name = typeof error.name === "string" ? error.name : "";
      var message = typeof error.message === "string" ? error.message : "";
      if (name || message) return name && message ? name + ": " + message : name || message;
    }
    try {
      return String(error);
    } catch (stringError) {
      return "Unknown error";
    }
  }

  function clip(text) {
    return text.length > LOG_CHAR_CAP ? text.slice(0, LOG_CHAR_CAP) + "... [truncated]" : text;
  }

  function utf8Size(text) {
    var size = 0;
    for (var i = 0; i < text.length; i += 1) {
      var code = text.charCodeAt(i);
      if (code < 0x80) size += 1;
      else if (code < 0x800) size += 2;
      else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
        var next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          size += 4;
          i += 1;
        } else size += 3;
      } else size += 3;
    }
    return size;
  }

  function deepFreeze(value, seen) {
    if (!value || (typeof value !== "object" && typeof value !== "function")) return value;
    if (seen.indexOf(value) >= 0) return value;
    seen.push(value);
    var keys = ownKeys(value);
    for (var i = 0; i < keys.length; i += 1) deepFreeze(value[keys[i]], seen);
    return freeze(value);
  }

  /** Copies data that came from another realm into this one (plain objects and arrays only). */
  function adopt(value, depth) {
    if (value === null || typeof value !== "object") return typeof value === "function" ? undefined : value;
    if (value instanceof RealmObject) return value;
    if (depth > 64) return null;
    if (isArray(value)) {
      var list = [];
      for (var i = 0; i < value.length; i += 1) list.push(adopt(value[i], depth + 1));
      return list;
    }
    var copy = {};
    var keys = ownKeys(value);
    for (var k = 0; k < keys.length; k += 1) {
      var item = adopt(value[keys[k]], depth + 1);
      // defineProperty, not assignment: Object.prototype is frozen, so a key
      // such as "toString" could not be assigned on a plain object.
      if (item !== undefined) {
        defineProp(copy, keys[k], { value: item, writable: true, enumerable: true, configurable: true });
      }
    }
    return copy;
  }

  function toDelay(ms) {
    var n = Number(ms);
    return n > 0 && n !== Infinity ? n : 0;
  }

  // ---- Source cleanup and checks ----
  var GAP = "(?:\\s|\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*(?:\\n|$))*";
  var NOT_MEMBER = "(?<![\\w$.])";
  var FORBIDDEN = [
    [new RegExp(NOT_MEMBER + "import" + GAP + "\\("), "Dynamic import() is blocked in scripts. Use ram.http.* or ram.ws.* for external integrations."],
    [new RegExp(NOT_MEMBER + "importScripts" + GAP + "\\("), "importScripts() is blocked in scripts."],
    [new RegExp(NOT_MEMBER + "eval" + GAP + "\\?\\." + GAP + "\\("), "Indirect eval() is blocked in scripts."],
    [new RegExp(NOT_MEMBER + "eval" + GAP + "(?:\\)" + GAP + ")*\\("), "eval() is blocked in scripts."],
    [new RegExp(NOT_MEMBER + "(?:Async)?(?:Generator)?Function" + GAP + "\\("), "Function constructor APIs are blocked in scripts."],
  ];

  function cleanSource(text) {
    var out = String(text);
    if (out.charCodeAt(0) === 0xfeff) out = out.slice(1);
    out = out.normalize("NFKC");
    out = out.replace(/[\uff01-\uff5e]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
    });
    out = out.replace(/\r\n?/g, "\n");
    out = out.replace(/[\u2028\u2029]/g, "\n");
    out = out.replace(/\u00a0/g, " ");
    out = out.replace(/[\u2018-\u201b]/g, "'");
    out = out.replace(/[\u201c-\u201f]/g, "\"");
    out = out.replace(/[\u00b4\u02cb\u2032\u2035\uff40]/g, "\x60");
    out = out.replace(/[\u2013\u2014\u2212]/g, "-");
    out = out.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2060\ufeff\u202a-\u202e]/g, "");
    out = out.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "");
    return out;
  }

  function forbiddenConstruct(text) {
    for (var i = 0; i < FORBIDDEN.length; i += 1) {
      if (FORBIDDEN[i][0].test(text)) return FORBIDDEN[i][1];
    }
    return null;
  }

  var ODD_CHARACTER = /[^\t\n\x20-\x7e]/;

  function oddCharacterReport(text) {
    var match = ODD_CHARACTER.exec(text);
    if (!match) return "";
    var index = match.index;
    var before = text.slice(0, index);
    var line = before.split("\n").length;
    var column = index - before.lastIndexOf("\n");
    var code = text.charCodeAt(index).toString(16).toUpperCase();
    while (code.length < 4) code = "0" + code;
    var around = text.slice(Math.max(0, index - 20), index) + "<?>" + text.slice(index + 1, index + 21);
    return " [suspicious U+" + code + " at line " + line + ", col " + column + "] " + around.replace(/\n/g, " ");
  }

  var PARAMETER_NAMES = VISIBLE_NAMES.concat(HIDDEN_NAMES);

  function compile(body) {
    var args = PARAMETER_NAMES.slice();
    args.push("\"use strict\";\n" + body);
    return construct(AsyncBodyCompiler, args);
  }

  /** Cleans, checks and test-compiles one unit of code. Throws with the text after "Script compile failed: ". */
  function prepareUnit(rawCode) {
    var code = cleanSource(rawCode);
    var blocked = forbiddenConstruct(code);
    if (blocked) throw new RealmError(blocked);
    try {
      compile(code);
      return { code: code, replaced: false };
    } catch (firstError) {
      if (ODD_CHARACTER.test(code)) {
        var plain = code.replace(/[^\t\n\x20-\x7e]/g, " ");
        var blockedPlain = forbiddenConstruct(plain);
        if (blockedPlain) throw new RealmError(blockedPlain);
        try {
          compile(plain);
          return { code: plain, replaced: true };
        } catch (secondError) {
          // Fall through to the report about the original text.
        }
      }
      throw new RealmError(
        describeError(firstError) + " (check for invalid quotes/backticks or hidden characters)" + oddCharacterReport(code)
      );
    }
  }

  function prepareLibs(input) {
    if (!isArray(input) || input.length === 0) return [];
    if (input.length > LIB_FILE_CAP) throw new RealmError("lib/ has more than " + LIB_FILE_CAP + " files");
    var units = [];
    var total = 0;
    for (var i = 0; i < input.length; i += 1) {
      var entry = input[i] && typeof input[i] === "object" ? input[i] : {};
      var path = typeof entry.path === "string" && entry.path ? entry.path.slice(0, LIB_PATH_CAP) : "lib";
      var cleaned = cleanSource(typeof entry.code === "string" ? entry.code : "");
      total += utf8Size(cleaned);
      if (total > LIB_BYTE_CAP) throw new RealmError("lib/ files exceed " + LIB_BYTE_CAP + " bytes");
      var unit;
      try {
        unit = prepareUnit(cleaned);
      } catch (error) {
        throw new RealmError(path + ": " + (error && error.message ? error.message : describeError(error)));
      }
      unit.path = path;
      units.push(unit);
    }
    return units;
  }

  function assemble(libs, main) {
    var parts = [];
    for (var i = 0; i < libs.length; i += 1) parts.push(libs[i].code);
    parts.push("return (async () => {\n" + main.code + "\n})();");
    var body = parts.join("\n;\n");
    try {
      return compile(body);
    } catch (error) {
      if (libs.length > 0) {
        throw new RealmError("the files in lib/ declare the same name twice (" + describeError(error) + ")");
      }
      throw new RealmError(describeError(error));
    }
  }

  // ---- Logging ----
  function formatPart(value) {
    if (typeof value === "string") return value;
    if (value instanceof RealmError) {
      return typeof value.stack === "string" && value.stack ? value.stack : describeError(value);
    }
    try {
      var json = toJson(value);
      if (typeof json === "string") return json;
    } catch (jsonError) {
      // Circular or exotic value: fall back to String.
    }
    try {
      return String(value);
    } catch (stringError) {
      return "[unprintable]";
    }
  }

  function writeLog(level, args) {
    var parts = [];
    for (var i = 0; i < args.length; i += 1) parts.push(formatPart(args[i]));
    emit({ type: "host-log", level: level, message: clip(parts.join(" ")) });
  }

  function endWithError(text) {
    emit({ type: "script-error", error: text });
  }

  function failRuntime(error) {
    endWithError("Script runtime failed: " + describeError(error));
  }

  // ---- Requests to the page ----
  var waiting = new Map();
  var requestCounter = 0;

  function askHost(action, payload) {
    return new RealmPromise(function (resolve, reject) {
      var name = typeof action === "string" ? action.trim() : "";
      if (!name) {
        reject(new RealmError("Host request action is required"));
        return;
      }
      if (waiting.size >= PENDING_CAP) {
        reject(new RealmError("Too many pending host requests (max " + PENDING_CAP + ")"));
        return;
      }
      requestCounter += 1;
      var requestId = "q" + requestCounter + "-" + nowMs().toString(36);
      var timer = later(function () {
        if (waiting.delete(requestId)) reject(new RealmError("Host request timed out: " + name));
      }, REQUEST_TIMEOUT_MS);
      waiting.set(requestId, { resolve: resolve, reject: reject, timer: timer });
      try {
        emit({ type: "host-request", requestId: requestId, action: name, payload: payload });
      } catch (sendError) {
        waiting.delete(requestId);
        hostClearTimeout.call(G, timer);
        reject(new RealmError("Host request could not be sent: " + describeError(sendError)));
      }
    });
  }

  function settleRequest(message) {
    var id = String(message.requestId);
    var entry = waiting.get(id);
    if (!entry) return;
    waiting.delete(id);
    hostClearTimeout.call(G, entry.timer);
    if (message.ok === true) entry.resolve(adopt(message.result, 0));
    else entry.reject(new RealmError(message.error === undefined ? "Host request failed" : String(message.error)));
  }

  // ---- Events from the page ----
  var listeners = new Map();
  for (var e = 0; e < EVENT_NAMES.length; e += 1) listeners.set(EVENT_NAMES[e], []);
  var listenerCount = 0;

  function noop() {}

  function subscribe(event, handler) {
    var name = String(event);
    var list = listeners.get(name);
    if (!list) throw new RealmError("Unsupported event subscription: " + name);
    if (typeof handler !== "function") return noop;
    if (list.length >= PER_EVENT_HANDLER_CAP) throw new RealmError("Too many handlers for event: " + name);
    if (listenerCount >= TOTAL_HANDLER_CAP) throw new RealmError("Too many total event handlers registered");
    var slot = { handler: handler };
    list.push(slot);
    listenerCount += 1;
    var live = true;
    return function unsubscribe() {
      if (!live) return;
      live = false;
      var at = list.indexOf(slot);
      if (at >= 0) {
        list.splice(at, 1);
        listenerCount -= 1;
      }
    };
  }

  function reportHandlerFailure(event, error) {
    writeLog("error", ["Handler for " + event + " failed: " + describeError(error)]);
  }

  function deliver(event, payload) {
    var list = listeners.get(String(event));
    if (!list || list.length === 0) return;
    var data = adopt(payload, 0);
    var snapshot = list.slice();
    for (var i = 0; i < snapshot.length; i += 1) {
      try {
        var result = snapshot[i].handler(data);
        if (result && typeof result.then === "function") {
          result.then(undefined, function (error) {
            reportHandlerFailure(event, error);
          });
        }
      } catch (error) {
        reportHandlerFailure(event, error);
      }
    }
  }

  // ---- What the script gets ----
  function guarded(callback, args) {
    try {
      callback.apply(undefined, args);
    } catch (error) {
      failRuntime(error);
    }
  }

  function makeTimers() {
    return {
      setTimeout: function setTimeout(callback, delay) {
        if (typeof callback !== "function") throw new TypeError("setTimeout requires a function callback");
        var extra = Array.prototype.slice.call(arguments, 2);
        return hostSetTimeout.call(G, function () { guarded(callback, extra); }, toDelay(delay));
      },
      clearTimeout: function clearTimeout(id) {
        hostClearTimeout.call(G, id);
      },
      setInterval: function setInterval(callback, delay) {
        if (typeof callback !== "function") throw new TypeError("setInterval requires a function callback");
        var extra = Array.prototype.slice.call(arguments, 2);
        return hostSetInterval.call(G, function () { guarded(callback, extra); }, toDelay(delay));
      },
      clearInterval: function clearInterval(id) {
        hostClearInterval.call(G, id);
      },
      queueMicrotask: function queueMicrotask(callback) {
        if (typeof callback !== "function") throw new TypeError("queueMicrotask requires a function callback");
        RealmPromise.resolve().then(function () { guarded(callback, []); });
      },
    };
  }

  function randomTail() {
    var out = "";
    while (out.length < 8) out += Math.floor(Math.random() * 36).toString(36);
    return out;
  }

  function makeRam() {
    var logAt = function (level) {
      return function () {
        writeLog(level, Array.prototype.slice.call(arguments));
      };
    };
    return {
      log: logAt("info"),
      info: logAt("info"),
      debug: logAt("debug"),
      warn: logAt("warn"),
      error: logAt("error"),
      now: function () { return nowMs(); },
      randomId: function () { return "id-" + nowMs() + "-" + randomTail(); },
      sleep: function (ms) {
        return new RealmPromise(function (resolve) { later(resolve, toDelay(ms)); });
      },
      on: subscribe,
      invoke: function (command, args) {
        return askHost("invoke", { command: command, args: args === undefined ? {} : args });
      },
      window: {
        snapshot: function () { return askHost("window.snapshot", {}); },
        accounts: function () { return askHost("window.accounts", {}); },
        selected: function () { return askHost("window.selected", {}); },
      },
      http: {
        request: function (input) { return askHost("http.request", input); },
        get: function (url, options) {
          return askHost("http.request", RealmObject.assign({}, options, { method: "GET", url: url }));
        },
        post: function (url, body, options) {
          return askHost(
            "http.request",
            RealmObject.assign({}, options, { method: "POST", url: url, body: body === undefined ? null : body })
          );
        },
      },
      ws: {
        connect: function (input) { return askHost("ws.connect", input); },
        send: function (connectionId, data) { return askHost("ws.send", { connectionId: connectionId, data: data }); },
        close: function (connectionId, options) {
          return askHost("ws.close", RealmObject.assign({ connectionId: connectionId }, options));
        },
        list: function () { return askHost("ws.list", {}); },
        on: function (handler) { return subscribe("ws", handler); },
      },
      modal: {
        alert: function (input) { return askHost("modal.alert", input); },
        confirm: function (input) { return askHost("modal.confirm", input); },
        prompt: function (input) { return askHost("modal.prompt", input); },
        json: function (input) { return askHost("modal.json", input); },
      },
      settings: {
        get: function (key, defaultValue) {
          return askHost("settings.get", { key: key, defaultValue: defaultValue === undefined ? null : defaultValue });
        },
        set: function (key, value) { return askHost("settings.set", { key: key, value: value }); },
        all: function () { return askHost("settings.all", {}); },
      },
      ui: {
        set: function (elements) { return askHost("ui.set", { elements: elements }); },
        patch: function (id, patch) { return askHost("ui.patch", { id: id, patch: patch }); },
        clear: function () { return askHost("ui.clear", {}); },
        on: function (handler) { return subscribe("ui", handler); },
      },
    };
  }

  // ---- One run ----
  function startRun(message) {
    if (started) return;
    started = true;
    if (setupProblem !== null) {
      endWithError("Script sandbox initialization failed: " + setupProblem);
      return;
    }

    var main;
    var libs;
    var entry;
    try {
      var source = typeof message.code === "string" ? message.code : "";
      var size = utf8Size(cleanSource(source));
      if (size > SOURCE_BYTE_CAP) {
        throw new RealmError("source exceeds " + SOURCE_BYTE_CAP + " bytes (" + size + " bytes)");
      }
      main = prepareUnit(source);
      libs = prepareLibs(adopt(message.libs, 0));
      entry = assemble(libs, main);
    } catch (error) {
      endWithError("Script compile failed: " + (error && error.message ? error.message : describeError(error)));
      return;
    }

    if (main.replaced) {
      writeLog("warn", [
        "Script contained non-ASCII characters outside strings; they were replaced with spaces so it could compile. Save the script to remove the hidden characters.",
      ]);
    }
    for (var i = 0; i < libs.length; i += 1) {
      if (libs[i].replaced) writeLog("warn", [libs[i].path + " contained non-ASCII characters; they were replaced with spaces so it could compile."]);
    }

    var rawMeta = adopt(message.metadata, 0);
    var meta = rawMeta && typeof rawMeta === "object" && !isArray(rawMeta) ? rawMeta : {};
    deepFreeze(meta, []);
    var ram = deepFreeze(makeRam(), []);
    var timers = makeTimers();
    var consoleApi = deepFreeze(
      { log: ram.log, info: ram.info, debug: ram.debug, warn: ram.warn, error: ram.error },
      []
    );
    var visible = {
      ram: ram,
      script: ram,
      metadata: meta,
      console: consoleApi,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
      queueMicrotask: timers.queueMicrotask,
    };
    var values = [];
    for (var v = 0; v < VISIBLE_NAMES.length; v += 1) values.push(visible[VISIBLE_NAMES[v]]);

    var outcome;
    try {
      outcome = entry.apply(undefined, values);
    } catch (error) {
      failRuntime(error);
      return;
    }
    RealmPromise.resolve(outcome).then(
      function () { emit({ type: "script-finished" }); },
      function (error) { failRuntime(error); }
    );
  }

  function shutdown() {
    var entries = [];
    waiting.forEach(function (value) { entries.push(value); });
    waiting.clear();
    listeners.forEach(function (list) { list.length = 0; });
    listenerCount = 0;
    for (var i = 0; i < entries.length; i += 1) {
      hostClearTimeout.call(G, entries[i].timer);
      entries[i].reject(new RealmError("Script stopped"));
    }
    closed = true;
    hostClose.call(G);
  }

  function onPageMessage(event) {
    var message = event && event.data;
    if (!message || typeof message !== "object") return;
    switch (message.type) {
      case "start":
        startRun(message);
        break;
      case "host-response":
        settleRequest(message);
        break;
      case "host-event":
        deliver(message.event, message.payload);
        break;
      case "stop":
        shutdown();
        break;
      default:
        break;
    }
  }

  hostListen.call(G, "message", onPageMessage);
  hostListen.call(G, "unhandledrejection", function (event) {
    if (event && typeof event.preventDefault === "function") event.preventDefault();
    failRuntime(event ? event.reason : undefined);
  });
})();
`;

/** Starts a fresh, independent sandbox worker. */
export function createScriptWorker(): Worker {
  const blob = new Blob([WORKER_TEXT], { type: "text/javascript" });
  const url = URL.createObjectURL(blob);
  try {
    return new Worker(url, { name: WORKER_NAME });
  } finally {
    URL.revokeObjectURL(url);
  }
}
