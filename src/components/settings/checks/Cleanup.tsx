import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTr } from "../../../i18n/text";
import { Button } from "../../ui/Button";
import { SettingsGroup } from "../SettingsGroup";
import { SettingRow } from "../settingsLayout";
import { formatBytes } from "../BackupsTab";

type CleanupCategory = "logs" | "dumps" | "cache" | "avatarImages";

interface CleanupSize {
  category: CleanupCategory;
  bytes: number;
  items: number;
}

interface CleanupGate {
  open: boolean;
  reason: string | null;
}

interface CleanupReport {
  removed: number;
  bytesFreed: number;
  skipped: number;
  stopped: string | null;
}

const ORDER: CleanupCategory[] = ["logs", "dumps", "cache", "avatarImages"];

/**
 * Limpeza (commands/cleanup.rs): o tamanho de cada categoria primeiro; o
 * "Clean" só com o Roblox fechado e nenhum launch (o backend confere de novo
 * antes de cada arquivo). Nunca toca nas pastas de versão nem no canal.
 */
export function Cleanup({ active }: { active: boolean }) {
  const t = useTr();
  const [sizes, setSizes] = useState<CleanupSize[] | null>(null);
  const [gate, setGate] = useState<CleanupGate | null>(null);
  const [chosen, setChosen] = useState<CleanupCategory[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [nextSizes, nextGate] = await Promise.all([
        invoke<CleanupSize[]>("measure_cleanup"),
        invoke<CleanupGate>("get_cleanup_gate"),
      ]);
      setSizes(nextSizes ?? []);
      setGate(nextGate ?? null);
    } catch {
      setSizes([]);
    }
  }, []);

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);

  async function clean() {
    setBusy(true);
    setResult(null);
    try {
      const report = await invoke<CleanupReport>("run_cleanup", { categories: chosen });
      const freed = t("Freed {{size}} ({{count}} items).", { size: formatBytes(report.bytesFreed), count: report.removed });
      setResult(report.stopped ? `${freed} ${t(report.stopped)}` : freed);
      setChosen([]);
      await refresh();
    } catch {
      setResult(t("Couldn't clean. Try again in a moment."));
    } finally {
      setBusy(false);
    }
  }

  const diskChosen = chosen.some((c) => c !== "avatarImages");
  const blocked = diskChosen && gate !== null && !gate.open;
  // Os textos com `t` literal, para o extrator achar as chaves.
  const labels: Record<CleanupCategory, { label: string; hint: string }> = {
    logs: { label: t("Logs"), hint: t("The Roblox log files.") },
    dumps: { label: t("Crash dumps"), hint: t("The files Roblox writes when it crashes.") },
    cache: { label: t("Roblox cache"), hint: t("Downloaded game files Roblox fetches again when needed.") },
    avatarImages: {
      label: t("Avatar pictures"),
      hint: t("The list of pictures MultiAlt keeps in memory; they load again when shown."),
    },
  };
  const gateReason = gate && !gate.open && gate.reason ? t(gate.reason) : null;
  const notice = gateReason ?? result;
  const toggle = (category: CleanupCategory) =>
    setChosen((now) => (now.includes(category) ? now.filter((c) => c !== category) : [...now, category]));

  return (
    <SettingsGroup id="checks-cleanup" title={t("Clean up")}>
      {ORDER.map((category) => {
        const size = sizes?.find((x) => x.category === category);
        const amount =
          size === undefined
            ? t("Measuring...")
            : category === "avatarImages"
              ? t("{{count}} saved", { count: size.items })
              : formatBytes(size.bytes);
        return (
          <SettingRow
            key={category}
            label={
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={chosen.includes(category)} onChange={() => toggle(category)} />
                {labels[category].label}
              </label>
            }
            description={labels[category].hint}
            control={<span className="text-[12.5px] font-medium text-[var(--ink)]">{amount}</span>}
          />
        );
      })}
      <SettingRow
        label={t("Clean the chosen items")}
        description={t("Only with Roblox closed. Roblox versions, your Roblox settings and the Roblox channel are never touched.")}
        control={
          <Button size="sm" onClick={() => void clean()} disabled={busy || chosen.length === 0 || blocked}>
            {t("Clean")}
          </Button>
        }
        below={
          notice ? (
            <p
              role="status"
              className={gateReason ? "text-[12.5px] font-medium text-[var(--status-launching-ink)]" : "text-[12.5px] text-[var(--ink-muted)]"}
            >
              {notice}
            </p>
          ) : undefined
        }
      />
    </SettingsGroup>
  );
}
