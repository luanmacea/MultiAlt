import { useEffect, useState, type ReactNode } from "react";
import { Crown, Github, Sparkles } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../store";
import { useTr } from "../../../i18n/text";
import { IS_PRO_BUILD } from "../../../pro/edition";
import { useLicenseWatch } from "../../../pro/licenseWatch";
import { REPO_URL } from "../../../repo";
import { Tooltip } from "../../ui/Tooltip";
import { DiscordGlyph } from "../NavSidebar";
import { hasUnreadWhatsNew, readWhatsNewSeen, writeWhatsNewSeen } from "../../../utils/whatsNewSeen";

/**
 * Os atalhos do app na barra de título (dono, 07/12/2026): o rodapé da barra
 * lateral estava cheio, e "Star on GitHub", "Discord", "Help", "Upgrade to PRO"
 * e "What's new" viraram ícones aqui (o Help depois voltou), ao lado do GitHub (que já existia e
 * absorveu a estrela: um ícone só). Cada um abre o mesmo destino de antes.
 *
 * - A coroa aparece nas duas edições (o grátis mostra o PRO, nunca esconde):
 *   sem o PRO ativo é o convite, com o destaque da marca; com o PRO ativo fica
 *   discreta e diz o estado ("PRO active"), levando à mesma página Plans.
 * - What's new ganha um ponto quando a versão atual ainda não foi vista lá.
 * - O botão de recolher continua na barra lateral, e o Help voltou para lá
 *   (dono, 07/12/2026: o rodapé tinha ficado vazio, só com o recolher).
 */
export function AppLinks({ version, unreachable = false }: { version: string | null; unreachable?: boolean }) {
  const t = useTr();
  const store = useStore();
  const license = useLicenseWatch();
  const proActive = license?.state === "active";
  const [seen, setSeen] = useState(readWhatsNewSeen);

  const onWhatsNew = store.activePage === "changelog";
  // Abrir a página marca a versão atual como vista (e apaga o ponto na hora).
  useEffect(() => {
    if (!onWhatsNew || !version) return;
    writeWhatsNewSeen(version);
    setSeen(version);
  }, [onWhatsNew, version]);
  const unread = !onWhatsNew && hasUnreadWhatsNew(version, seen);

  const openRepository = () => {
    invoke("open_repo_url").catch(() => {
      window.open(REPO_URL, "_blank");
    });
  };

  // Na grátis o GitHub pede a estrela (como o botão antigo da barra lateral); na PRO só abre o repositório.
  const repoLabel = IS_PRO_BUILD ? t("Open the GitHub repository (docs included)") : t("Star on GitHub");
  const plansLabel = proActive ? t("PRO active · Plans") : t("Upgrade to PRO");
  const whatsNewLabel = unread ? t("What's new · new version notes") : t("What's new");

  return (
    <div data-testid="titlebar-app-links" className="flex items-stretch">
      <LinkButton
        label={plansLabel}
        testId={proActive ? "titlebar-plans" : "titlebar-upgrade-pro"}
        current={store.activePage === "plans"}
        onClick={() => store.setActivePage("plans")}
        unreachable={unreachable}
        tone={proActive ? "plain" : "brand"}
      >
        <Crown size={15} strokeWidth={proActive ? 1.8 : 2} />
      </LinkButton>
      <LinkButton
        label={whatsNewLabel}
        testId="titlebar-whats-new"
        current={onWhatsNew}
        onClick={() => store.setActivePage("changelog")}
        unreachable={unreachable}
      >
        <span className="relative grid place-items-center">
          <Sparkles size={15} strokeWidth={1.8} />
          {unread ? (
            <span
              data-testid="titlebar-whats-new-dot"
              aria-hidden="true"
              className="absolute -top-[3px] -end-[4px] size-[7px] rounded-full bg-[var(--accent-color)] shadow-[0_0_0_2px_var(--titlebar-bg,var(--surface-ground))]"
            />
          ) : null}
        </span>
      </LinkButton>
      <LinkButton
        label={t("Discord")}
        testId="titlebar-discord"
        onClick={() => void invoke("open_discord_invite").catch(() => {})}
        unreachable={unreachable}
      >
        <DiscordGlyph size={15} className="shrink-0" />
      </LinkButton>
      <LinkButton label={repoLabel} testId="titlebar-github" onClick={openRepository} unreachable={unreachable}>
        <Github size={15} />
      </LinkButton>
    </div>
  );
}

/** Ícone da barra de título: mais estreito que minimizar/maximizar/fechar, mesma altura. */
function LinkButton({
  label,
  testId,
  onClick,
  current = false,
  unreachable,
  tone = "plain",
  children,
}: {
  label: string;
  testId: string;
  onClick: () => void;
  current?: boolean;
  unreachable: boolean;
  tone?: "plain" | "brand";
  children: ReactNode;
}) {
  return (
    <Tooltip content={label} side="bottom" delayMs={300}>
      <button
        type="button"
        aria-label={label}
        aria-current={current ? "page" : undefined}
        data-testid={testId}
        onClick={onClick}
        tabIndex={unreachable ? -1 : undefined}
        className={`titlebar-link h-9 w-9 grid place-items-center transition-colors outline-none focus-visible:shadow-[inset_var(--focus-ring)] ${
          tone === "brand" ? "titlebar-link-brand" : ""
        } ${current ? "titlebar-link-current" : ""}`}
      >
        {children}
      </button>
    </Tooltip>
  );
}
