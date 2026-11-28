import { useState, useEffect } from "react";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as onTauriEvent } from "@tauri-apps/api/event";
import { Loader2 } from "lucide-react";
import { useTr } from "../../i18n/text";
import { useConfirm } from "../../hooks/usePrompt";
import type { UseSettingsReturn } from "../../hooks/useSettings.ts";
import { useStore } from "../../store";
import {
  APP_EDITIONS,
  editionSwitchKind,
  installedProEdition,
  isFullEdition,
  isProEdition,
  resolveUpdaterFeatureChannel,
  type AppEdition,
  type ProEdition,
  type UpdaterFeatureChannel,
} from "../../updaterChannels";
import { PRO_COMPILED } from "../../pro/compiledEdition";
import { activationErrorText, refreshLicense, type LicenseStatus } from "../../pro/license";
import { currentLicenseStatus, publishLicenseStatus, reloadLicenseStatus, useLicenseWatch } from "../../pro/licenseWatch";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import { SettingRow } from "./settingsLayout";

// Build PRO: a volta para uma edição grátis (`license_downgrade_to_free`). Na
// grátis a constante é `false` em tempo de compilação e o `import()` some do
// bundle (o canário confere).
const loadDowngrade = PRO_COMPILED ? () => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>) : null;

/** Nome de cada edição na tela (texto em inglês = chave do i18n). */
export const EDITION_LABEL: Record<AppEdition, string> = {
  standard: "Free — Standard",
  "nexus-ws": "Free — Full (Nexus + WebServer)",
  "pro-standard": "PRO — Standard",
  pro: "PRO — Full (Nexus + WebServer)",
};

/** A key deste PC deixa instalar o PRO? Passe velho (sem internet) renova antes. */
function licenseAllowsPro(status: LicenseStatus | null): boolean {
  return status?.state === "active" || status?.state === "refresh_needed";
}

type Busy =
  | { kind: "checking" }
  | { kind: "pro"; percent: number | null }
  | { kind: "free" };

/** Mensagem de cada recusa do "Update to PRO" (`license_upgrade_to_pro`). */
function upgradeErrorText(code: string): string {
  switch (code) {
    case "license_required":
      return "Activate your PRO key on this PC first.";
    case "no_pro_build":
      return "MultiAlt PRO isn't available to download right now. Try again later.";
    case "network":
      return activationErrorText("network");
    default:
      return "Couldn't download MultiAlt PRO. Try again.";
  }
}

/**
 * Settings › Updates › Edition (pedido do dono, 14/11/2026; quatro edições
 * desde 15/11/2026): a edição deste PC — grátis padrão, grátis completa, PRO
 * padrão ou PRO completa — e o "Change now", que roda o caminho que já existe
 * para cada troca:
 *
 * - entre as grátis: a troca de edição do updater (`switchEdition`; o diálogo
 *   de atualização baixa e instala sozinho, com a assinatura conferida);
 * - grátis → PRO e entre as duas PRO: o "Update to PRO"
 *   (`license_upgrade_to_pro` com a edição escolhida), só com uma key ativada
 *   neste PC. Sem key, as PRO aparecem travadas e levam à janela de ativar;
 * - PRO → grátis: a volta ao grátis (`license_downgrade_to_free`), depois de
 *   confirmar. A key fica ativada aqui e nada do PRO é apagado.
 *
 * A pessoa nunca vê link de download: progresso e erros ficam na linha.
 */
