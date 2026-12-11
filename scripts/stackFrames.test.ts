import { describe, expect, it } from "vitest";
import { MAX_FRAME_BYTES, bigFrames, largestFrame, parsePe } from "./stackFrames";

/** Monta um PE64 mínimo: .text em RVA 0x1000 (raw 0x400) e .pdata em RVA 0x2000 (raw 0x600), uma função por prólogo. */
function craftPe(prologues: number[][], stackReserve = 0x100000): Uint8Array {
  const b = new Uint8Array(0x800);
  const v = new DataView(b.buffer);
  v.setUint16(0, 0x5a4d, true);
  v.setUint32(0x3c, 0x80, true);
  v.setUint32(0x80, 0x4550, true);
  v.setUint16(0x80 + 6, 2, true); // seções
  v.setUint16(0x80 + 20, 240, true); // SizeOfOptionalHeader
  const opt = 0x80 + 24;
  v.setUint16(opt, 0x20b, true);
  v.setBigUint64(opt + 72, BigInt(stackReserve), true);
  v.setUint32(opt + 112 + 24, 0x2000, true);
  v.setUint32(opt + 112 + 28, prologues.length * 12, true);
  const sec = (i: number, va: number, raw: number) => {
    const o = opt + 240 + i * 40;
    v.setUint32(o + 8, 0x200, true);
    v.setUint32(o + 12, va, true);
    v.setUint32(o + 16, 0x200, true);
    v.setUint32(o + 20, raw, true);
  };
  sec(0, 0x1000, 0x400);
  sec(1, 0x2000, 0x600);
  prologues.forEach((code, i) => {
    const fn = 0x1000 + i * 0x40;
    b.set(code, 0x400 + i * 0x40);
    v.setUint32(0x600 + i * 12, fn, true);
    v.setUint32(0x600 + i * 12 + 4, fn + 0x30, true);
  });
  return b;
}

/** `mov eax, size; call __chkstk` (o `sub rsp` e o resto não importam). */
const chkstk = (size: number, pad = 0) => [
  ...new Array(pad).fill(0x90),
  0xb8, size & 255, (size >> 8) & 255, (size >> 16) & 255, (size >> 24) & 255,
  0xe8, 0, 0, 0, 0,
];

describe("stack frame check (portão de pilha, 08/12/2026)", () => {
  it("fails a function with a 0x30000-byte frame", () => {
    const info = parsePe(craftPe([chkstk(0x1000), chkstk(0x30000)]));
    expect(bigFrames(info)).toEqual([{ rva: 0x1040, size: 0x30000 }]);
    expect(0x30000).toBeGreaterThan(MAX_FRAME_BYTES);
  });

  it("passes a function with a 0x1000-byte frame", () => {
    const info = parsePe(craftPe([chkstk(0x1000)]));
    expect(info.frames).toEqual([{ rva: 0x1000, size: 0x1000 }]);
    expect(bigFrames(info)).toEqual([]);
    expect(largestFrame(info)?.size).toBe(0x1000);
  });

  it("finds the prologue after a few leading instructions and ignores plain code", () => {
    const info = parsePe(craftPe([chkstk(0x20000, 3), [0x55, 0x48, 0x89, 0xe5, 0xc3]]));
    expect(info.frames).toEqual([{ rva: 0x1000, size: 0x20000 }]);
  });

  it("reads the stack reserve from the header", () => {
    expect(parsePe(craftPe([], 0x800000)).stackReserve).toBe(0x800000);
  });

  it("rejects a file that is not a 64-bit PE", () => {
    expect(() => parsePe(new Uint8Array(0x100))).toThrow();
  });
});
