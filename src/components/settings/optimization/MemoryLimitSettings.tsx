import type { UseSettingsReturn } from "../../../hooks/useSettings";
import { useStore } from "../../../store";
import { NumberField } from "../../ui/NumberField";
import { Toggle } from "../../ui/Toggle";
import { MemoryTrimIntervalField } from "./MemoryTrimIntervalField";

/**
 * Settings › Optimization, "While you play": o teto de memória por cliente
 * (commands/memory_ceiling.rs). Grátis nas duas builds desde 05/12/2026 (foi
 * PRO de 13/11 a 05/12/2026); fica logo abaixo das opções das janelas fora de
 * uso, que continuam PRO (OptimizationProSections.tsx). Só com a feature
 * `memory-trim` no binário. Cada conta muda o seu na página Session.
 */
export function MemoryLimitSettings({ s }: { s: UseSettingsReturn }) {
  const memoryTrim = useStore().platformCapabilities?.supportsMemoryTrim === true;
  if (!memoryTrim) return null;
  return (
    <>
      <NumberField
        value={s.getNumber("Optimization", "MemoryLimit", 0)}
        onChange={(v) => s.setNumber("Optimization", "MemoryLimit", v)}
        label="Memory limit per client"
        description="Measured like the Memory column in Task Manager. Above it, MultiAlt asks Windows to free the client's memory; after that it stays lower until the game needs it again. It asks again at most every 5 minutes, only if the client climbs back over. 0 = no limit. Each account can have its own on the Session page."
        min={0}
        max={65536}
        suffix="MB"
      />
      {/* Corte agendado (lote de referência): só com o teto ligado. */}
      <MemoryTrimIntervalField
        raw={s.get("Optimization", "MemoryTrimEveryMinutes")}
        onChange={(v) => s.set("Optimization", "MemoryTrimEveryMinutes", v)}
        disabled={s.getNumber("Optimization", "MemoryLimit", 0) <= 0}
      />
      {/* Opção própria (11/10/2026): antes era o "Close If Memory Low" do
          Watcher, que liga também a regra de memória baixa. */}
      <Toggle
        checked={s.getBool("Optimization", "CloseOverMemoryLimit")}
        onChange={(v) => s.setBool("Optimization", "CloseOverMemoryLimit", v)}
        label="Close a client that stays over its limit"
        description="If a client is still over its limit a minute after MultiAlt freed its memory, it is closed. Only that client, only windows MultiAlt opened. Off: MultiAlt only frees memory and never closes."
      />
    </>
  );
}
