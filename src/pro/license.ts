import { invoke } from "@tauri-apps/api/core";

/** Espelho de `LicenseStatus` (src-tauri/src/license/mod.rs). */
export interface LicenseStatus {
  proBuild: boolean;
  /** `blocked`: o servidor bloqueou a key (o passe saiu deste PC). */
  state: "none" | "active" | "refresh_needed" | "expired" | "update_needed" | "invalid" | "blocked";
  reason: string | null;
  plan: "week" | "month" | "lifetime" | null;
  /** Fim da licença (segundos Unix); `null` na vitalícia. */
  licenseExpiresAt: number | null;
  passExpiresAt: number | null;
  /** Quando o servidor confirmou a key pela última vez (segundos Unix). */
  checkedAt: number | null;
  refreshDue: boolean;
  /**
   * O app está aberto? Na build PRO, só com a key valendo neste PC (o portão
   * de src-tauri/src/license/gate.rs); sem isto a tela mostra a tela da key.
   * Todo estado que vem do backend traz o campo; ausente = "não sei".
   */
  appUnlocked?: boolean;
  /** A key é beta tester (versões de teste da PRO, docs/pro/beta-testers.md). Ausente = não. */
  betaTester?: boolean;
  /**
   * Build PRO aberta no modo grátis: não há passe valendo neste PC (sem key,
   * acabada, bloqueada, recusada, sem servidor...), então as funções PRO ficam
   * travadas como na grátis. Ausente = não.
   */
  freeMode?: boolean;
  /** Este PC já teve key (falso = nunca teve: nada sobre key na tela). Ausente = não sei. */
  hadKey?: boolean;
  /**
   * A build está se preparando na abertura (troca de edição sozinha): a tela
   * segura o carregamento com uma frase neutra. Ausente = não.
   */
  preparing?: boolean;
}

export const getLicenseStatus = () => invoke<LicenseStatus>("license_status");
export const activateLicense = (key: string) => invoke<LicenseStatus>("license_activate", { key });
export const refreshLicense = () => invoke<LicenseStatus>("license_refresh");

/**
 * Mensagem para cada código de erro da ativação (texto em inglês = chave do i18n).
 *
 * A key é presa a um PC e não há "desativar neste PC" (14/11/2026): quem
 * trocou de PC fala com o suporte, que libera uma troca. O servidor responde
 * igual para key que não existe, encerrada, vencida ou presa a outro PC
 * (`key_refused`), para quem chuta não saber se acertou — os códigos antigos
 * continuam mapeados para servidores de antes.
 */
export function activationErrorText(code: string): string {
  switch (code) {
    case "invalid_key_format":
      return "That doesn't look like a MultiAlt key. It looks like MA-XXXX-XXXX-XXXX-XXXX.";
    case "key_refused":
    case "invalid_key":
    case "key_blocked":
    case "machine_limit":
    case "license_expired":
      return "This key can't be activated on this PC. Check it for typos. If you bought it or changed PCs, contact support on Discord.";
    // Recusas de 25/11/2026: o servidor diz o motivo, e a frase é calma (a
    // key não está perdida). Versões antigas do app caem no `default`.
    case "refund_requested":
      return "This key is on hold because a refund was requested. If you withdraw the request, it works again.";
    case "key_unused_expired":
      return "This key expired without being used: it had to be activated within 14 days of the purchase.";
    case "update_required":
    case "version_too_old":
      return "Update required: this version of MultiAlt is too old. Update MultiAlt first.";
    case "rate_limited":
      return "Too many attempts. Wait a few minutes and try again.";
    case "network":
      return "Couldn't reach the license server. Check your internet connection.";
    default:
      return "Couldn't activate the key. Try again in a moment.";
  }
}

/** Data da licença no idioma da pessoa ("14 Nov 2026", "14 de nov. de 2026"). */
export function formatLicenseDate(secs: number, language: string): string {
  const date = new Date(secs * 1000);
  try {
    return new Intl.DateTimeFormat(language || undefined, { dateStyle: "medium" }).format(date);
  } catch {
    return date.toLocaleDateString();
  }
}

/** "2026-11-13" no fuso do PC: a virada do dia é a da pessoa, não a do UTC. */
export function localDayKey(nowMs: number): string {
  const d = new Date(nowMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
