import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import ptCommon from "../locales/pt/common.json";
import esCommon from "../locales/es/common.json";
import {
  ACCOUNT_MODERATED_CODE,
  isAccountModeratedError,
  isLaunchAlreadyActiveError,
  isMultiRobloxCloseProcessError,
  moderatedErrorDetail,
  moderatedHintText,
  moderatedNoticeText,
  movedToModeratedIsLock,
  launchErrorText,
  LAUNCH_ALREADY_ACTIVE_CODE,
} from "./robloxErrors";

/**
 * Esta deteção decide se a tela oferece o botão "Fechar todos os Roblox" — é o
 * único caminho de saída quando o Windows recusa a segunda instância. Ela vivia
 * copiada em três lugares (`App`, a sidebar de multi-seleção — hoje apagada — e
 * `BottingDialog`), com o
 * mesmo par de substrings escrito à mão em cada um: mudar a mensagem do backend
 * exigia lembrar dos três.
 */
describe("isMultiRobloxCloseProcessError", () => {
  it("reconhece a falha de habilitar multi Roblox", () => {
    expect(isMultiRobloxCloseProcessError("Failed to enable Multi Roblox")).toBe(true);
    expect(isMultiRobloxCloseProcessError("launch error: FAILED TO ENABLE MULTI ROBLOX")).toBe(true);
  });

  it("reconhece o pedido para fechar todos os processos", () => {
    expect(
      isMultiRobloxCloseProcessError("Multi Roblox needs you to close all Roblox process first")
    ).toBe(true);
  });

  it("não reage a erro de outra coisa", () => {
    expect(isMultiRobloxCloseProcessError("Launch failed: access denied")).toBe(false);
    expect(isMultiRobloxCloseProcessError("multi roblox is enabled")).toBe(false);
    expect(isMultiRobloxCloseProcessError("")).toBe(false);
    expect(isMultiRobloxCloseProcessError(null)).toBe(false);
    expect(isMultiRobloxCloseProcessError(undefined)).toBe(false);
  });
});

describe("isLaunchAlreadyActiveError", () => {
  it("reconhece a recusa do backend, com ou sem embrulho de Error", () => {
    expect(isLaunchAlreadyActiveError(LAUNCH_ALREADY_ACTIVE_CODE)).toBe(true);
    expect(isLaunchAlreadyActiveError(new Error(LAUNCH_ALREADY_ACTIVE_CODE))).toBe(true);
  });

  it("não reage a outro erro de launch nem a valor vazio", () => {
    expect(isLaunchAlreadyActiveError("Falha no auth ticket: 401")).toBe(false);
    expect(isLaunchAlreadyActiveError("")).toBe(false);
    expect(isLaunchAlreadyActiveError(null)).toBe(false);
    expect(isLaunchAlreadyActiveError(undefined)).toBe(false);
  });
});

/**
 * Ideia 33: o launch é pulado quando outro cliente ainda segura o
 * `ROBLOX_singletonEvent` (abrir fecharia esse cliente). A frase vem do Rust
 * em inglês (`MULTI_ROBLOX_EVENT_HELD*` em platform/windows/core.rs); a lista
 * sai do próprio fonte, então frase nova lá sem tradução aqui reprova.
 */
describe("launchErrorText", () => {
  const source = readFileSync(resolve(__dirname, "../../src-tauri/src/platform/windows/core.rs"), "utf8");
  const backendErrors = [...source.matchAll(/pub const MULTI_ROBLOX_EVENT_HELD\w*: &str =\s*"([^"]+)";/g)].map(
    (m) => m[1]
  );
  const pt = ptCommon as Record<string, string>;
  const es = esCommon as Record<string, string>;
  const ptT = (text: string) => pt[text] ?? text;

  it("lists the messages the backend writes", () => {
    expect(backendErrors).toHaveLength(3);
    expect(backendErrors.some((m) => m.includes("administrator"))).toBe(true);
  });

  it("translates every message the backend writes, alone or inside a longer error", () => {
    for (const message of backendErrors) {
      expect(pt[message], message).toBeTruthy();
      expect(es[message], message).toBeTruthy();
      expect(pt[message], message).not.toBe(message);
      expect(launchErrorText(message, ptT)).toBe(pt[message]);
      expect(launchErrorText(`Launch failed: ${message}`, ptT)).toBe(`Launch failed: ${pt[message]}`);
    }
  });

  it("keeps the program name after a lock held by another program", () => {
    const message = backendErrors.find((m) => m.startsWith("Another program"))!;
    expect(launchErrorText(`${message} Fishtrap.exe`, ptT)).toBe(`${pt[message]} Fishtrap.exe`);
  });

  it("translates a queue error that is a catalog key, like the stopped launch (B18 §8, item 7)", () => {
    const message = "The launch stopped before it finished";
    expect(pt[message], message).toBeTruthy();
    expect(pt[message]).not.toBe(message);
    expect(launchErrorText(message, ptT)).toBe(pt[message]);
  });

  it("leaves any other error as it came", () => {
    expect(launchErrorText("Falha no auth ticket: 401", ptT)).toBe("Falha no auth ticket: 401");
    expect(launchErrorText(new Error("x"), ptT)).toBe("Error: x");
  });
});

