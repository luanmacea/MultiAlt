import { useTr } from "../../i18n/text";
import { useEffect, useState } from "react";
import { Select } from "../ui/Select";
import { ChevronRight } from "lucide-react";
import type { AccountLaunchOverrides } from "../../types";
import {
  FastFlagAllowlistKeys,
  FastFlagsReadPreview,
  UnlistedFastFlagsWarning,
  fastFlagsJsonError,
} from "../settings/optimization/FastFlagsJsonHints";

/**
 * A linha "FastFlags" das exceções de launch de uma conta (pedido do dono,
 * 13/11/2026): Global (segue o perfil), Off (abre sem nenhuma FastFlag do app)
 * ou Custom (as desta conta por cima das globais). O backend lê os campos em
 * `account_fast_flags` (`commands/launch_shared.rs`); a regra inteira, com o
 * ClientAppSettings próprio do perfil, está em docs/features/performance.md.
 *
 * Grátis nas duas edições (dono, 05/12/2026): sem trava e sem selo PRO.
 */
export function AccountFastFlagsOverride({
  draft,
  save,
}: {
  draft: AccountLaunchOverrides;
  save: (next: AccountLaunchOverrides) => void;
}) {
  const t = useTr();
  // O texto enquanto se digita; grava ao sair do campo, como os outros.
  const [json, setJson] = useState(draft.fastFlags);
  useEffect(() => setJson(draft.fastFlags), [draft.fastFlags]);

  const error = draft.fastFlagsMode === "custom" ? fastFlagsJsonError(json, true, t, { allowEmpty: true }) : null;

  return (
    <>
      <div className="flex items-center gap-1.5">
        <span className="theme-muted text-[11px] w-16 shrink-0">{t("FastFlags")}</span>
        <Select
          value={draft.fastFlagsMode}
          ariaLabel={t("FastFlags")}
          options={[
            { value: "", label: t("Global") },
            { value: "off", label: t("Off") },
            { value: "custom", label: t("Custom") },
          ]}
          onChange={(mode) =>
            save({ ...draft, fastFlags: json, fastFlagsMode: mode as AccountLaunchOverrides["fastFlagsMode"] })
          }
          className="flex-1 min-w-0"
        />
      </div>

      {draft.fastFlagsMode === "off" && (
        <p className="text-[11px] theme-muted">
          {t("This account opens without the FastFlags MultiAlt writes. Keys you added to the file yourself stay.")}
        </p>
      )}

      {draft.fastFlagsMode === "custom" && (
        <div className="flex flex-col gap-1">
          <textarea
            value={json}
            rows={4}
            spellCheck={false}
            aria-label={t("This account's fast flags JSON")}
            aria-invalid={error ? true : undefined}
            placeholder={'{\n  "FIntDebugForceMSAASamples": "0"\n}'}
            onChange={(e) => setJson(e.target.value)}
            onBlur={() => {
              if (json !== draft.fastFlags) save({ ...draft, fastFlags: json });
            }}
            className="sidebar-input font-mono text-[11px] leading-snug resize-y"
          />
          {error ? (
            <p className="text-[11px] text-[var(--status-invalid-ink)]">{error}</p>
          ) : (
            <UnlistedFastFlagsWarning
              json={json}
              className="text-[11px] font-medium text-[var(--status-launching-ink)]"
            />
          )}
          <FastFlagsReadPreview json={json} className="text-[11px] font-medium text-[var(--status-launching-ink)]" />
          <p className="text-[11px] theme-muted">
            {t("Added on top of the global FastFlags; for the same key this account wins. A profile with its own ClientAppSettings file ignores them.")}
          </p>
          <details className="text-[11px]">
            <summary className="flex items-center gap-1 cursor-pointer theme-muted select-none">
              <ChevronRight size={12} strokeWidth={2} aria-hidden="true" />
              {t("Keys Roblox reads")}
            </summary>
            <FastFlagAllowlistKeys labelClassName="text-[11px] theme-muted mt-1" />
          </details>
        </div>
      )}
    </>
  );
}
