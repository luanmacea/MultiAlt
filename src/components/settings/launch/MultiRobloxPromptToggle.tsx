import type { UseSettingsReturn } from "../../../hooks/useSettings";
import { Toggle } from "../../ui/Toggle";

/**
 * `General.AskEnableMultiRbx`: a pergunta "ligar o Multi Roblox?" antes de abrir
 * várias contas (`ask_enable_multi_roblox`, launch_shared.rs). Grátis desde
 * 14/11/2026 (foi PRO, `multi_roblox_prompt`, de 12 a 14/11).
 */
export function MultiRobloxPromptToggle({ s }: { s: UseSettingsReturn }) {
  return (
    <Toggle
      checked={s.get("General", "AskEnableMultiRbx", "true") !== "false"}
      onChange={(v) => s.setBool("General", "AskEnableMultiRbx", v)}
      label="Ask to turn on Multi Roblox when opening several accounts"
      description="With Multi Roblox off, Roblox keeps only one account open. This asks before the launch whether to turn it on."
    />
  );
}
