import type { LaunchLogEntry } from "../store";

/**
 * Avisos de configuração que o último launch de uma conta deixou no Console
 * (passo `settings`, nível `warn`) e que a pessoa precisa ver sem abrir o
 * Console: as frases são as do backend (`commands/launch_shared.rs`).
 */
export const SETTINGS_NOTICE_KEYS = [
  "GlobalBasicSettings_13.xml not found; Roblox creates it after the first close, so graphics, volume and window settings were not applied",
  "Roblox opened through its own handler this time, so this launch's FastFlags and graphics may not apply",
] as const;

/** Os avisos do launch mais recente da conta (some quando um launch novo começa). */
export function launchSettingsNotices(logs: readonly LaunchLogEntry[], userId: number): string[] {
  const found = new Set<string>();
  for (let i = logs.length - 1; i >= 0; i--) {
    const entry = logs[i];
    if (entry.userId !== userId) continue;
    if (entry.step === "start") break;
    if (entry.step === "settings" && entry.level === "warn" && entry.key) {
      if ((SETTINGS_NOTICE_KEYS as readonly string[]).includes(entry.key)) found.add(entry.key);
    }
  }
  return SETTINGS_NOTICE_KEYS.filter((key) => found.has(key));
}
