/**
 * Portão de pilha do exe: reprova quando alguma função tem quadro > 160 KB. Contexto em scripts/stackFrames.ts.
 *
 *   bun run stack-check <exe> [--limit-kb 160]
 *
 * Com o .pdb ao lado do exe, nomeia as funções (dbghelp.dll, via bun:ffi; só no Windows). Sem o .pdb, mostra o RVA.
 * No CI não precisa de nada além do que o runner tem.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { MAX_FRAME_BYTES, bigFrames, largestFrame, parsePe } from "./stackFrames";

const BASE = 0x140000000n;

/** Nomes das funções pelo .pdb ao lado do exe; `undefined` se não der (sem pdb, sem dbghelp, fora do Windows). */
async function symbolizer(exe: string, size: number): Promise<((rva: number) => string) | undefined> {
  const pdb = exe.replace(/\.exe$/i, ".pdb").replace(/-/g, "_");
  if (process.platform !== "win32" || !(existsSync(exe.replace(/\.exe$/i, ".pdb")) || existsSync(pdb))) return undefined;
  try {
    const { dlopen, FFIType, ptr } = await import("bun:ffi");
    const lib = dlopen("dbghelp.dll", {
      SymSetOptions: { args: [FFIType.u32], returns: FFIType.u32 },
      SymInitializeW: { args: [FFIType.u64, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
      SymLoadModuleExW: {
        args: [FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.u32, FFIType.ptr, FFIType.u32],
        returns: FFIType.u64,
      },
      SymFromAddrW: { args: [FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    });
    const wide = (s: string) => Buffer.from(s + "\0", "utf16le");
    const proc = 0x1234n;
    lib.symbols.SymSetOptions(0x2); // UNDNAME
    const dir = wide(dirname(resolve(exe)));
    lib.symbols.SymInitializeW(proc, ptr(dir), 0);
    const full = wide(resolve(exe));
    const loaded = lib.symbols.SymLoadModuleExW(proc, 0n, ptr(full), null, BASE, size, null, 0);
    if (!loaded) return undefined;
    return (rva) => {
      const NAME_MAX = 2000;
      const buf = Buffer.alloc(88 + NAME_MAX * 2);
      buf.writeUInt32LE(88, 0); // SizeOfStruct
      buf.writeUInt32LE(NAME_MAX, 80); // MaxNameLen
      const disp = Buffer.alloc(8);
      if (!lib.symbols.SymFromAddrW(proc, BASE + BigInt(rva), ptr(disp), ptr(buf))) return "?";
      const len = buf.readUInt32LE(76);
      return buf.toString("utf16le", 84, 84 + Math.min(len, NAME_MAX) * 2);
    };
  } catch {
    return undefined;
  }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const at = args.indexOf("--limit-kb");
  const limit = at >= 0 ? Number(args[at + 1]) * 1024 : MAX_FRAME_BYTES;
  const exe = args.find((a, i) => !a.startsWith("--") && (at < 0 || i !== at + 1));
  if (!exe) {
    console.error("uso: bun run stack-check <exe> [--limit-kb 160]");
    return 2;
  }
  const bytes = readFileSync(exe);
  const info = parsePe(bytes);
  const sym = await symbolizer(exe, bytes.length);
  const label = (rva: number) => `0x${rva.toString(16)}${sym ? ` ${sym(rva).slice(0, 200)}` : ""}`;
  const top = largestFrame(info);
  console.log(
    `${exe}: ${info.frames.length} funções com __chkstk; maior quadro ${top ? `${(top.size / 1024).toFixed(1)} KB (${label(top.rva)})` : "nenhum"}; ` +
      `pilha reservada ${(info.stackReserve / 1048576).toFixed(2)} MB`,
  );
  let failed = false;
  for (const f of bigFrames(info, limit)) {
    console.error(`FALHOU: quadro de ${(f.size / 1024).toFixed(1)} KB (limite ${limit / 1024} KB): ${label(f.rva)}`);
    failed = true;
  }
  return failed ? 1 : 0;
}

process.exit(await main());
