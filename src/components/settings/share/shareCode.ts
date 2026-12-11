import { previewFastFlagJson, settingLabel, type PreviewChange } from "../../../utils/changePreview";

/*
 * Código de configurações (Settings › Home, 06/12/2026). O TypeScript não
 * decodifica nada: quem lê, valida e grava o código é só o backend
 * (src-tauri/src/data/settings/share_code.rs). Aqui ficam o teto de tamanho,
 * para nem mandar um texto enorme, e a conversão da prévia para a lista de
 * "Review the changes". Doc: docs/features/settings-share-code.md.
 */

export const SHARE_CODE_PREFIX = "MACFG1:";
/** O mesmo teto do backend (`SHARE_CODE_MAX_CHARS`). */
export const SHARE_CODE_MAX_CHARS = 16_384;

export interface ShareChange {
  section: string;
  key: string;
  before: string;
  after: string;
}

export interface ShareSkip {
  key: string;
  reason: "unknown" | "invalid" | "pro" | "same" | "protected";
}

export interface SharePreview {
  changes: ShareChange[];
  skipped: ShareSkip[];
}

export function looksLikeShareCode(text: string): boolean {
  const code = text.trim();
  return code.startsWith(SHARE_CODE_PREFIX) && code.length <= SHARE_CODE_MAX_CHARS;
}

/** O nome que a tela usa para as chaves do código (todos já traduzidos). */
const SHARE_LABELS: Record<string, string> = {
  "General.AccountJoinDelay": "Delay between accounts",
  "General.AccountJoinDelayRandom": "Random delay between accounts",
  "General.AccountJoinDelayMax": "Delay between accounts: top",
  "General.AsyncJoin": "Launch one account at a time",
  "General.WaitForGameJoin": "Start the next account once the previous one is in the game",
  "General.GridAutoFit": "Keep windows in their cells",
  "General.GridBorderless": "Remove window borders in the grid",
  "General.GridCoverTaskbar": "Cover the taskbar",
  "General.ReconnectSameServer": "Reconnect to the same server",
  "General.ReconnectPresenceCheck": "Double-check with Roblox that accounts are still in the game",
};

function labelOf(section: string, key: string): string {
  return SHARE_LABELS[`${section}.${key}`] ?? settingLabel(section, key);
}

/** A prévia do backend no formato da caixa "Review the changes". */
export function toPreviewChanges(preview: SharePreview): PreviewChange[] {
  const out: PreviewChange[] = [];
  for (const change of preview.changes) {
    const key = `${change.section} › ${change.key}`;
    // O backend devolve "" para o que não estava gravado.
    const before = change.before === "" ? null : change.before;
    if (change.section === "Optimization" && change.key.endsWith("FastFlagsJson")) {
      const rows = previewFastFlagJson(before, change.after, `${change.section}.${change.key}`);
      if (rows.length > 0) {
        out.push(...rows);
        continue;
      }
    }
    out.push({ id: `setting:${key}`, scope: "setting", label: labelOf(change.section, change.key), key, before, after: change.after });
  }
  return out;
}
