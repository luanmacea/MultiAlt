/**
 * Semver com prerelease, para a tela e os scripts (`bun run publish:pro`):
 * `3.1.0-beta.1 < 3.1.0-beta.2 < 3.1.0`. A mesma precedência do crate
 * `semver` do app e de `compareVersions` do servidor de licenças
 * (server/license/src/crypto.ts). Ver docs/pro/beta-testers.md.
 */
export interface Semver {
  major: number;
  minor: number;
  patch: number;
  /** Identificadores do prerelease (`["beta", "2"]`); vazio na stable. */
  pre: string[];
}

const SEMVER = /^v*(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(raw: string | null | undefined): Semver | null {
  const m = SEMVER.exec(String(raw ?? "").trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split(".") : [] };
}

const sign = (n: number) => (n < 0 ? -1 : n > 0 ? 1 : 0);

function comparePre(a: string[], b: string[]): number {
  // Sem prerelease vence: 3.1.0 > 3.1.0-beta.9.
  if (!a.length || !b.length) return a.length === b.length ? 0 : a.length ? -1 : 1;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const na = /^\d+$/.test(a[i]);
    const nb = /^\d+$/.test(b[i]);
    if (na && nb) {
      const d = Number(a[i]) - Number(b[i]);
      if (d !== 0) return sign(d);
    } else if (na !== nb) return na ? -1 : 1;
    else if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return sign(a.length - b.length);
}

/** Negativo, zero ou positivo; `null` se alguma das duas não é semver. */
export function compareSemver(a: string, b: string): number | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  return sign(pa.major - pb.major) || sign(pa.minor - pb.minor) || sign(pa.patch - pb.patch) || comparePre(pa.pre, pb.pre);
}

/** Versão de teste (`-beta.N` ou outro prerelease)? Ilegível conta como não. */
export function isPrerelease(version: string): boolean {
  return (parseSemver(version)?.pre.length ?? 0) > 0;
}

/** `3.1.0` de `v3.1.0-beta.2`; `null` se não é semver. */
export function coreOf(version: string): string | null {
  const v = parseSemver(version);
  return v ? `${v.major}.${v.minor}.${v.patch}` : null;
}
