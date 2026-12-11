/**
 * Leitor de PE para o portão de pilha (docs/features/performance.md, "Pilha da thread principal").
 *
 * Em 08/12/2026 o app caiu com 0xc00000fd: o Tauri copia o future inteiro de um comando async para a pilha de 1 MB
 * da thread PRINCIPAL ao iniciá-lo (quadro ≈ 2× o future), e o de `check_account_report` tinha ~233 KB. Este módulo
 * acha, em cada função do exe, o prólogo `mov eax, imm32; call __chkstk` (o compilador o emite quando o quadro passa
 * de uma página) e devolve o tamanho. Sem dependências: só lê bytes. O CLI é `scripts/check-stack-frames.ts`.
 */

/** Acima disto o quadro de uma função é reprovado (160 KB: o Tauri copia ~2× o future para a pilha de 1 MB). */
export const MAX_FRAME_BYTES = 160 * 1024;


export interface Frame {
  /** RVA do início da função (RUNTIME_FUNCTION.BeginAddress). */
  rva: number;
  /** Bytes do quadro, o imm32 do `mov eax`. */
  size: number;
}

export interface PeInfo {
  stackReserve: number;
  frames: Frame[];
}

/** Lê o cabeçalho PE32+ e todos os quadros de função com `__chkstk` no prólogo. Lança se não for um PE64. */
export function parsePe(b: Uint8Array): PeInfo {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 0x40 || v.getUint16(0, true) !== 0x5a4d) throw new Error("não é um PE (falta MZ)");
  const pe = v.getUint32(0x3c, true);
  if (pe + 24 > b.length || v.getUint32(pe, true) !== 0x4550) throw new Error("não é um PE (falta a assinatura PE)");
  const nsec = v.getUint16(pe + 6, true);
  const optsz = v.getUint16(pe + 20, true);
  const opt = pe + 24;
  if (v.getUint16(opt, true) !== 0x20b) throw new Error("não é um PE32+ (64 bits)");
  const stackReserve = Number(v.getBigUint64(opt + 72, true));
  const excRva = v.getUint32(opt + 112 + 3 * 8, true);
  const excSize = v.getUint32(opt + 112 + 3 * 8 + 4, true);

  const secs: { va: number; size: number; raw: number }[] = [];
  for (let i = 0; i < nsec; i++) {
    const o = opt + optsz + i * 40;
    const vsz = v.getUint32(o + 8, true);
    const va = v.getUint32(o + 12, true);
    const rsz = v.getUint32(o + 16, true);
    const raw = v.getUint32(o + 20, true);
    secs.push({ va, size: Math.max(vsz, rsz), raw });
  }
  const off = (rva: number): number => {
    for (const s of secs) if (rva >= s.va && rva < s.va + s.size) return s.raw + rva - s.va;
    return -1;
  };

  const frames: Frame[] = [];
  const table = excSize ? off(excRva) : -1;
  if (table < 0) return { stackReserve, frames };
  for (let i = 0; i < Math.floor(excSize / 12); i++) {
    const begin = v.getUint32(table + i * 12, true);
    const o = off(begin);
    if (o < 0 || o + 24 > b.length) continue;
    // `mov eax, imm32` (B8) seguido de `call rel32` (E8) nos primeiros bytes; o B8 pode vir depois de um push/sub.
    for (let k = 0; k < 12; k++) {
      if (b[o + k] === 0xb8 && b[o + k + 5] === 0xe8) {
        frames.push({ rva: begin, size: v.getUint32(o + k + 1, true) });
        break;
      }
    }
  }
  return { stackReserve, frames };
}

/** Os quadros acima do limite, do maior para o menor. */
export function bigFrames(info: PeInfo, limit = MAX_FRAME_BYTES): Frame[] {
  return info.frames.filter((f) => f.size > limit).sort((a, b) => b.size - a.size);
}

export function largestFrame(info: PeInfo): Frame | undefined {
  return info.frames.reduce<Frame | undefined>((m, f) => (!m || f.size > m.size ? f : m), undefined);
}
