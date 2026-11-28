import { useTr } from "../../../i18n/text";
import { useFastFlagAllowlist } from "../../../hooks/useFastFlagAllowlist";
import { FAST_FLAG_INFO, unlistedFastFlags } from "../../../utils/fastFlagPresets";

/**
 * Pedaços do editor de FastFlags em JSON usados em dois lugares: o perfil
 * global (Settings › Optimization, `OptimizationProSections.tsx`) e a exceção
 * de uma conta (`accounts/AccountFastFlagsOverride.tsx`). Os dois são PRO, e
 * este arquivo só é importado por eles — na grátis o Vite o descarta junto.
 */

/**
 * Erro do JSON enquanto se digita. `allowEmpty`: na exceção da conta, vazio é
 * "nada além das globais"; no perfil global, vazio com as FastFlags ligadas é
 * erro (não há o que aplicar).
 */
export function fastFlagsJsonError(
  raw: string,
  enabled: boolean,
  t: (text: string) => string,
  { allowEmpty = false }: { allowEmpty?: boolean } = {}
): string | null {
  if (!enabled) return null;
  const trimmed = raw.trim();
  if (!trimmed) return allowEmpty ? null : t("The allowed FastFlags JSON is turned on but empty");

  try {
    const parsed: unknown = JSON.parse(trimmed);
    const isPlainObject = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
    // Chave fora da lista do Roblox não é erro: o launch a descarta e aplica
    // o resto (aviso em `UnlistedFastFlagsWarning`, abaixo do campo).
    return isPlainObject ? null : t("The allowed FastFlags JSON has to be an object");
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return `${t("The allowed FastFlags JSON is not valid")}: ${detail}`;
  }
}

/** "O Roblox ignora estas": as chaves fora da lista, que o launch deixa de fora. */
export function UnlistedFastFlagsWarning({ json, className }: { json: string; className?: string }) {
  const t = useTr();
  const allowlist = useFastFlagAllowlist();
  const unlisted = unlistedFastFlags(json, allowlist);
  if (unlisted.length === 0) return null;
  return (
    <p className={className ?? "mb-2 text-[12.5px] font-medium text-[var(--status-launching-ink)]"}>
      {t("Roblox ignores these, so they are left out at launch")}: {unlisted.join(", ")}
    </p>
  );
}

/**
 * A lista do Roblox à vista (a lida dele, ver `useFastFlagAllowlist`), com o
 * que cada chave faz no tooltip quando o app conhece a chave.
 */
export function FastFlagAllowlistKeys({ labelClassName }: { labelClassName?: string }) {
  const t = useTr();
  const allowlist = useFastFlagAllowlist();
  return (
    <>
      <div className={labelClassName ?? "text-[12.5px] text-[var(--ink-muted)]"}>
        {t("Keys Roblox still reads (hover for what each does)")}
      </div>
      <div className="set-keys">
        {allowlist.map((key) => (
          <code key={key} title={FAST_FLAG_INFO[key] ? t(FAST_FLAG_INFO[key]) : undefined} className="set-key">
            {key}
          </code>
        ))}
      </div>
    </>
  );
}
