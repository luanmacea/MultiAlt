import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTr } from "../../../i18n/text";
import { useFastFlagAllowlist } from "../../../hooks/useFastFlagAllowlist";
import { FAST_FLAG_INFO, unlistedFastFlags } from "../../../utils/fastFlagPresets";

/**
 * Pedaços do editor de FastFlags em JSON usados em dois lugares: o perfil
 * global (Settings › Optimization, `OptimizationProfiles.tsx`) e a exceção
 * de uma conta (`accounts/AccountFastFlagsOverride.tsx`). Os dois são grátis,
 * nas duas edições (dono, 14/11 e 05/12/2026): sem trava e sem selo PRO.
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

interface FastFlagsPreview {
  accepted: string[];
  dropped: { name: string; reason: "notAllowlisted" | "invalidValue" | "unreadable" }[];
  duplicates: string[];
  fatal: string | null;
}

/**
 * O que o launch vai fazer com o texto, entrada por entrada (a leitura
 * tolerante do backend, `preview_fast_flags`: a mesma do launch, nunca uma
 * cópia aqui). JSON quebrado só perde a entrada quebrada; este aviso diz quais
 * entradas ficam e quais caem. As fora da lista do Roblox já têm o aviso
 * `UnlistedFastFlagsWarning`, então só entram aqui as outras.
 */
export function FastFlagsReadPreview({ json, className }: { json: string; className?: string }) {
  const t = useTr();
  const [preview, setPreview] = useState<FastFlagsPreview | null>(null);
  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => {
      invoke<FastFlagsPreview>("preview_fast_flags", { raw: json })
        .then((next) => alive && setPreview(next))
        .catch(() => alive && setPreview(null));
    }, 200);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [json]);

  if (!preview || preview.fatal) return null;
  const reasonText = (reason: FastFlagsPreview["dropped"][number]["reason"]) =>
    reason === "invalidValue"
      ? t("its value is not a string, number or true/false")
      : t("unreadable piece");
  const broken = preview.dropped.filter((d) => d.reason !== "notAllowlisted");
  if (broken.length === 0 && preview.duplicates.length === 0) return null;
  const tone = className ?? "text-[12px] font-medium text-[var(--status-launching-ink)]";
  return (
    <div className="flex flex-col gap-0.5">
      {preview.accepted.length > 0 && (
        <p className={tone}>{t("These entries will be kept: {{names}}", { names: preview.accepted.join(", ") })}</p>
      )}
      {broken.length > 0 && (
        <p className={tone}>
          {t("These entries will be dropped: {{names}}", {
            names: broken.map((d) => `${d.name} (${reasonText(d.reason)})`).join(", "),
          })}
        </p>
      )}
      {preview.duplicates.length > 0 && (
        <p className={tone}>
          {t("Repeated keys (the last value is used): {{names}}", { names: preview.duplicates.join(", ") })}
        </p>
      )}
    </div>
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
