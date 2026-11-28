import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, X } from "lucide-react";
import { useTr } from "../../i18n/text";
import { Button } from "../ui/Button";
import { PageShell } from "./PageShell";
import { ProBadge } from "../../pro/ProBadge";
import { IS_PRO_BUILD } from "../../pro/edition";
import { useShowProTags } from "../../pro/proTags";
import { proFeature, type ProFeatureCode } from "../../pro/catalog";
import { reloadLicenseStatus, useLicenseWatch } from "../../pro/licenseWatch";
import { takePlansFocus, usePlansRequest } from "../../pro/upgradeDialogState";
import { invoke } from "@tauri-apps/api/core";
import { PlansUnlock } from "../../pro/PlansUnlock";
import { DiscordGlyph } from "../layout/NavSidebar";
import {
  PLAN_DISCORD_CALLOUT,
  PLAN_SECTIONS,
  PRO_FEATURE_COUNT,
  planText,
  type PlanCell,
  type PlanRow,
} from "../../pro/planComparison";

/**
 * Página **Plans**: a comparação Free × PRO, no lugar da antiga janela de
 * upgrade (pedido do dono, 14/11/2026: "como o Discord faz com o Nitro"). Todo
 * `openUpgradeDialog(code)` do app traz para cá (App.tsx, `usePlansNavigation`),
 * rola até a linha daquela função e a acende por um instante. O botão
 * flutuante no canto de baixo (`PlansUnlock`) fica sempre à vista e abre a
 * janela de ativar a key, comprar e ver os descontos — ou o estado da licença
 * quando o PRO está ativo.
 *
 * Os dados e os textos da tabela moram em `src/pro/planComparison.ts` (puro, o
 * site usa o mesmo). Nas duas builds: a grátis nunca esconde o que o PRO tem.
 */

/** Quanto tempo a linha da função tentada fica acesa. */
export const PLANS_HIGHLIGHT_MS = 2400;

