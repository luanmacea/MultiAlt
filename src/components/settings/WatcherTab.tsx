import { useStore } from "../../store";
import { MovedToWindowManagement } from "../window-management/MovedToWindowManagement";
import * as platform from "../../utils/platform";
import { useTr } from "../../i18n/text";
import { SettingsCallout, SettingsPane } from "./settingsLayout";
import { type UseSettingsReturn } from "../../hooks/useSettings";
import { NumberField } from "../ui/NumberField";
import { TextField } from "../ui/TextField";
import { Toggle } from "../ui/Toggle";
import { SettingsGroup } from "./SettingsGroup";

/**
 * Settings › Watcher: as regras do laço de `src-tauri/src/commands/watcher.rs`.
 * Cada campo é uma chave da seção `[Watcher]` do RAMSettings.ini; o backend
 * relê tudo a cada varredura.
 *
 * As faixas daqui são as da tela; o backend aceita uma faixa maior (um valor
 * editado à mão no INI vale lá, e a tela o trava quando a pessoa mexe).
 */

/** Um número do `[Watcher]`: o que está no INI, ou o padrão do backend. */
type WatcherNumber = { key: string; fallback: number; min: number; max: number };

const SCAN: WatcherNumber = { key: "ScanInterval", fallback: 6, min: 1, max: 60 };
const READ: WatcherNumber = { key: "ReadInterval", fallback: 250, min: 50, max: 5000 };
const NO_CONNECTION: WatcherNumber = { key: "NoConnectionTimeout", fallback: 60, min: 5, max: 600 };
const MEMORY: WatcherNumber = { key: "MemoryLowValue", fallback: 200, min: 50, max: 2048 };

export function WatcherTab({ s }: { s: UseSettingsReturn }) {
  const t = useTr();
  const store = useStore();
  // Só o laço do macOS lê o log em intervalo próprio: no Windows o campo não faria nada.
  const readsLogs = !platform.isWindowsPlatform(store.platformCapabilities);

  const on = (key: string) => s.getBool("Watcher", key);
  const flip = (key: string) => (value: boolean) => s.setBool("Watcher", key, value);
  const numberOf = (field: WatcherNumber) => s.getNumber("Watcher", field.key, field.fallback);
  const save = (field: WatcherNumber) => (value: number) =>
    s.setNumber("Watcher", field.key, Math.min(field.max, Math.max(field.min, Math.round(value))));

  const offlineRule = on("ExitIfNoConnection");
  const memoryRule = on("CloseRbxMemory");
  const titleRule = on("CloseRbxWindowTitle");

  return (
    <SettingsPane>
      <SettingsCallout tone="info">
        <p>
          {t(
            "Every few seconds the watcher checks each Roblox client this app launched and closes the ones that match a rule below."
          )}
        </p>
        <p>
          {t("It never reopens them, ignores clients you started outside the app, and skips the window you are using right now.")}
        </p>
        <p>{t("Memory and window title checks only start 30 seconds after a client opens.")}</p>
      </SettingsCallout>

      <SettingsGroup id="watcher-scanner" title={t("Scanner")}>
      <Toggle
        label="Turn on the Watcher"
        description="Starts the scan loop. With it off, nothing below runs."
        checked={on("Enabled")}
        onChange={flip("Enabled")}
      />
      <NumberField
        label="Scan Interval"
        description="How long the watcher waits between checks of every tracked client."
        value={numberOf(SCAN)}
        onChange={save(SCAN)}
        min={SCAN.min}
        max={SCAN.max}
        suffix="sec"
      />
      {readsLogs && (
        <NumberField
          label="Read Interval"
          description="How often the log file is re-read while the watcher is running."
          value={numberOf(READ)}
          onChange={save(READ)}
          min={READ.min}
          max={READ.max}
          suffix="ms"
        />
      )}

      </SettingsGroup>
      <SettingsGroup id="watcher-connection" title={t("Connection")} aside={undefined}>
      <Toggle
        label="Close when the connection drops"
        description="Closes a client that reports a lost connection and stays that way past the timeout below."
        checked={offlineRule}
        onChange={flip("ExitIfNoConnection")}
      />
      <NumberField
        label="Time without connection"
        description={
          offlineRule ? "How long a client may stay disconnected before it is closed." : "Turn on \"Close when the connection drops\" first"
        }
        value={numberOf(NO_CONNECTION)}
        onChange={save(NO_CONNECTION)}
        min={NO_CONNECTION.min}
        max={NO_CONNECTION.max}
        suffix="sec"
        disabled={!offlineRule}
      />

      </SettingsGroup>
      <SettingsGroup id="watcher-process-behavior" title={t("Process Behavior")}>
      <Toggle
        label="Close on a beta build"
        description="Closes a client that lands on the Roblox Beta app instead of staying in the game."
        checked={on("ExitOnBeta")}
        onChange={flip("ExitOnBeta")}
      />
      <Toggle
        label="Close If Not Responding"
        description="Closes a client whose window stays “Not responding” for 30 seconds."
        checked={on("CloseIfNotResponding")}
        onChange={flip("CloseIfNotResponding")}
      />

      </SettingsGroup>
      <SettingsGroup id="watcher-memory-and-title" title={t("Memory and title")}>
      <Toggle
        label="Close when memory is low"
        description="Closes a client whose memory drops below the threshold, the usual sign of one that froze."
        checked={memoryRule}
        onChange={flip("CloseRbxMemory")}
      />
      <NumberField
        label="Memory Threshold"
        description={
          memoryRule
            ? "A client using less than this (the Memory column in Task Manager) is closed. A client whose memory MultiAlt freed is skipped."
            : "Turn on \"Close when memory is low\" first"
        }
        value={numberOf(MEMORY)}
        onChange={save(MEMORY)}
        min={MEMORY.min}
        max={MEMORY.max}
        suffix="MB"
        disabled={!memoryRule}
      />
      <Toggle
        label="Close when the window title is wrong"
        description="Closes a client whose window title is not exactly the text below. Windows only."
        checked={titleRule}
        onChange={flip("CloseRbxWindowTitle")}
      />
      <TextField
        label="Expected Title"
        value={s.get("Watcher", "ExpectedWindowTitle") || "Roblox"}
        onChange={(value) => s.set("Watcher", "ExpectedWindowTitle", value)}
        placeholder="Roblox"
        disabled={!titleRule}
      />

      <MovedToWindowManagement what={t("Keep window positions")} />
      </SettingsGroup>
    </SettingsPane>
  );
}
