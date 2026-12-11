import { useEffect, useRef, type ReactNode } from "react";
import { ArrowRight, Info, RotateCw } from "lucide-react";
import { useTr } from "../../i18n/text";
import { CardRail } from "../ui/CardRail";
import { GameCardSkeleton } from "./GameCard";
import { useInView, useOnVisible } from "./useInView";
import type { ChartRow } from "./discoverCharts";

interface DiscoverChartRowProps {
  row: ChartRow;
  /** Os cartões já filtrados (escondidos, gênero) e cortados no teto da fileira. */
  cards: ReactNode[];
  loading: boolean;
  error: string | null;
  /** Chamado uma vez, quando a fileira chega perto da tela. */
  onVisible: () => void;
  onOpen: () => void;
  onRetry: () => void;
}

/**
 * Uma fileira da Charts: título com a seta "→" (abre a grade daquela fileira),
 * o "ⓘ" com a explicação do Roblox no title e os cartões rolando para o lado.
 * Só pede conteúdo e ícones quando aparece; o erro dela fica nela.
 */
export function DiscoverChartRow({
  row,
  cards,
  loading,
  error,
  onVisible,
  onOpen,
  onRetry,
}: DiscoverChartRowProps) {
  const t = useTr();
  const ref = useRef<HTMLDivElement | null>(null);
  const seen = useInView(ref);
  const visibleRef = useRef(onVisible);
  visibleRef.current = onVisible;
  useEffect(() => {
    if (seen) visibleRef.current();
  }, [seen]);

  let body: ReactNode;
  if (error) {
    body = (
      <div className="gl-chart-error" role="alert">
        <span className="min-w-0 truncate" title={error}>
          {t("Could not load this row: {{error}}", { error })}
        </span>
        <button type="button" className="gl-text-btn" onClick={onRetry}>
          <RotateCw size={13} strokeWidth={1.8} aria-hidden="true" />
          {t("Retry")}
        </button>
      </div>
    );
  } else if (cards.length === 0 && (loading || row.needsContent)) {
    body = Array.from({ length: 6 }, (_, i) => <GameCardSkeleton key={i} />);
  } else if (cards.length === 0) {
    body = <p className="gl-empty-text">{t("No game matches")}</p>;
  } else {
    body = cards;
  }

  return (
    <div ref={ref} data-testid={`chart-row-${row.key}`}>
      <CardRail
        testId={`games-row-${row.key}`}
        ariaBusy={loading}
        title={
          <button
            type="button"
            className="gl-chart-title"
            aria-label={t("Open {{name}}", { name: row.title })}
            title={t("Open {{name}}", { name: row.title })}
            onClick={onOpen}
          >
            <span>{row.title}</span>
            <ArrowRight size={14} strokeWidth={2} aria-hidden="true" />
          </button>
        }
        meta={
          row.subtitle || row.info ? (
            <>
              {row.subtitle && (
                <span className="gl-chart-subtitle">{row.subtitle}</span>
              )}
              {row.info && (
                <span
                  className="gl-chart-info"
                  title={row.info}
                  aria-label={row.info}
                  role="img"
                >
                  <Info size={12} strokeWidth={1.8} aria-hidden="true" />
                </span>
              )}
            </>
          ) : undefined
        }
      >
        {body}
      </CardRail>
    </div>
  );
}

/** Marcador do fim da lista: ao aparecer, pede a próxima página de fileiras. */
export function DiscoverChartsMore({
  enabled,
  loading,
  error,
  onVisible,
  onRetry,
}: {
  enabled: boolean;
  loading: boolean;
  error: string | null;
  onVisible: () => void;
  onRetry: () => void;
}) {
  const t = useTr();
  const ref = useRef<HTMLDivElement | null>(null);
  useOnVisible(ref, onVisible, enabled && !loading && !error);
  return (
    <div ref={ref} data-testid="charts-more" className="gl-chart-more">
      {loading && (
        <span className="gl-updating">{t("Loading more categories...")}</span>
      )}
      {error && (
        <div className="gl-chart-error" role="alert">
          <span className="min-w-0 truncate" title={error}>
            {t("Could not load more categories: {{error}}", { error })}
          </span>
          <button type="button" className="gl-text-btn" onClick={onRetry}>
            <RotateCw size={13} strokeWidth={1.8} aria-hidden="true" />
            {t("Retry")}
          </button>
        </div>
      )}
    </div>
  );
}
