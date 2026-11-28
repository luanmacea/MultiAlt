/**
 * Vitrine das funções PRO: nome e descrição curta de cada uma. É **só isto**
 * que a build grátis leva de cada função paga — o selo, a tela de bloqueio e a
 * página Plans usam este catálogo. Os códigos batem com `ProFeature::code`
 * em src-tauri/src/license/mod.rs.
 */
export type ProFeatureCode =
  | "live"
  | "python_scripts"
  | "avatars"
  | "account_creator"
  | "recordings"
  | "discord_webhook"
  | "account_status"
  | "groups"
  | "memory_limit"
  | "cpu_control"
  | "background_windows"
  | "restore_roblox_settings"
  | "best_window_size"
  | "account_overrides"
  | "js_editor"
  | "batch_actions"
  | "launch_presets"
  | "webview"
  | "easy_setup"
  | "vip_link_check"
  | "easy_setup_max"
  | "session_history"
  | "auto_reconnect"
  | "backups"
  | "drop_report"
  | "overlay"
  | "hide_from_capture"
  | "memory_growth_restart"
  | "custom_gradient"
  | "fastflag_presets"
  | "usage_report";

export interface ProFeatureInfo {
  code: ProFeatureCode;
  /** Texto em inglês (chave do i18n). */
  title: string;
  description: string;
}

export const PRO_FEATURES: readonly ProFeatureInfo[] = [
  { code: "live", title: "MultiAlt Live", description: "A live grid of every account's window, ready to stream." },
  { code: "python_scripts", title: "Python scripts", description: "Automate the Roblox client with Python, with an editor, inspector and dashboard." },
  { code: "avatars", title: "Avatars", description: "Build free avatars and dress many accounts at once." },
  { code: "account_creator", title: "Account creator", description: "Create Roblox accounts with the sign-up form filled in for you." },
  { code: "recordings", title: "AFK recordings", description: "Record clicks and keys once and replay them on every account." },
  { code: "discord_webhook", title: "Discord alerts", description: "Get Discord alerts, a live status message and a daily summary." },
  { code: "account_status", title: "Account status", description: "Check an account in one click: session, bans, account status, terms and details, with a verdict on top." },
  { code: "groups", title: "Groups", description: "Find Roblox groups and join them with many accounts at once, one account at a time." },
  { code: "memory_limit", title: "Memory limit", description: "Set a memory ceiling for each client: MultiAlt frees a client's memory above it and can close one that stays over." },
  { code: "cpu_control", title: "CPU control", description: "Give each client a CPU priority, so the account you play wins when the PC runs out of CPU, and hard-limit AFK alts to a fraction of a core." },
  { code: "background_windows", title: "Background windows", description: "Free memory from the Roblox windows you're not using and mute them: only the window you're playing makes sound." },
  { code: "restore_roblox_settings", title: "Restore Roblox settings", description: "Puts your own FPS, volume, graphics, window and FastFlags back as soon as no Roblox is open, so the game you open from the website is not left with MultiAlt's settings." },
  { code: "best_window_size", title: "Best window size", description: "When the grid arranges the windows, each one gets the largest size that still fits all of them on your monitors." },
  { code: "account_overrides", title: "Per-account settings", description: "Give each account its own FPS, volume, quality and screen mode." },
  { code: "js_editor", title: "JavaScript workspace", description: "Script folders with an Explorer, global functions every script can use, a dashboard, a terminal with filters, and a code editor with Ctrl+Space and API docs on hover." },
  { code: "batch_actions", title: "Batch actions", description: "Check, friend, follow and change passwords on many accounts at once." },
  { code: "launch_presets", title: "Launch presets", description: "Open and close a saved set of accounts and games with one click or on a schedule." },
  { code: "webview", title: "Roblox website", description: "Browse roblox.com inside MultiAlt, signed in as the selected account." },
  { code: "easy_setup", title: "One-click optimization", description: "Easy setup applies the whole plan for you: frame rate, graphics, memory limit and CPU priority, with your main account left out of the cuts, and one click to undo it." },
  { code: "easy_setup_max", title: "Find my maximum", description: "Easy setup finds the most accounts this PC runs comfortably, with room to spare, and an Extreme efficiency mode with 1 FPS and the smallest windows for alts standing AFK, plus optional performance FastFlags." },
  { code: "vip_link_check", title: "VIP link check", description: "MultiAlt checks whether the VIP server links saved in your favorites still work and flags the ones that changed, expired or whose server was turned off." },
  { code: "session_history", title: "Session history", description: "Every game session you played, with each account's join and leave times, time in game, drops, rejoins and server." },
  { code: "auto_reconnect", title: "Reconnect accounts that drop", description: "When an account loses its connection, gets kicked or crashes, MultiAlt opens it again in the same game, with each account's own choice." },
  { code: "backups", title: "Backups", description: "Keep copies of your accounts, settings, scripts and themes, and restore any of them in one click with a safety copy made first." },
  { code: "drop_report", title: "Drop report", description: "Why your accounts dropped: the reasons ranked, when it happened, each drop with what explains it, and findings that point to the fix." },
  { code: "overlay", title: "Overlay", description: "A small always-on-top panel in a corner of the screen, opened with Ctrl+Shift+O: AFK mode, accounts in game, dropped and reconnecting, and recent drops, while you use the PC." },
  { code: "hide_from_capture", title: "Hide from recordings", description: "Keep MultiAlt's window and the overlay out of OBS, Discord and other recordings and streams, while you still see them on your screen." },
  { code: "memory_growth_restart", title: "Restart clients that leak memory", description: "When a client's memory grows several times over since it joined the game, MultiAlt restarts it and it reconnects to the same server, one client at a time." },
  { code: "custom_gradient", title: "Custom gradient", description: "Paint the app's background with your own gradient: pick 2 to 4 colors, the direction and the intensity, or let Surprise me find a palette that keeps every text readable." },
  { code: "fastflag_presets", title: "Ready-made graphics profiles", description: "Add a whole set of lighter graphics FastFlags to a profile in one click: Nuke rendering, More FPS or Less video memory." },
  { code: "usage_report", title: "Usage report", description: "See what each Roblox window really uses on this PC, by setting and by game, with a before and after when you change a setting, and let Easy setup plan with these numbers." },
];

export function proFeature(code: ProFeatureCode): ProFeatureInfo {
  return PRO_FEATURES.find((f) => f.code === code) ?? PRO_FEATURES[0];
}

const PRO_REQUIRED = "PRO_REQUIRED:";

/** O comando recusou por falta de PRO? Devolve qual função, ou `null`. */
export function proRequiredFeature(error: unknown): ProFeatureCode | null {
  const text = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  if (!text.startsWith(PRO_REQUIRED)) return null;
  const code = text.slice(PRO_REQUIRED.length).trim();
  return PRO_FEATURES.some((f) => f.code === code) ? (code as ProFeatureCode) : null;
}
