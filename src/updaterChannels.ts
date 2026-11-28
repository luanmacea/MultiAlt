/** Release channel of a manifest: the app always reads `beta`, which also looks at `stable`. */
export type UpdaterReleaseChannel = "stable" | "beta";
/** The two free editions, as the update manifests name them. */
export type UpdaterFeatureChannel = "nexus-ws" | "standard";
/**
 * O canal de release que o app usa. Settings › Updates não oferece mais Beta ×
 * Stable (pedido do dono, 14/11/2026): quem tinha escolhido `stable` ficaria
 * preso nele, sem saída, e o release sai no `beta` por padrão. O `beta` olha
 * também o `stable` e fica com a mais nova (`select_preferred_update` no
 * updater.rs), então ninguém perde versão. O `UpdaterReleaseChannel` do INI
 * fica onde está, ignorado.
 */
export const UPDATER_RELEASE_CHANNEL: UpdaterReleaseChannel = "beta";

/**
 * As quatro edições que este PC pode instalar (15/11/2026): as duas grátis e
 * as duas PRO, cada par com a padrão e a completa (Nexus + Web Server).
 *
 * `pro` é a PRO **completa** (`full,pro`) e `pro-standard` a PRO padrão
 * (`standard,pro`). O nome não espelha o das grátis (`<canal>-nexus-ws` para a
 * completa) de propósito: toda build PRO instalada até aqui é a completa e
 * consulta o canal `pro` (`/v1/update/pro/` no servidor de licenças). Se `pro`
 * passasse a ser a padrão, quem tem a completa atualizaria para a padrão sem
 * pedir e perderia Nexus e Web Server (o mesmo erro do relato de 28/10/2026).
 */
export type ProEdition = "pro-standard" | "pro";
export type AppEdition = UpdaterFeatureChannel | ProEdition;

/** Na ordem da lista em Settings › Updates › Edition. */
export const APP_EDITIONS: readonly AppEdition[] = ["standard", "nexus-ws", "pro-standard", "pro"];

export function isProEdition(edition: AppEdition): edition is ProEdition {
  return edition === "pro" || edition === "pro-standard";
}

/** A edição leva Nexus e o Web Server (é uma das completas)? */
export function isFullEdition(edition: AppEdition): boolean {
  return edition === "nexus-ws" || edition === "pro";
}

/** A edição que o backend diz estar rodando (`get_running_feature_channel`), sem perder as PRO. */
export function normalizeAppEdition(value: string | null | undefined): AppEdition {
  const normalized = (value ?? "").toLowerCase();
  // Mesmos apelidos do backend (`normalize_updater_feature_channel`): `pro-full`
  // e `pro-nexus-ws` são a PRO completa (decisão do dono, D6 da spec B12).
  if (normalized === "pro" || normalized === "pro-full" || normalized === "pro-nexus-ws") return "pro";
  if (normalized === "pro-standard") return "pro-standard";
  return normalizeUpdaterFeatureChannel(normalized);
}

/**
 * Na build PRO, a edição instalada é sempre uma PRO. Antes de o backend
 * responder o store está numa grátis: vale a PRO completa, a única que existia
 * até 15/11/2026.
 */
export function installedProEdition(running: AppEdition): ProEdition {
  return running === "pro-standard" ? "pro-standard" : "pro";
}

/**
 * O caminho de cada troca em Settings › Updates › Edition. Cada um reusa o que
 * já existe: a troca de edição do updater entre as grátis, o "Update to PRO"
 * (`license_upgrade_to_pro`, que também troca entre as duas PRO) e a volta ao
 * grátis (`license_downgrade_to_free`).
 */
export type EditionSwitchKind = "none" | "free-switch" | "upgrade-pro" | "pro-switch" | "downgrade-free";

export function editionSwitchKind(installed: AppEdition, target: AppEdition): EditionSwitchKind {
  if (installed === target) return "none";
  if (isProEdition(installed) && isProEdition(target)) return "pro-switch";
  if (isProEdition(target)) return "upgrade-pro";
  if (isProEdition(installed)) return "downgrade-free";
  return "free-switch";
}

/** Lower case, no trim: only the exact word `stable` picks the stable channel. */
export function normalizeUpdaterReleaseChannel(raw: string | null | undefined): UpdaterReleaseChannel {
  return (raw ?? "").toLowerCase() === "stable" ? "stable" : "beta";
}

/** Words that name the complete free edition (Nexus + Web Server). */
const COMPLETE_FREE_ALIASES = new Set(["nexus-ws", "nexus", "full"]);

/** The free vocabulary only: anything else, PRO editions included, is the standard edition. */
export function normalizeUpdaterFeatureChannel(raw: string | null | undefined): UpdaterFeatureChannel {
  return COMPLETE_FREE_ALIASES.has((raw ?? "").toLowerCase()) ? "nexus-ws" : "standard";
}
/**
 * A edição para a qual o app atualiza: a que a pessoa **escolheu** (Settings ›
 * Updates ou o botão da edição completa: `UpdaterFeatureChannelChosen = true`),
 * ou, sem escolha, **a que está instalada** (`running`, do backend).
 *
 * Relato do dono (28/10/2026): instalou a completa e o app atualizou para a
 * padrão. O `UpdaterFeatureChannel` do INI vinha de uma instalação anterior da
 * padrão (a versão nova nunca reescreve chave que existe), e era seguido mesmo
 * sem ninguém ter escolhido.
 */
export function resolveUpdaterFeatureChannel(
  stored: string | null | undefined,
  chosen: string | null | undefined,
  running: UpdaterFeatureChannel
): UpdaterFeatureChannel {
  return chosen === "true" && String(stored ?? "").trim() ? normalizeUpdaterFeatureChannel(stored) : running;
}

/** localStorage key holding the version the person chose to skip on this pair of channels. */
export function getUpdaterSkipVersionKey(release: UpdaterReleaseChannel, feature: UpdaterFeatureChannel): string {
  return ["skipped-update-version", release, feature].join(":");
}
