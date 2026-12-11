import { useTr } from "../../../i18n/text";
import { NumberField } from "../../ui/NumberField";

/**
 * Intervalo do corte de memória agendado (lote de referência, item 11;
 * backend em commands/memory_ceiling.rs, `parse_trim_every`). É só um valor
 * (`Optimization.MemoryTrimEveryMinutes`): quem liga o corte é o teto de memória,
 * que já é opt-in — com o teto em 0 o campo fica desligado. Vazio = 30 min,
 * `0` = só o agendado desligado, mínimo 1 min, máximo 1440.
 *
 * Componente pronto para montar onde o teto aparece: Settings › Optimization
 * (MemoryLimitSettings.tsx) e a aba de configurações da Sessão (frente A).
 */
export const MEMORY_TRIM_EVERY_DEFAULT_MIN = 30;
const MIN = 1;
const MAX = 1440;

/** O valor gravado em minutos, com as mesmas regras do backend. */
export function trimEveryFromRaw(raw: string): number {
  const value = Number.parseFloat(raw.trim().replace(",", "."));
  if (!Number.isFinite(value) || value < 0) return MEMORY_TRIM_EVERY_DEFAULT_MIN;
  if (value === 0) return 0;
  return Math.min(MAX, Math.max(MIN, Math.round(value)));
}

export function MemoryTrimIntervalField({
  raw,
  onChange,
  disabled,
}: {
  /** O texto gravado no INI (`Optimization.MemoryTrimEveryMinutes`). */
  raw: string;
  onChange: (minutes: string) => void;
  /** O teto de memória está em 0 (desligado). */
  disabled: boolean;
}) {
  const t = useTr();
  const minutes = trimEveryFromRaw(raw);
  const description = disabled
    ? t("Turn on the memory limit to trim on a schedule.")
    : t(
        "Also frees each client's memory on a fixed schedule, so it does not slowly climb back. Never closes a client. 0 = only when over the limit."
      );
  return (
    <NumberField
      value={minutes}
      onChange={(v) => {
        // 0 desliga; qualquer coisa acima de 0 vale pelo menos 1 min (0.5 vira 1).
        const next = v <= 0 ? 0 : Math.min(MAX, Math.max(MIN, Math.round(v)));
        onChange(String(next));
      }}
      label="Trim memory every"
      description={description}
      min={0}
      max={MAX}
      suffix={minutes === 0 ? "Off" : "min"}
      disabled={disabled}
    />
  );
}
