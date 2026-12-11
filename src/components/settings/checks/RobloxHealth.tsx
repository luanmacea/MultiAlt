import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTr } from "../../../i18n/text";
import type { UseSettingsReturn } from "../../../hooks/useSettings";
import { Button } from "../../ui/Button";
import { SectionLabel } from "../../ui/SectionLabel";
import { Toggle } from "../../ui/Toggle";
import { SettingRow } from "../settingsLayout";
import { shortHash } from "../versions/versionsShared";

interface RobloxStatus {
  operational: boolean;
  overall: string;
  updated: string | null;
  problems: { group: string; name: string; status: string }[];
}

interface ClientCard {
  current: string | null;
  installed: string | null;
  state: "upToDate" | "updateAvailable" | "missing" | "unknown";
}

/**
 * Status do Roblox (api/roblox_status.rs): pedido ao backend só quando a seção
 * abre. Os nomes dos serviços vêm do status.io, em inglês.
 */
export function RobloxStatusRow({ active }: { active: boolean }) {
  const t = useTr();
  const [status, setStatus] = useState<RobloxStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      setStatus(await invoke<RobloxStatus>("get_roblox_status"));
    } catch {
      setStatus(null);
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  let text = t("Checking...");
  if (failed) text = t("Couldn't reach the Roblox status page.");
  else if (status?.operational) text = t("All Roblox services are working.");
  else if (status) text = t("Roblox reports a problem: {{status}}.", { status: status.overall });

  return (
    <>
      <SectionLabel>Roblox</SectionLabel>
      <SettingRow
        label={t("Roblox status")}
        description={text}
        control={
          <Button size="sm" variant="ghost" onClick={() => void load()} disabled={loading}>
            {t("Refresh")}
          </Button>
        }
        below={
          status && status.problems.length > 0 ? (
            <ul className="set-output space-y-1">
              {status.problems.map((p) => (
                <li key={`${p.group}:${p.name}`} className="flex justify-between gap-3 text-[12.5px]">
                  <span className="font-medium text-[var(--ink)]">
                    {p.group} · {p.name}
                  </span>
                  <span className="font-medium text-[var(--status-launching-ink)]">{p.status}</span>
                </li>
              ))}
            </ul>
          ) : undefined
        }
      />
    </>
  );
}

/**
 * Cartão do cliente Roblox (platform/windows/roblox_client_card.rs): a build
 * que o launch abre, se há atualização, e baixá-la numa pasta nova. Nunca
 * mexe no canal, nunca roda o instalador do Roblox, nunca troca uma pasta
 * que já existe. O download sozinho nasce desligado.
 */
export function RobloxClientCard({ s, active }: { s: UseSettingsReturn; active: boolean }) {
  const t = useTr();
  const [card, setCard] = useState<ClientCard | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setCard(await invoke<ClientCard>("get_roblox_client_card"));
    } catch {
      setCard(null);
    }
  }, []);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  async function download() {
    setBusy(true);
    setMessage(null);
    try {
      const downloaded = await invoke<boolean>("download_roblox_update");
      setMessage(downloaded ? t("Downloaded. The next launch uses it.") : t("Already up to date."));
      await load();
    } catch (error) {
      setMessage(typeof error === "string" ? t(error) : t("The Roblox download failed. Launches still download it on their own when needed."));
    } finally {
      setBusy(false);
    }
  }

  const autoUpdate = s.getBool("General", "AutoDownloadRobloxUpdates");
  let state = t("Checking...");
  if (card?.state === "upToDate") state = t("Up to date");
  else if (card?.state === "updateAvailable") state = t("Update available");
  else if (card?.state === "missing") state = t("Not installed yet. The next launch downloads it.");
  else if (card?.state === "unknown") state = t("Couldn't ask Roblox which build is current.");

  const builds =
    card && (card.installed || card.current)
      ? t("Installed: {{installed}} · Current: {{current}}", {
          installed: card.installed ? shortHash(card.installed) : "-",
          current: card.current ? shortHash(card.current) : "-",
        })
      : null;

  return (
    <>
      <SettingRow
        label={t("Roblox client")}
        description={builds ?? undefined}
        control={
          <div className="flex items-center gap-2">
            <span className="text-[12.5px] font-medium text-[var(--ink)]">{state}</span>
            {(card?.state === "updateAvailable" || card?.state === "missing") && (
              <Button size="sm" onClick={() => void download()} disabled={busy}>
                {t("Download update")}
              </Button>
            )}
          </div>
        }
        below={
          message ? (
            <p role="status" className="text-[12.5px] text-[var(--ink-muted)]">
              {message}
            </p>
          ) : undefined
        }
      />
      {/* Item 17 (dono, 06/12): a chave é a do download em segundo plano
          (cleanup.rs), desligada por padrão. Desligada, o clique em Play
          pergunta antes de atualizar (commands/launch.rs, docs/features/launch.md). */}
      <Toggle
        label="Update Roblox automatically"
        description="Downloads a new Roblox version in the background. Off: MultiAlt asks when you click Play. Your Roblox channel and installer are never touched, and no account is closed."
        checked={autoUpdate}
        onChange={(v) => s.setBool("General", "AutoDownloadRobloxUpdates", v)}
      />
      <Toggle
        label="Ask before updating"
        description="When a new Roblox version is out, clicking Play asks whether to update or open the version you already have."
        checked={s.get("General", "AskRobloxUpdate", "true") !== "false"}
        onChange={(v) => s.setBool("General", "AskRobloxUpdate", v)}
        disabled={autoUpdate}
      />
      {s.getBool("General", "KeepInstalledRobloxBuild") && (
        <SettingRow
          label={t("MultiAlt keeps your installed Roblox version")}
          description={t("You chose not to update and not to be asked again.")}
          control={
            <Button size="sm" onClick={() => s.setBool("General", "KeepInstalledRobloxBuild", false)}>
              {t("Ask again")}
            </Button>
          }
        />
      )}
    </>
  );
}