/**
 * Roblox recusa o ticket com 403 "User is moderated" quando a conta está banida
 * ou restrita. O backend marca o erro (`ACCOUNT_MODERATED_CODE`, em
 * `api/auth.rs`) e a tela troca o JSON por uma frase simples e um botão.
 */
describe("account moderated launch error", () => {
  const raw = 'Failed to get authentication ticket (status 403): {"errors":[{"code":0,"message":"User is moderated"}]}';
  const coded = `${ACCOUNT_MODERATED_CODE}: ${raw}`;
  const pt = ptCommon as Record<string, string>;
  const es = esCommon as Record<string, string>;
  const ptT = (text: string, options?: Record<string, unknown>) =>
    (pt[text] ?? text).replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ""));

  it("uses the same marker as the backend", () => {
    const source = readFileSync(resolve(__dirname, "../../src-tauri/src/api/auth.rs"), "utf8");
    expect(source).toContain(`pub const ACCOUNT_MODERATED_CODE: &str = "${ACCOUNT_MODERATED_CODE}";`);
  });

  it("recognizes the marker, also inside a wrapped error, and the skipped-by-check phrases", () => {
    expect(isAccountModeratedError(coded)).toBe(true);
    expect(isAccountModeratedError(`Failed to get auth ticket for launch: ${coded}`)).toBe(true);
    expect(isAccountModeratedError("Skipped: this account is banned until 20/11/2026 10:00.")).toBe(true);
    expect(isAccountModeratedError("Skipped: Roblox terminated this account.")).toBe(true);
    expect(isAccountModeratedError(raw)).toBe(false);
    expect(isAccountModeratedError("Failed to get authentication ticket (status 429): ")).toBe(false);
    expect(isAccountModeratedError(null)).toBe(false);
  });

  it("shows a plain sentence instead of the JSON, keeping the raw text for the details", () => {
    const text = launchErrorText(coded, (s) => s);
    expect(text).toBe("This account is banned or restricted by Roblox, so it can't join games.");
    expect(text).not.toContain("403");
    expect(moderatedErrorDetail(coded)).toBe(raw);
  });

  it("keeps the skipped phrase (it has the date and the note) as it came", () => {
    const skipped = "Skipped: this account is banned until 20/11/2026 10:00.";
    expect(launchErrorText(skipped, (s) => s)).toBe(skipped);
  });

  it("groups several accounts into one sentence", () => {
    const en = (s: string, o?: Record<string, unknown>) => s.replace(/\{\{(\w+)\}\}/g, (_, n) => String(o?.[n] ?? ""));
    expect(moderatedNoticeText(["A"], en)).toBe("A is banned or restricted by Roblox, so it can't join games.");
    expect(moderatedNoticeText(["A", "B"], en)).toBe(
      "2 accounts are banned or restricted by Roblox, so they can't join games: A, B"
    );
    expect(moderatedHintText(1, (s) => s)).toContain("see the reason");
    expect(moderatedHintText(2, (s) => s)).toContain("Open each one");
  });

  it("is translated to Portuguese and Spanish", () => {
    for (const key of [
      "This account is banned or restricted by Roblox, so it can't join games.",
      "{{name}} is banned or restricted by Roblox, so it can't join games.",
      "{{count}} accounts are banned or restricted by Roblox, so they can't join games: {{names}}",
      "Open it in the browser to see the reason and whether it can be fixed or appealed.",
      "Open each one in the browser to see the reason and whether it can be fixed or appealed.",
    ]) {
      expect(pt[key], key).toBeTruthy();
      expect(es[key], key).toBeTruthy();
    }
    expect(moderatedNoticeText(["Ana"], ptT)).toContain("Ana");
  });
});

/**
 * Regressão (07/12/2026): a conta travada ("confirme que é humano") voltou a ir
 * para o grupo Moderated. O evento `account-moderated` traz o estado lido do
 * Roblox, e o toast de travada não fala em ban (a decisão de 04/12 continua).
 */
describe("account moved to the Moderated group", () => {
  it("is a lock only when Roblox's state says locked", () => {
    expect(movedToModeratedIsLock("locked")).toBe(true);
    for (const state of ["banned", "terminated", "warned", "clean", undefined, null, 3]) {
      expect(movedToModeratedIsLock(state)).toBe(false);
    }
  });

  it("the store toasts a locked account with the not-a-ban sentence", () => {
    const store = readFileSync(resolve(__dirname, "../store.tsx"), "utf8");
    const start = store.indexOf('listen<{ userId: number; group?: string; state?: string }>("account-moderated"');
    expect(start).toBeGreaterThan(-1);
    const body = store.slice(start, start + 1200);
    expect(body).toContain("movedToModeratedIsLock(e.payload.state)");
    expect(body).toContain("lockedNoticeText(");
  });

  it("the backend sends the state with the event", () => {
    const source = readFileSync(resolve(__dirname, "../../src-tauri/src/commands/launch_shared.rs"), "utf8");
    expect(source).toContain('serde_json::json!({ "userId": user_id, "group": MODERATED_GROUP, "state": status.state })');
  });
});