export function EditionRow({ s }: { s: UseSettingsReturn }) {
  const store = useStore();
  const t = useTr();
  const confirm = useConfirm();
  const license = useLicenseWatch();
  const installed: AppEdition = PRO_COMPILED ? installedProEdition(store.runningEdition) : store.runningFeatureChannel;
  const [picked, setPicked] = useState<AppEdition | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState(null as string | null);
  const target = picked ?? installed;
  const kind = editionSwitchKind(installed, target);

  useEffect(() => {
    // A tela pode abrir antes da checagem da licença do início terminar.
    if (!currentLicenseStatus()) void reloadLicenseStatus();
  }, []);

  // Download do PRO: o backend avisa o progresso como em qualquer atualização.
  useEffect(() => {
    if (busy?.kind !== "pro") return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void onTauriEvent<{ downloaded: number; total: number | null }>("update-download-progress", (event) => {
      const { downloaded, total } = event.payload;
      const percent = total ? Math.min(100, Math.round((downloaded / total) * 100)) : null;
      setBusy((prev) => (prev?.kind === "pro" ? { kind: "pro", percent } : prev));
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [busy?.kind]);

  const proAvailable = isProEdition(installed) || licenseAllowsPro(license);
  // A escolha guardada que o updater segue, quando difere da instalada (uma
  // troca começada e não terminada, por exemplo): a próxima atualização a instala.
  // Lida do store, que é de onde a checagem de atualização lê.
  const updaterEdition: UpdaterFeatureChannel = resolveUpdaterFeatureChannel(
    store.settings?.General?.UpdaterFeatureChannel,
    store.settings?.General?.UpdaterFeatureChannelChosen,
    store.runningFeatureChannel
  );
  const pendingChoice = !PRO_COMPILED && updaterEdition !== installed ? updaterEdition : null;

  async function switchFree(next: UpdaterFeatureChannel) {
    setBusy({ kind: "checking" });
    const outcome = await store.switchEdition(next);
    setBusy(null);
    if (outcome === "unavailable") {
      setError(t("{{edition}} isn't available to download right now. Try again later.", { edition: t(EDITION_LABEL[next]) }));
    } else if (outcome === "failed") {
      setError(t("Couldn't check for the {{edition}} build. Check your internet connection and try again.", { edition: t(EDITION_LABEL[next]) }));
    } else {
      // O diálogo de atualização assumiu (baixa, instala e reabre o app).
      setPicked(null);
    }
  }

  async function upgradeToPro(edition: ProEdition) {
    setBusy({ kind: "checking" });
    try {
      if (license?.state === "refresh_needed") {
        // Passe velho: o servidor confirma a key antes de servir o PRO.
        publishLicenseStatus(await refreshLicense().catch(() => currentLicenseStatus()));
      }
      setBusy({ kind: "pro", percent: null });
      // Dando certo, o instalador fecha o app e o abre de novo já no PRO.
      await tauriInvoke("license_upgrade_to_pro", { edition });
    } catch (e) {
      setError(t(upgradeErrorText(String(e))));
      setBusy(null);
    }
  }

  async function downgradeToFree(next: UpdaterFeatureChannel) {
    if (!loadDowngrade) return;
    const keyStillValid =
      license?.state !== "expired" && license?.state !== "none" && license?.state !== "invalid" && license?.state !== "blocked";
    const ok = await confirm(
      keyStillValid
        ? t(
            "Switch to {{edition}}? PRO features stop on this PC. Your key stays activated here, so you can come back to PRO from this screen anytime. Your accounts and settings are kept.",
            { edition: t(EDITION_LABEL[next]) }
          )
        : t("Switch to {{edition}}? Your accounts and settings are kept.", { edition: t(EDITION_LABEL[next]) }),
      false,
      { confirmLabel: t("Switch to free") }
    );
    if (!ok) return;
    setBusy({ kind: "free" });
    let mod: Awaited<ReturnType<NonNullable<typeof loadDowngrade>>> | null = null;
    try {
      mod = await loadDowngrade();
      // A grátis instalada segue nesta edição nas próximas atualizações.
      void s.set("General", "UpdaterFeatureChannel", next);
      void s.set("General", "UpdaterFeatureChannelChosen", "true");
      await s.flush();
      await mod.downgradeToFree(next);
    } catch (e) {
      setError(
        t(mod ? mod.downgradeErrorText(String(e)) : "Couldn't download the free version. Check your internet connection and try again.")
      );
      setBusy(null);
    }
  }

  async function changeNow() {
    if (busy || kind === "none") return;
    setError(null);
    if (kind === "free-switch") await switchFree(target as UpdaterFeatureChannel);
    else if (kind === "upgrade-pro" || kind === "pro-switch") await upgradeToPro(target as ProEdition);
    else await downgradeToFree(target as UpdaterFeatureChannel);
  }

  const options = APP_EDITIONS.map((edition) => ({
    value: edition,
    label: EDITION_LABEL[edition],
    disabled: isProEdition(edition) && !proAvailable,
  }));

  const progress =
    busy?.kind === "checking"
      ? t("Looking for {{edition}}...", { edition: t(EDITION_LABEL[target]) })
      : busy?.kind === "pro"
        ? busy.percent != null
          ? t("Downloading MultiAlt PRO... {{percent}}%", { percent: busy.percent })
          : t("Downloading MultiAlt PRO...")
        : busy?.kind === "free"
          ? t("Switching to the free version...")
          : null;

  const notes: string[] = [];
  if (!busy && kind !== "none" && isFullEdition(installed) && !isFullEdition(target)) {
    notes.push(t("{{edition}} doesn't include Nexus or the Web Server.", { edition: t(EDITION_LABEL[target]) }));
  }
  if (!busy && kind === "none" && pendingChoice) {
    notes.push(t("The next update installs {{edition}}.", { edition: t(EDITION_LABEL[pendingChoice]) }));
  }

  return (
    <SettingRow
      testId="edition-row"
      label={t("Edition")}
      description={
        <>
          <span data-testid="edition-installed">
            {t("Installed: {{edition}}.", { edition: t(EDITION_LABEL[installed]) })}
          </span>{" "}
          {t("Your accounts and settings stay when you switch.")}
          {!proAvailable ? (
            <span className="block">
              {t("PRO needs a key activated on this PC.")}{" "}
              <button
                type="button"
                onClick={() => openUpgradeDialog()}
                className="font-semibold text-[var(--ink)] underline-offset-2 hover:underline focus-visible:underline outline-none"
              >
                {t("Activate a key")}
              </button>
            </span>
          ) : null}
        </>
      }
      control={
        // Lista em cima e o botão embaixo: lado a lado, a coluna do texto
        // ficava com ~250 px numa janela de 1100 px. A lista é mais larga que
        // o `set-select` para "Free — Full (Nexus + WebServer)" caber inteiro.
        <div className="flex flex-col items-end gap-2">
          <Select
            ariaLabel="Edition"
            value={target}
            options={options}
            onChange={(value) => {
              setError(null);
              setPicked(value as AppEdition);
            }}
            disabled={busy !== null}
            className="w-[244px] max-w-full"
          />
          <Button
            size="sm"
            variant="tinted"
            onClick={() => void changeNow()}
            disabled={busy !== null || kind === "none"}
          >
            {t("Change now")}
          </Button>
        </div>
      }
      below={
        progress || error || notes.length > 0 ? (
          <div className="space-y-1">
            {progress ? (
              <p role="status" data-testid="edition-progress" className="set-row-hint flex items-center gap-2">
                <Loader2 size={13} strokeWidth={2.2} aria-hidden="true" className="animate-spin shrink-0" />
                {progress}
              </p>
            ) : null}
            {notes.map((note) => (
              <p key={note} className="set-row-hint">
                {note}
              </p>
            ))}
            {error ? (
              <p role="alert" data-testid="edition-error" className="set-row-hint text-[var(--status-invalid-ink)]">
                {error}
              </p>
            ) : null}
          </div>
        ) : null
      }
    />
  );
}
