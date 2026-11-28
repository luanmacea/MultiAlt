import { useTr } from "../i18n/text";
import { IS_PRO_BUILD } from "./edition";
import type { ProFeatureCode } from "./catalog";
import { useLicenseWatch } from "./licenseWatch";
import { useShowProTags } from "./proTags";

/**
 * Selo "PRO" ao lado do nome de uma função paga. `feature` (opcional) só marca
 * de qual função ele é (`data-pro-feature`), para testes e para quem inspeciona.
 *
 * Settings › App › "Show PRO tags" (`General.ShowProTags`, padrão ligado) esconde
 * o selo, mas só na build PRO com a licença ativa: onde a função está travada
 * (build grátis, key vencida ou ainda desconhecida) o selo explica o bloqueio e
 * aparece sempre. Fica aqui, e não em cada tela, para todas seguirem a opção.
 */
export function ProBadge({ className = "", feature }: { className?: string; feature?: ProFeatureCode }) {
  const t = useTr();
  const showTags = useShowProTags();
  const license = useLicenseWatch();
  const hidden = IS_PRO_BUILD && license?.state === "active" && !showTags;
  if (hidden) return null;
  // Função liberada (build PRO + licença ativa): dourado. Travada: violeta de sempre.
  // `text-amber-400` escurece sozinho no tema claro (index.css), então o texto passa de 4,5:1 nos dois.
  const unlocked = IS_PRO_BUILD && license?.state === "active";
  const tone = unlocked
    ? "text-amber-400 border-amber-400/50 bg-amber-500/10"
    : "text-violet-300 border-violet-400/50 bg-violet-500/10";
  return (
    <span
      data-testid="pro-badge"
      data-pro-feature={feature}
      aria-label={t("PRO feature")}
      className={`inline-flex items-center rounded px-1 py-px text-[11px] font-bold leading-none tracking-wider border ${tone} ${className}`}
    >
      PRO
    </span>
  );
}
