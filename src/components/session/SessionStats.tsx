import { useTr } from "../../i18n/text";

/**
 * Contagens ao vivo no cabeçalho do "In game" (página Session), do jeito que o
 * cabeçalho de grupo da lista de contas as carrega: ponto + número + palavra
 * ("● 3 playing  ● 1 not responding"). Era uma fileira de caixas com número
 * no topo da página — caixa de KPI, que o contrato de direção recusa. Sai dos
 * mesmos dados das linhas do "Em jogo" (o cartão antigo contava "em jogo" pela
 * presença e, com ela desligada, dizia "–" ao lado de "8 rodando"). Zero não
 * aparece; cada contagem é um filtro da lista. A fila tem o próprio número, no
 * cabeçalho do "Joining".
 */

export type SessionFilter = "playing" | "reconnecting" | "notResponding" | "dropped";

export type SessionCounts = Record<SessionFilter, number>;

const STATS: { key: SessionFilter; label: string; color: string }[] = [
  { key: "playing", label: "{{count}} playing", color: "var(--status-ingame-ink)" },
  { key: "reconnecting", label: "{{count}} reconnecting", color: "var(--status-launching-ink)" },
  { key: "notResponding", label: "{{count}} not responding", color: "var(--status-launching-ink)" },
  { key: "dropped", label: "{{count}} dropped", color: "var(--status-invalid-ink)" },
];

export function SessionStats({
  counts,
  filter,
  onFilter,
  total,
}: {
  counts: SessionCounts;
  filter: SessionFilter | null;
  onFilter: (filter: SessionFilter | null) => void;
  /** Clientes no cabeçalho. Quando todos estão jogando, "3 · 3 playing" repetiria o número. */
  total?: number;
}) {
  const t = useTr();
  const redundant = (key: SessionFilter) => key === "playing" && total !== undefined && counts.playing === total;
  const shown = STATS.filter(({ key }) => (counts[key] > 0 && !redundant(key)) || filter === key);
  if (shown.length === 0) return null;
  return (
    <span role="group" aria-label={t("Right now")} data-tour="session-stats" className="sess-live-group">
      {shown.map(({ key, label, color }) => {
        const pressed = filter === key;
        return (
          <button
            key={key}
            type="button"
            aria-pressed={pressed}
            onClick={() => onFilter(pressed ? null : key)}
            title={pressed ? t("Show every account again") : t("Show only these accounts")}
            className="sess-live"
            style={{ ["--live" as never]: color }}
          >
            {t(label, { count: counts[key] })}
          </button>
        );
      })}
    </span>
  );
}
