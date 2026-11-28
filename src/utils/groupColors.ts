/**
 * Cor da barra de título por grupo (ideia 52): `General.GroupColors` é um JSON
 * `{"nome do grupo":"#rrggbb"}`. O backend pinta a janela do Roblox das contas
 * do grupo (`commands/title_color.rs`); aqui só se lê e se grava o mapa.
 */
export const GROUP_COLORS_KEY = "GroupColors";

const HEX = /^#[0-9a-fA-F]{6}$/;

export function isHexColor(value: string): boolean {
  return HEX.test(value.trim());
}

/** O mapa gravado. JSON estragado, nome vazio ou cor fora de `#rrggbb` são ignorados. */
export function parseGroupColors(raw: string | undefined | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (name.trim() && typeof value === "string" && isHexColor(value)) out[name.trim()] = value.trim().toLowerCase();
    }
    return out;
  } catch {
    return {};
  }
}

/** O mapa com a cor de `group` trocada (ou tirada, com `null`), pronto para gravar. */
export function withGroupColor(raw: string | undefined | null, group: string, color: string | null): string {
  const map = parseGroupColors(raw);
  const key = group.trim();
  if (!key) return JSON.stringify(map);
  if (color && isHexColor(color)) map[key] = color.trim().toLowerCase();
  else delete map[key];
  return JSON.stringify(map);
}
