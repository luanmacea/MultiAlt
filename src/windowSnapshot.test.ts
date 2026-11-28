import { describe, expect, it } from "vitest";
import {
  clientFromPoint,
  nudgePoint,
  pointFromClient,
  roundPct,
  snapshotAgeSeconds,
  snapshotErrorCode,
} from "./windowSnapshot";

const RECT = { left: 100, top: 50, width: 400, height: 200 };

describe("pré-visualização — porcentagem ↔ pixels", () => {
  it("o ponteiro sobre a imagem vira porcentagem da janela, com uma casa", () => {
    expect(pointFromClient(300, 150, RECT)).toEqual({ x: 50, y: 50 });
    expect(pointFromClient(100, 50, RECT)).toEqual({ x: 0, y: 0 });
    expect(pointFromClient(500, 250, RECT)).toEqual({ x: 100, y: 100 });
    expect(pointFromClient(201.37, 112.9, RECT)).toEqual({ x: 25.3, y: 31.5 });
  });

  it("fora da imagem, gruda na borda (arrastar até fora não leva o ponto para fora da janela)", () => {
    expect(pointFromClient(-40, 999, RECT)).toEqual({ x: 0, y: 100 });
  });

  it("imagem sem tamanho ainda não tem ponto", () => {
    expect(pointFromClient(10, 10, { left: 0, top: 0, width: 0, height: 0 })).toBeNull();
  });

  it("ida e volta: o ponto desenhado cai onde o ponteiro estava", () => {
    const point = { x: 37.5, y: 62.5 };
    const at = clientFromPoint(point, RECT);
    expect(at).toEqual({ x: 250, y: 175 });
    expect(pointFromClient(at.x, at.y, RECT)).toEqual(point);
  });

  it("roundPct trava em 0–100 e trata lixo como o meio", () => {
    expect(roundPct(-3)).toBe(0);
    expect(roundPct(101)).toBe(100);
    expect(roundPct(Number.NaN)).toBe(50);
    expect(roundPct(12.345)).toBe(12.3);
  });

  it("setas mexem 1%, com Shift 0.1%, sem sair da janela", () => {
    expect(nudgePoint({ x: 50, y: 50 }, "ArrowRight", false)).toEqual({ x: 51, y: 50 });
    expect(nudgePoint({ x: 50, y: 50 }, "ArrowUp", true)).toEqual({ x: 50, y: 49.9 });
    expect(nudgePoint({ x: 0, y: 100 }, "ArrowLeft", false)).toEqual({ x: 0, y: 100 });
    expect(nudgePoint({ x: 0, y: 100 }, "ArrowDown", false)).toEqual({ x: 0, y: 100 });
    expect(nudgePoint({ x: 1, y: 1 }, "Enter", false)).toBeNull();
  });
});

describe("pré-visualização — foto", () => {
  it("o erro do backend vira um código conhecido; o resto é falha de captura", () => {
    expect(snapshotErrorCode("minimized")).toBe("minimized");
    expect(snapshotErrorCode("noWindow")).toBe("noWindow");
    expect(snapshotErrorCode("blank")).toBe("blank");
    expect(snapshotErrorCode(new Error("boom"))).toBe("captureFailed");
    expect(snapshotErrorCode(undefined)).toBe("captureFailed");
  });

  it("a idade da foto em segundos inteiros, nunca negativa", () => {
    expect(snapshotAgeSeconds(1_000, 3_999)).toBe(2);
    expect(snapshotAgeSeconds(5_000, 4_000)).toBe(0);
  });
});
