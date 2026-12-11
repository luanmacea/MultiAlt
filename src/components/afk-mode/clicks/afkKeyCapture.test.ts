import { describe, expect, it } from "vitest";
import cases from "./afkKeyCases.json";
import {
  afkCaptureKeyDown,
  afkCaptureKeyUp,
  afkKeyNameFromCode,
  checkAfkKey,
  type AfkKeyEventLike,
} from "./afkKeyCapture";

const BASE = cases.baseKeys;

function ev(code: string, mods: Partial<AfkKeyEventLike> = {}): AfkKeyEventLike {
  return { code, key: "", ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods };
}

/**
 * Os mesmos casos que o Rust roda (`afk_command_tests`): a tela não pode gravar
 * tecla que o backend recusa, nem recusar uma que ele manda.
 */
describe("checkAfkKey — casos compartilhados com o Rust", () => {
  it.each(Object.entries(cases.accepted))("aceita %j como %j", (asked, canonical) => {
    expect(checkAfkKey(asked, BASE)).toEqual({ ok: true, key: canonical });
  });

  it.each(Object.entries(cases.refused))("recusa %j (%s)", (asked, reason) => {
    expect(checkAfkKey(asked, BASE)).toEqual({ ok: false, reason });
  });

  it("toda tecla-base que a captura conhece tem nome no vocabulário do backend", () => {
    for (const name of BASE) {
      const code = /^[A-Z]$/.test(name)
        ? `Key${name}`
        : /^[0-9]$/.test(name)
          ? `Digit${name}`
          : ["Up", "Down", "Left", "Right"].includes(name)
            ? `Arrow${name}`
            : name === "Ctrl"
              ? "ControlLeft"
              : name === "Shift"
                ? "ShiftLeft"
                : name === "Alt"
                  ? "AltLeft"
                  : name;
      expect(afkKeyNameFromCode(code), code).toBe(name);
    }
  });
});

