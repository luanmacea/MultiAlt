import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTr } from "../../i18n/text";
import { DialogSection } from "../ui/Dialog";

/**
 * Faixa etária, chat de voz e idade verificada da conta (ideia 47), na aba
 * Profile do Account Utilities. Vem de `get_account_age_voice`: leitura com o
 * cookie e **sem refresh** (nunca desloga a conta). O backend devolve só a
 * faixa, nunca a data de nascimento.
 */

export type AgeGroup = "under9" | "from9To12" | "from13To15" | "from16To17" | "from18To20" | "over21";

interface Check<T> {
  value: T | null;
  error: string | null;
}

export interface AccountAgeVoice {
  ageGroup: Check<AgeGroup>;
  voice: Check<{ enabled: boolean; banned: boolean }>;
  ageVerified: Check<boolean>;
}

const AGE_GROUP_LABEL: Record<AgeGroup, string> = {
  under9: "Under 9",
  from9To12: "9–12",
  from13To15: "13–15",
  from16To17: "16–17",
  from18To20: "18–20",
  over21: "21+",
};

type Translate = ReturnType<typeof useTr>;
type Tone = "ok" | "warn" | "bad" | "plain";

/** O que cada linha mostra: texto e tom do selo, ou `null` enquanto carrega. */
export function ageVoiceRows(
  data: AccountAgeVoice | null | undefined,
  t: Translate
): { key: string; label: string; hint: string; value: string | null; tone: Tone; error: string | null }[] {
  const failed = data === null;
  const pick = <T,>(check: Check<T> | undefined): { value: T | null; error: string | null; loading: boolean } => {
    if (failed) return { value: null, error: t("Could not check right now."), loading: false };
    if (!check) return { value: null, error: null, loading: true };
    return { value: check.value, error: check.value === null ? check.error || t("Could not check right now.") : null, loading: false };
  };

  const age = pick(data?.ageGroup);
  const voice = pick(data?.voice);
  const verified = pick(data?.ageVerified);
  const dash = (loading: boolean) => (loading ? null : "—");

  return [
    {
      key: "age",
      label: t("Age group"),
      hint: t("From the birthday saved on the Roblox account. The date itself is never shown."),
      value: age.value ? (age.value === "under9" ? t("Under 9") : AGE_GROUP_LABEL[age.value]) : dash(age.loading),
      tone: "plain",
      error: age.error,
    },
    {
      key: "voice",
      label: t("Voice chat"),
      hint: t("Whether voice chat is turned on for this account."),
      value: voice.value ? (voice.value.banned ? t("Suspended") : voice.value.enabled ? t("On") : t("Off")) : dash(voice.loading),
      tone: voice.value ? (voice.value.banned ? "bad" : voice.value.enabled ? "ok" : "plain") : "plain",
      error: voice.error,
    },
    {
      key: "verified",
      label: t("Age verified"),
      hint: t("Whether the account confirmed its age with Roblox (ID or face check)."),
      value: verified.value === null ? dash(verified.loading) : verified.value ? t("Verified") : t("Not verified"),
      tone: verified.value === null ? "plain" : verified.value ? "ok" : "warn",
      error: verified.error,
    },
  ];
}

const TONE_CLASS: Record<Tone, string> = {
  ok: "acct-chip-ok",
  warn: "ui-chip-warn",
  bad: "acct-chip-bad",
  plain: "",
};

export function AccountAgeVoiceSection({ userId }: { userId: number }) {
  const t = useTr();
  // `undefined` = carregando; `null` = o comando falhou inteiro.
  const [data, setData] = useState<AccountAgeVoice | null | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    setData(undefined);
    invoke<AccountAgeVoice>("get_account_age_voice", { userId }).then(
      (result) => {
        if (alive) setData(result && typeof result === "object" ? result : null);
      },
      () => {
        if (alive) setData(null);
      }
    );
    return () => {
      alive = false;
    };
  }, [userId]);

  const rows = ageVoiceRows(data, t);

  return (
    <DialogSection title="Age and voice">
      <div className="au-rows" aria-busy={data === undefined || undefined}>
        {rows.map((row) => (
          <div key={row.key} className="au-row">
            <div className="au-row-text">
              <span className="au-row-label">{row.label}</span>
              <span className="au-row-hint">{row.error ?? row.hint}</span>
            </div>
            {row.value === null ? (
              <span className="au-shimmer gl-shimmer" aria-hidden="true" />
            ) : (
              <span className={`ui-chip ${TONE_CLASS[row.tone]}`} title={row.error ?? undefined}>
                {row.value}
              </span>
            )}
          </div>
        ))}
      </div>
    </DialogSection>
  );
}