export function PlansPage({ active, onLeave }: { active: boolean; onLeave: () => void }) {
  if (!active) return null;
  return <PlansPageBody onLeave={onLeave} />;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

function PlansPageBody({ onLeave }: { onLeave: () => void }) {
  const t = useTr();
  const { i18n } = useTranslation();
  const text = (s: string) => planText(s, i18n.language);
  const status = useLicenseWatch();
  const active = status?.state === "active";
  // "Show PRO tags" desligado esconde o selo com a licença ativa: aí o nome vai por extenso.
  const showTags = useShowProTags();
  const badgeHidden = IS_PRO_BUILD && active && !showTags;
  const request = usePlansRequest();
  const [details, setDetails] = useState(false);
  const [highlight, setHighlight] = useState<{ code: ProFeatureCode; seq: number } | null>(null);
  const [origin, setOrigin] = useState<ProFeatureCode | null>(null);
  const [focusKeySeq, setFocusKeySeq] = useState(0);
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>());

  // A página pode abrir antes da checagem do início terminar.
  useEffect(() => {
    void reloadLicenseStatus();
  }, []);

  // Cada pedido (`openUpgradeDialog`) é mostrado uma vez: acender a linha,
  // dizer de qual função veio, ou pôr o cursor no campo da key.
  useEffect(() => {
    const next = takePlansFocus();
    if (!next) return;
    setOrigin(next.feature);
    if (next.feature) setHighlight({ code: next.feature, seq: next.seq });
    if (next.focusKey) setFocusKeySeq(next.seq);
  }, [request?.seq]);

  useEffect(() => {
    if (!highlight) return;
    rowRefs.current.get(highlight.code)?.scrollIntoView?.({
      block: "center",
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
    const id = window.setTimeout(() => setHighlight(null), PLANS_HIGHLIGHT_MS);
    return () => window.clearTimeout(id);
  }, [highlight]);

  const description =
    origin && !active ? (
      <>
        <span data-testid="plans-origin" className="font-semibold text-[var(--ink)]">
          {t("{{feature}} is part of MultiAlt PRO.", { feature: t(proFeature(origin).title) })}
        </span>{" "}
        {t("Compare what Free and PRO include.")}
      </>
    ) : (
      t("Compare what Free and PRO include.")
    );

  function cell(value: PlanCell, plan: "free" | "pro") {
    if (value === true) {
      return (
        <>
          <span className="plans-yes" data-plan={plan}>
            <Check size={14} strokeWidth={2.6} aria-hidden="true" />
          </span>
          <span className="sr-only">{t("Included")}</span>
        </>
      );
    }
    if (value === false) {
      return (
        <>
          <span className="plans-no">
            <X size={15} strokeWidth={2.2} aria-hidden="true" />
          </span>
          <span className="sr-only">{t("Not included")}</span>
        </>
      );
    }
    return (
      <span className="plans-value" data-plan={plan}>
        {text(value.value)}
      </span>
    );
  }

  function row(r: PlanRow) {
    const lit = !!r.code && highlight?.code === r.code;
    return (
      <tr
        key={r.id}
        data-testid={`plans-row-${r.id}`}
        data-highlight={lit ? "true" : undefined}
        className="plans-row"
        ref={(el) => {
          if (!r.code) return;
          if (el) rowRefs.current.set(r.code, el);
          else rowRefs.current.delete(r.code);
        }}
      >
        <th scope="row">
          <span className="plans-feature">
            <span className="plans-feature-name">{text(r.name)}</span>
            <span className="plans-hint" title={text(r.hint)}>
              {text(r.hint)}
            </span>
          </span>
        </th>
        <td>{cell(r.free, "free")}</td>
        <td>{cell(r.pro, "pro")}</td>
      </tr>
    );
  }

  return (
    <PageShell
      title={t("Plans")}
      description={description}
      onLeave={onLeave}
      bodyClassName="flex flex-col"
      actions={
        <Button size="sm" variant="ghost" aria-pressed={details} onClick={() => setDetails((v) => !v)}>
          {details ? t("Hide details") : t("Show details")}
        </Button>
      }
    >
      <div className="relative flex flex-1 min-h-0 flex-col">
      <div data-testid="plans-scroll" className="plans-scroll flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-24">
        <div className="plans-wrap">
          <div aria-hidden="true" data-testid="plans-pro-frame" className="plans-pro-frame" />
          <table data-testid="plans-table" data-details={details ? "true" : "false"} className="plans-table">
            <caption className="sr-only">{t("Free and PRO compared")}</caption>
            <colgroup>
              <col />
              <col className="plans-col-free" />
              <col className="plans-col-pro" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className="plans-head-feature">
                  <span className="sr-only">{t("Feature")}</span>
                </th>
                <th scope="col" className="plans-head" data-testid="plans-head-free">
                  <span className="plans-plan-name">{t("Free")}</span>
                  <div className="plans-plan-sub">
                    {active ? null : <span className="ui-chip plans-chip-current">{t("Current plan")}</span>}
                  </div>
                </th>
                <th scope="col" className="plans-head" data-testid="plans-head-pro">
                  <span className="plans-plan-name">
                    {badgeHidden ? (
                      t("MultiAlt PRO")
                    ) : (
                      <>
                        MultiAlt <ProBadge />
                      </>
                    )}
                  </span>
                  <div className="plans-plan-sub">
                    {active ? (
                      <span data-testid="plans-active-badge" className="ui-chip plans-chip-active">
                        {t("Active")}
                      </span>
                    ) : (
                      t("Weekly or monthly key")
                    )}
                  </div>
                  <div className="plans-plan-sub">
                    {t("Everything in Free, plus {{count}} PRO features", { count: PRO_FEATURE_COUNT })}
                  </div>
                </th>
              </tr>
            </thead>
            {PLAN_SECTIONS.map((section) => (
              <tbody key={section.id} data-testid={`plans-section-${section.id}`}>
                <tr className="plans-section-row">
                  <th scope="rowgroup" colSpan={3}>
                    {text(section.name)}
                  </th>
                </tr>
                {section.rows.map(row)}
              </tbody>
            ))}
          </table>
          {/* O convite do Discord, no fim da tabela (pedido do dono, 14/11/2026). */}
          <div data-testid="plans-discord" className="plans-discord">
            <DiscordGlyph size={16} className="shrink-0 text-[var(--ink-muted)]" />
            <span className="plans-discord-text">{text(PLAN_DISCORD_CALLOUT.message)}</span>
            <Button size="sm" variant="tinted" onClick={() => void invoke("open_discord_invite").catch(() => {})}>
              {text(PLAN_DISCORD_CALLOUT.cta)}
            </Button>
          </div>
        </div>
      </div>
      <PlansUnlock status={status} focusKeySeq={focusKeySeq} />
      </div>
    </PageShell>
  );
}