describe("captura de tecla — o que cada tecla faz", () => {
  it("uma tecla sozinha é gravada pelo nome físico, em qualquer layout", () => {
    expect(afkCaptureKeyDown(ev("KeyE", { key: "e" }), BASE)).toEqual({ kind: "save", key: "E" });
    expect(afkCaptureKeyDown(ev("Space", { key: " " }), BASE)).toEqual({ kind: "save", key: "Space" });
    expect(afkCaptureKeyDown(ev("ArrowLeft"), BASE)).toEqual({ kind: "save", key: "Left" });
    expect(afkCaptureKeyDown(ev("NumpadEnter"), BASE)).toEqual({ kind: "save", key: "Enter" });
  });

  it("modificadores segurados entram na combinação, sempre na ordem Ctrl, Shift, Alt", () => {
    expect(afkCaptureKeyDown(ev("KeyE", { ctrlKey: true, shiftKey: true }), BASE)).toEqual({
      kind: "save",
      key: "Ctrl+Shift+E",
    });
    expect(afkCaptureKeyDown(ev("Digit1", { altKey: true }), BASE)).toEqual({ kind: "save", key: "Alt+1" });
  });

  it("modificador apertado espera a tecla principal", () => {
    expect(afkCaptureKeyDown(ev("ShiftLeft", { shiftKey: true }), BASE)).toEqual({
      kind: "wait",
      modifier: "Shift",
      seen: ["Shift"],
    });
    expect(afkCaptureKeyDown(ev("ControlRight", { ctrlKey: true }), BASE)).toEqual({
      kind: "wait",
      modifier: "Ctrl",
      seen: ["Ctrl"],
    });
  });

  it("soltar o modificador sem tecla principal grava ele sozinho; Alt sozinho é recusado", () => {
    const alone = (m: string) => ({ modifier: m, seen: [m] });
    expect(afkCaptureKeyUp(ev("ShiftLeft"), alone("Shift"), BASE)).toEqual({ kind: "save", key: "Shift" });
    expect(afkCaptureKeyUp(ev("ControlLeft"), alone("Ctrl"), BASE)).toEqual({ kind: "save", key: "Ctrl" });
    expect(afkCaptureKeyUp(ev("AltLeft"), alone("Alt"), BASE)).toEqual({ kind: "refuse", reason: "reserved", shown: "Alt" });
  });

  it("soltar um modificador com outro ainda segurado continua esperando", () => {
    expect(afkCaptureKeyUp(ev("ShiftLeft", { ctrlKey: true }), { modifier: "Shift", seen: ["Ctrl", "Shift"] }, BASE)).toEqual({
      kind: "wait",
      modifier: "Ctrl",
      seen: ["Ctrl", "Shift"],
    });
  });

  it("só modificadores juntos (Ctrl, Shift, solta Shift, solta Ctrl) é recusado, nunca vira o modificador sozinho", () => {
    // Sequência real do teste de ponta a ponta do exe (20/11/2026): antes gravava "Ctrl".
    const ctrl = afkCaptureKeyDown(ev("ControlLeft", { ctrlKey: true }), BASE);
    expect(ctrl).toEqual({ kind: "wait", modifier: "Ctrl", seen: ["Ctrl"] });
    const shift = afkCaptureKeyDown(ev("ShiftLeft", { ctrlKey: true, shiftKey: true }), BASE, ctrl.kind === "wait" ? ctrl : null);
    expect(shift).toEqual({ kind: "wait", modifier: "Shift", seen: ["Ctrl", "Shift"] });
    const shiftUp = afkCaptureKeyUp(ev("ShiftLeft", { ctrlKey: true }), shift.kind === "wait" ? shift : null, BASE);
    expect(shiftUp).toEqual({ kind: "wait", modifier: "Ctrl", seen: ["Ctrl", "Shift"] });
    expect(afkCaptureKeyUp(ev("ControlLeft"), shiftUp && shiftUp.kind === "wait" ? shiftUp : null, BASE)).toEqual({
      kind: "refuse",
      reason: "modifiersOnly",
      shown: "Ctrl+Shift",
    });
  });

  it("modificadores juntos seguidos de uma tecla principal gravam a combinação", () => {
    const shift = afkCaptureKeyDown(ev("ShiftLeft", { ctrlKey: true, shiftKey: true }), BASE, {
      modifier: "Ctrl",
      seen: ["Ctrl"],
    });
    expect(shift).toMatchObject({ kind: "wait", seen: ["Ctrl", "Shift"] });
    expect(afkCaptureKeyDown(ev("KeyE", { ctrlKey: true, shiftKey: true }), BASE)).toEqual({ kind: "save", key: "Ctrl+Shift+E" });
  });

  it("tecla solta que não é o modificador esperando não muda nada", () => {
    expect(afkCaptureKeyUp(ev("KeyE"), null, BASE)).toBeNull();
    expect(afkCaptureKeyUp(ev("ShiftLeft"), null, BASE)).toBeNull();
  });

  it("Esc cancela (nunca vira a tecla do modo)", () => {
    expect(afkCaptureKeyDown(ev("Escape", { key: "Escape" }), BASE)).toEqual({ kind: "cancel" });
    expect(afkCaptureKeyDown(ev("Escape", { key: "Escape", ctrlKey: true }), BASE)).toEqual({ kind: "cancel" });
  });

  it("a tecla do Windows é recusada, sozinha ou na combinação", () => {
    expect(afkCaptureKeyDown(ev("MetaLeft", { metaKey: true }), BASE)).toMatchObject({
      kind: "refuse",
      reason: "windowsKey",
    });
    expect(afkCaptureKeyDown(ev("KeyE", { metaKey: true }), BASE)).toMatchObject({ kind: "refuse", reason: "windowsKey" });
  });

  it("Alt+F4 é recusado: fecharia o cliente", () => {
    expect(afkCaptureKeyDown(ev("F4", { altKey: true }), BASE)).toEqual({
      kind: "refuse",
      reason: "closesClient",
      shown: "Alt+F4",
    });
  });

  it("o que o Windows guarda para si é recusado", () => {
    expect(afkCaptureKeyDown(ev("Tab", { altKey: true }), BASE)).toMatchObject({ reason: "reserved", shown: "Alt+Tab" });
    expect(afkCaptureKeyDown(ev("F10"), BASE)).toMatchObject({ reason: "reserved" });
  });

  it("tecla que o backend não sabe mandar é recusada com o nome que a pessoa viu", () => {
    expect(afkCaptureKeyDown(ev("Semicolon", { key: "ç" }), BASE)).toEqual({
      kind: "refuse",
      reason: "unsupported",
      shown: "Ç",
    });
    // Nome de tecla com mais de uma letra aparece legível, não em caixa alta.
    expect(afkCaptureKeyDown(ev("CapsLock", { key: "CapsLock" }), BASE)).toEqual({
      kind: "refuse",
      reason: "unsupported",
      shown: "Caps Lock",
    });
    expect(afkCaptureKeyDown(ev("ScrollLock", { key: "ScrollLock" }), BASE)).toMatchObject({ shown: "Scroll Lock" });
    expect(afkCaptureKeyDown(ev("F14", { key: "F14" }), BASE)).toMatchObject({ reason: "unsupported", shown: "F14" });
    // F13 existe no vocabulário (item 12): apertada (teclado que tem), grava.
    expect(afkCaptureKeyDown(ev("F13", { key: "F13" }), BASE)).toEqual({ kind: "save", key: "F13" });
    // Vocabulário ainda não carregado: nada é gravado às cegas.
    expect(afkCaptureKeyDown(ev("KeyE"), [])).toMatchObject({ kind: "refuse", reason: "unsupported" });
  });
});
