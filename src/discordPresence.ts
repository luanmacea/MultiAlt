/*
 * Discord Rich Presence (onda 8 do lote RAM+; docs/features/discord-presence.md).
 * Chaves de `General`: `DiscordPresence` (só "true" liga) e
 * `DiscordPresenceAppId` (vazio por padrão: o app do Discord é do dono, D5).
 */

/** ID de app do Discord: 17 a 20 dígitos. */
export function isValidDiscordAppId(value: string | undefined): boolean {
  return /^\d{17,20}$/.test((value ?? "").trim());
}

/** Só liga com a chave ligada E um ID que vale; ID vazio nunca abre nada. */
export function presenceTarget(
  general: { DiscordPresence?: string; DiscordPresenceAppId?: string } | undefined,
): string | null {
  if (general?.DiscordPresence !== "true") return null;
  const id = (general.DiscordPresenceAppId ?? "").trim();
  return isValidDiscordAppId(id) ? id : null;
}
