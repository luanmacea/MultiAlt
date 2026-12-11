// Tipos e textos da página Mods (docs/features/mods.md). O backend devolve
// erros como código (`in_use`, `refused:<arquivo>:<motivo>`...); a frase simples
// nasce aqui, traduzida. Lógica pura, sem React: testada em modsView.test.ts.

/** O que o `mod.json` de um pacote diz de si (já cortado e limpo no backend). */
export interface ModsMeta {
  name: string;
  author: string;
  version: string;
  description: string;
}

/** Um pacote importado (`mods_list`). */
export interface ModsPack {
  id: string;
  meta: ModsMeta;
  enabled: boolean;
  order: number;
  importedAt: number;
  files: number;
  bytes: number;
}

export type ModsTargetStatus = "applied" | "notApplied" | "appliedToOldBuild";

/** Uma pasta de versão do Roblox onde os mods podem ir. */
export interface ModsTarget {
  dir: string;
  label: string;
  kind: "official" | "catalog";
  /** A pasta oficial mais nova (a que o Roblox usa agora). */
  current: boolean;
  status: ModsTargetStatus;
  appliedFiles: number;
  /** Há cliente do Roblox aberto desta pasta (inclusive pelo site). */
  inUse: boolean;
}

export interface ModsView {
  packs: ModsPack[];
  targets: ModsTarget[];
  /** A pasta oficial atual está sem mods, mas uma anterior tinha: o Roblox atualizou. */
  robloxUpdated: boolean;
  /** Fora do Windows não há pasta de versão para mexer. */
  supported: boolean;
}

/** Prévia de um pacote escolhido, antes de "Add pack" (`mods_inspect`). */
export interface PackPreview {
  token: string;
  fileName: string;
  meta: ModsMeta;
  files: number;
  bytes: number;
  ignored: number;
}

export interface ApplyReport {
  files: number;
  restored: number;
}

export interface RestoreReport {
  restored: number;
  skipped: string[];
  tampered: string[];
}

type Translate = (text: string, options?: Record<string, unknown>) => string;

/** Tamanho legível ("12.4 MB"). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

/** `refused:<arquivo>:<motivo>`: o arquivo pode ter `:` (nome cru do zip), o motivo não. */
function splitRefused(rest: string): { file: string; why: string } {
  const at = rest.lastIndexOf(":");
  if (at < 0) return { file: rest, why: "" };
  return { file: rest.slice(0, at), why: rest.slice(at + 1) };
}

/** `io:<caminho>:<motivo do Windows>`: o caminho já foi conferido (sem `:`), o motivo pode ter. */
function splitFirst(rest: string): { file: string; why: string } {
  const at = rest.indexOf(":");
  if (at < 0) return { file: rest, why: "" };
  return { file: rest.slice(0, at), why: rest.slice(at + 1) };
}

/** A frase simples para um código de erro dos comandos `mods_*`. */
export function refusalText(code: string, t: Translate): string {
  const raw = code.startsWith("Error: ") ? code.slice("Error: ".length) : code;
  switch (raw) {
    case "in_use":
      return t("Close the Roblox windows that use this version first.");
    case "not_allowed":
      return t("Mods can only go into a Roblox version folder.");
    case "busy":
      return t("Another mods action is still running. Try again in a moment.");
    case "too_big":
      return t("This pack is too big: at most 1 GB, 20,000 files and 256 MB per file.");
    case "not_zip":
      return t("That file isn't a zip the app can read.");
    case "damaged":
      return t("That zip is damaged. Download it again.");
    case "encrypted":
      return t("That zip has a password. Packs with a password can't be added.");
    case "empty":
      return t("This pack has no textures, sounds or fonts.");
    case "journal":
      return t("The record of applied mods can't be read, so nothing was changed.");
    case "unsupported":
      return t("Mods work on Windows only.");
    case "expired":
      return t("Choose the pack again.");
    case "not_found":
      return t("That pack is no longer in the list.");
    case "local_only":
      return t("Choose a pack saved on this PC.");
    case "index":
      return t("The list of packs can't be read, so nothing was changed.");
  }
  if (raw.startsWith("refused:")) {
    const { file, why } = splitRefused(raw.slice("refused:".length));
    switch (why) {
      case "type":
        return t("This pack has a file that isn't a texture, sound or font ({{file}}), so it wasn't added.", { file });
      case "outside":
        return t("This pack has a file outside the content folders ({{file}}), so it wasn't added.", { file });
      case "name":
        return t("This pack has a file name Windows can't use safely ({{file}}), so it wasn't added.", { file });
      case "bytes":
        return t("A file in this pack isn't what its name says ({{file}}), so the pack wasn't added.", { file });
      case "too_big":
        return t("A file in this pack is too big ({{file}}), so the pack wasn't added.", { file });
      case "duplicate":
        return t("This pack has the same file twice ({{file}}), so it wasn't added.", { file });
      case "link":
        return t("This pack has a shortcut or link ({{file}}), so it wasn't added.", { file });
    }
  }
  if (raw.startsWith("tampered:")) {
    return t("A kept copy of an original file was changed, so it wasn't put back ({{file}}).", {
      file: raw.slice("tampered:".length),
    });
  }
  if (raw.startsWith("library:")) {
    return t("A file in the mods folder was changed by hand ({{file}}). Remove that pack and add it again.", {
      file: raw.slice("library:".length),
    });
  }
  if (raw.startsWith("io:")) {
    const { file, why } = splitFirst(raw.slice("io:".length));
    return t("Could not change {{file}} ({{why}}). What this apply had changed was put back.", { file, why });
  }
  return t("Something went wrong: {{error}}", { error: raw });
}

/** Rótulo curto do estado de uma pasta. */
export function statusText(target: ModsTarget, t: Translate): string {
  switch (target.status) {
    case "applied":
      return t("Mods applied ({{count}} files)", { count: target.appliedFiles });
    case "appliedToOldBuild":
      return t("Mods on an older Roblox version");
    default:
      return t("No mods");
  }
}

/** A ordem nova depois de mover um pacote uma posição para cima/baixo. */
export function movePack(ids: string[], id: string, delta: -1 | 1): string[] {
  const from = ids.indexOf(id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= ids.length) return ids;
  const next = [...ids];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** A pasta que a página mostra primeiro: a oficial atual, senão a primeira. */
export function defaultTarget(targets: ModsTarget[]): ModsTarget | undefined {
  return targets.find((x) => x.current) ?? targets[0];
}
