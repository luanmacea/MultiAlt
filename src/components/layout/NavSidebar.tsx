import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  LayoutGrid,
  BellRing,
  CircleHelp,
  Crown,
  Radio,
  Gamepad2,
  Keyboard,
  Layers,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  Server,
  Settings,
  Shirt,
  Sparkles,
  Star,
  TerminalSquare,
  Users,
  UsersRound,
  WandSparkles,
  type LucideIcon,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { useStore, type AppPage } from "../../store";
import { useTr } from "../../i18n/text";
import { ENABLE_GROUPS, ENABLE_HELP_BUTTON, ENABLE_NEXUS, ENABLE_WEBSERVER } from "../../featureFlags";
import { FullEditionBadge } from "../edition/FullEditionBadge";
import { Tooltip } from "../ui/Tooltip";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProBadge } from "../../pro/ProBadge";
import { currentLicenseStatus, reloadLicenseStatus, useLicenseWatch } from "../../pro/licenseWatch";
import type { ProFeatureCode } from "../../pro/catalog";
import { StarPromptCard, openRepoForStar } from "./StarPromptCard";

/**
 * Barra lateral de navegação. Substitui os botões de ícone da Toolbar, que só
 * diziam o que faziam com o mouse parado em cima: aqui o nome fica sempre
 * visível, e cada item abre uma **página** na área principal (`activePage`).
 *
 * Recolhida, mostra só os ícones — e aí, só aí, o nome vem por tooltip. A
 * escolha fica no `localStorage` (preferência de quem está na máquina, como os
 * favoritos da Server List; ver docs/architecture.md, "Exceções à regra").
 * Janela estreita (menos de `NARROW_WIDTH`) recolhe sozinha: a lista de contas
 * precisa da largura mais do que os rótulos.
 */

export const NAV_COLLAPSED_KEY = "ram_nav_collapsed";

/** Item em repouso: texto apagado e ícone mais apagado; sob o mouse, os dois acendem. */
const NAV_IDLE =
  "text-[color-mix(in_srgb,var(--panel-fg)_22%,var(--panel-muted))] hover:text-[var(--panel-fg)] hover:bg-[color-mix(in_srgb,var(--panel-fg)_5%,transparent)]";
const NAV_ICON_IDLE = "text-[var(--ink-dim)] group-hover:text-[var(--panel-fg)]";
const NARROW_WIDTH = 900;

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(NAV_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeCollapsed(collapsed: boolean) {
  try {
    localStorage.setItem(NAV_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch {
    // Armazenamento bloqueado: a escolha vale só até fechar o app.
  }
}

function useNarrowWindow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.innerWidth < NARROW_WIDTH);
  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth < NARROW_WIDTH);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return narrow;
}

interface NavItemDef {
  page: AppPage;
  label: string;
  icon: LucideIcon;
  tour?: string;
  /** Função PRO: o item leva o selo PRO nas duas builds (na grátis abre a tela de bloqueio). */
  proFeature?: ProFeatureCode;
  /** Função da versão completa (grátis) ausente desta build: leva o selo FULL e abre a explicação. */
  fullEdition?: boolean;
  /** O convite para o PRO: destacado na cor da marca (tinted), não um item comum. */
  cta?: boolean;
}

/**
 * Ordem combinada com o dono. Os grupos só separam visualmente: a lista, o que
 * roda agora, e o que se monta/ajusta. Função (e não constante) para as flags
 * serem lidas a cada render — os testes as trocam.
 */
const navGroups = (): NavItemDef[][] => [
  [
    { page: "accounts", label: "Accounts", icon: Users, tour: "nav-accounts" },
    { page: "session", label: "Session", icon: Gamepad2, tour: "nav-session" },
    // Quantas contas este PC aguenta e com que configurações (docs/features/easy-setup.md).
    // As duas builds: o diagnóstico é grátis; aplicar tudo com um clique é PRO.
    { page: "easySetup", label: "Easy setup", icon: WandSparkles },
    // O que o app fez (launch, Auto Rejoin, Watcher), ao lado do que roda agora.
    { page: "console", label: "Console", icon: ScrollText },
    // Página Window management: tamanho e lugar das janelas do Roblox, com o
    // checkup (docs/features/window-management.md). Na barra o nome é curto —
    // "Window management" não cabe nos 208 px e saía cortado.
    { page: "windows", label: "Windows", icon: LayoutGrid },
    { page: "afk", label: "AFK Mode", icon: Keyboard, tour: "nav-afk" },
    // Avisos, status ao vivo e resumo no webhook do usuário (docs/features/webhook.md).
    { page: "discord", label: "Discord alerts", icon: BellRing, proFeature: "discord_webhook" },
    // A janela "MultiAlt Live" para transmitir as contas (docs/features/live.md).
    { page: "live", label: "Live", icon: Radio, proFeature: "live" },
  ],
  [
    // Avatares grátis (docs/features/avatars.md). Grátis desde 03/12/2026 (dono).
    { page: "avatars", label: "Avatars", icon: Shirt },
    // Entrar em grupos com várias contas (docs/features/groups.md). PRO.
    ...(ENABLE_GROUPS ? [{ page: "groups" as const, label: "Groups", icon: UsersRound, proFeature: "groups" as const }] : []),
    { page: "scripts", label: "Scripts", icon: TerminalSquare },
    { page: "theme", label: "Theme", icon: Palette },
    // Nas duas edições (dono, 03/12/2026): na padrão leva o selo FULL e a página explica e oferece a troca.
    { page: "nexus", label: "Nexus", icon: Layers, fullEdition: !ENABLE_NEXUS },
    // A API HTTP local, ao lado do Nexus: setup guiado e depois as opções (dono, 01/12/2026).
    { page: "webserver", label: "Web Server", icon: Server, fullEdition: !ENABLE_WEBSERVER },
    { page: "settings", label: "Settings", icon: Settings, tour: "nav-settings" },
  ],
];

/**
 * "What's new" (Novidades) fica no rodapé, ao lado do recolher: fala do
 * próprio app, não do trabalho com as contas, e quem procura um deles olha ali.
 * É página como as de cima (marca `aria-current`), não ação como o Help. (O
 * Help está escondido por `ENABLE_HELP_BUTTON` desde 08/10/2026.)
 */
const FOOTER_ITEMS: NavItemDef[] = [{ page: "changelog", label: "What's new", icon: Sparkles }];

/**
 * "Plans" (Grátis × PRO) mora no rodapé, logo acima de "What's new" (pedido do
 * dono, 14/11/2026): a ordem das páginas de cima é dele e não muda.
 */
const PLANS_ITEM: NavItemDef = { page: "plans", label: "Plans", icon: Crown };

/**
 * Sem o PRO ativo, o mesmo lugar vira o convite "Upgrade to PRO", destacado na
 * cor da marca (pedido do dono, 14/11/2026). Com o PRO ativo volta a ser o
 * "Plans" discreto: quem já paga não vê propaganda.
 */
const UPGRADE_ITEM: NavItemDef = { page: "plans", label: "Upgrade to PRO", icon: Crown, cta: true };

export function NavSidebar() {
  const t = useTr();
  const store = useStore();
  const narrow = useNarrowWindow();
  const [userCollapsed, setUserCollapsed] = useState(readCollapsed);
  const collapsed = userCollapsed || narrow;
  const license = useLicenseWatch();
  const proActive = license?.state === "active";

  // O estado da licença sem rede (o backend responde do que tem guardado).
  useEffect(() => {
    if (!currentLicenseStatus()) void reloadLicenseStatus();
  }, []);

  const toggleCollapsed = useCallback(() => {
    setUserCollapsed((prev) => {
      const next = !prev;
      writeCollapsed(next);
      return next;
    });
  }, []);

  const running = store.launchedByProgram.size;

  // Console (dono, 29/11/2026): avisos e erros que chegaram desde a última vez que a pessoa abriu o Console viram um
  // contador no botão, como notificação. Abrir o Console zera; o que chega com ele aberto não conta.
  const logs = store.launchLogs;
  const lastLogId = logs.length ? logs[logs.length - 1].id : -1;
  const onConsole = store.activePage === "console";
  const [consoleSeenId, setConsoleSeenId] = useState(-1);
  useEffect(() => {
    if (onConsole) setConsoleSeenId(lastLogId);
  }, [onConsole, lastLogId]);
  const seenId = onConsole ? lastLogId : consoleSeenId;
  let consoleProblems = 0;
  let consoleHasError = false;
  for (const l of logs) {
    if (l.id <= seenId || (l.level !== "warn" && l.level !== "error")) continue;
    consoleProblems++;
    if (l.level === "error") consoleHasError = true;
  }
  const afkOn = store.afkStatus?.active === true || store.bottingStatus?.active === true;

  function trailing(page: AppPage): { visual: ReactNode; spoken: string | null } {
    if (page === "accounts" && store.accounts.length > 0) {
      return {
        visual: collapsed ? null : (
          <span className="ms-auto min-w-[24px] rounded-full bg-[color-mix(in_srgb,var(--panel-fg)_13%,transparent)] px-[7px] py-px text-center text-[11.5px] font-bold tabular-nums text-[var(--panel-fg)]">
            {store.accounts.length}
          </span>
        ),
        spoken: null,
      };
    }
    if (page === "console" && consoleProblems > 0) {
      const tone = consoleHasError ? "error" : "warn";
      const color = consoleHasError ? "var(--status-invalid)" : "var(--status-launching)";
      return {
        visual: (
          <span
            data-testid="nav-console-problems"
            data-tone={tone}
            aria-hidden="true"
            style={{ backgroundColor: color }}
            className={
              collapsed
                ? "absolute -top-1 -end-1 min-w-[16px] h-[16px] px-1 rounded-full text-[11px] font-bold leading-[16px] text-center text-white tabular-nums shadow-[0_0_0_2px_var(--surface-sidebar)]"
                : "ms-auto min-w-[20px] rounded-full px-[6px] py-px text-center text-[11.5px] font-bold leading-[16px] text-white tabular-nums"
            }
          >
            {consoleProblems > 99 ? "99+" : consoleProblems}
          </span>
        ),
        spoken: t("{{count}} new problems", { count: consoleProblems }),
      };
    }
    if (page === "session" && running > 0) {
      return {
        visual: (
          <span
            data-testid="nav-session-count"
            aria-hidden="true"
            className={
              collapsed
                ? "absolute -top-1 -end-1 min-w-[16px] h-[16px] px-1 rounded-full bg-[var(--status-ingame)] text-[11px] font-bold leading-[16px] text-center text-white shadow-[0_0_0_2px_var(--surface-sidebar)]"
                : "ms-auto inline-flex items-center gap-1.5 pe-1 text-[12px] font-bold tabular-nums text-[var(--status-ingame-ink)]"
            }
          >
            {collapsed ? null : (
              <span className="size-[7px] rounded-full bg-[var(--status-ingame)] shadow-[0_0_0_3px_color-mix(in_srgb,var(--status-ingame)_22%,transparent)]" />
            )}
            {running}
          </span>
        ),
        spoken: t("{{count}} running", { count: running }),
      };
    }
    if (page === "afk" && afkOn) {
      return {
        visual: (
          <span
            data-testid="nav-afk-active"
            aria-hidden="true"
            className={collapsed ? "absolute top-1.5 end-1.5 flex" : "ms-auto flex items-center pe-1"}
          >
            <span className="relative flex w-1.5 h-1.5">
              <span className="absolute inset-0 rounded-full bg-[var(--status-ingame)] opacity-60 animate-ping motion-reduce:animate-none" />
              <span className="relative w-1.5 h-1.5 rounded-full bg-[var(--status-ingame)]" />
            </span>
          </span>
        ),
        spoken: t("On"),
      };
    }
    return { visual: null, spoken: null };
  }

  function renderItem(item: NavItemDef) {
    const active = store.activePage === item.page;
    const Icon = item.icon;
    const label = t(item.label);
    const extra = trailing(item.page);
    const button = (
      <button
        type="button"
        data-nav={item.page}
        data-tour={item.tour}
        data-testid={item.cta ? "nav-upgrade-pro" : undefined}
        aria-current={active ? "page" : undefined}
        onClick={() => store.setActivePage(item.page)}
        className={`nav-item group relative flex items-center rounded-[var(--round-control)] text-[14px] font-semibold transition-colors outline-none focus-visible:shadow-[var(--focus-ring)] ${
          collapsed ? "w-10 h-10 justify-center" : "w-full h-9 gap-[11px] px-2.5"
        } ${item.cta ? `nav-upgrade${active ? " nav-upgrade-active" : ""}` : active ? "nav-item-active text-[var(--panel-fg)]" : NAV_IDLE}`}
      >
        <Icon
          size={18}
          strokeWidth={item.cta ? 2 : 1.8}
          aria-hidden="true"
          className={`shrink-0 ${item.cta ? "nav-upgrade-icon" : active ? "text-[var(--panel-fg)]" : NAV_ICON_IDLE}`}
        />
        <span className={collapsed ? "sr-only" : "truncate"}>{label}</span>
        {item.proFeature ? (
          collapsed ? (
            <span className="sr-only">{`, ${t("PRO feature")}`}</span>
          ) : (
            <ProBadge feature={item.proFeature} className="ms-auto" />
          )
        ) : item.fullEdition ? (
          collapsed ? (
            <span className="sr-only">{`, ${t("Free in the full version")}`}</span>
          ) : (
            <FullEditionBadge className="ms-auto" />
          )
        ) : null}
        {extra.spoken ? <span className="sr-only">{`, ${extra.spoken}`}</span> : null}
        {extra.visual}
      </button>
    );
    return (
      <li key={item.page} className={collapsed ? "flex justify-center" : undefined}>
        {collapsed ? (
          <Tooltip content={label} side="right" delayMs={200}>
            {button}
          </Tooltip>
        ) : (
          button
        )}
      </li>
    );
  }

  const helpLabel = t("Help");
  const helpButton = (
    <button
      type="button"
      onClick={() => store.openFirstRunWalkthroughFromSettings()}
      aria-label={t("Help — replay the walkthrough")}
      className={`group flex items-center rounded-[var(--round-control)] text-[14px] font-medium ${NAV_IDLE} transition-colors outline-none focus-visible:shadow-[var(--focus-ring)] ${
        collapsed ? "w-10 h-10 justify-center" : "w-full h-9 gap-[11px] px-2.5"
      }`}
    >
      <CircleHelp size={18} strokeWidth={1.8} aria-hidden="true" className={`shrink-0 ${NAV_ICON_IDLE}`} />
      <span className={collapsed ? "sr-only" : "truncate"}>{helpLabel}</span>
    </button>
  );

  // O servidor da comunidade no Discord: abre o convite no navegador. O
  // endereço mora no backend (`open_discord_invite`).
  const discordLabel = t("Discord");
  const discordButton = (
    <button
      type="button"
      onClick={() => void invoke("open_discord_invite").catch(() => {})}
      aria-label={discordLabel}
      className={`group flex items-center rounded-[var(--round-control)] text-[14px] font-medium ${NAV_IDLE} transition-colors outline-none focus-visible:shadow-[var(--focus-ring)] ${
        collapsed ? "w-10 h-10 justify-center" : "w-full h-9 gap-[11px] px-2.5"
      }`}
    >
      <DiscordGlyph />
      <span className={collapsed ? "sr-only" : "truncate"}>{discordLabel}</span>
    </button>
  );

  // Estrela no GitHub: só na versão grátis (pedido do dono, 14/11/2026) — quem
  // paga já apoiou. Abre o repositório **público** (`open_repo_url`).
  const starLabel = t("Star on GitHub");
  const starButton = (
    <button
      type="button"
      onClick={openRepoForStar}
      aria-label={starLabel}
      className={`group flex items-center rounded-[var(--round-control)] text-[14px] font-medium ${NAV_IDLE} transition-colors outline-none focus-visible:shadow-[var(--focus-ring)] ${
        collapsed ? "w-10 h-10 justify-center" : "w-full h-9 gap-[11px] px-2.5"
      }`}
    >
      <Star size={18} strokeWidth={1.8} aria-hidden="true" className="shrink-0 text-amber-400" />
      <span className={collapsed ? "sr-only" : "truncate"}>{starLabel}</span>
    </button>
  );

  const collapseLabel = collapsed ? t("Expand sidebar") : t("Collapse sidebar");
  const CollapseIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
  const collapseButton = (
    <button
      type="button"
      onClick={toggleCollapsed}
      aria-label={collapseLabel}
      aria-expanded={collapsed ? false : true}
      className={`flex items-center justify-center rounded-[var(--round-control)] text-[var(--ink-dim)] hover:text-[var(--panel-fg)] hover:bg-[color-mix(in_srgb,var(--panel-fg)_5%,transparent)] transition-colors outline-none focus-visible:shadow-[var(--focus-ring)] ${
        collapsed ? "w-10 h-9" : "w-9 h-9"
      }`}
    >
      <CollapseIcon size={18} strokeWidth={1.8} aria-hidden="true" />
    </button>
  );

  return (
    <nav
      aria-label={t("Main navigation")}
      data-collapsed={collapsed ? "true" : "false"}
      className={`theme-panel nav-shell shrink-0 flex flex-col min-h-0 border-e border-[color-mix(in_srgb,black_40%,transparent)] transition-[width] duration-200 ease-out motion-reduce:transition-none ${
        collapsed ? "w-[64px]" : "w-[208px]"
      }`}
    >
      <div className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden pt-3 pb-2 ${collapsed ? "px-3" : "px-2.5"}`}>
        {navGroups().map((group, index) => (
          <ul key={index} className={`space-y-0.5 ${index > 0 ? "mt-2 pt-2 border-t border-[var(--hairline)]" : ""}`}>
            {group.map(renderItem)}
          </ul>
        ))}
      </div>

      <div className={`shrink-0 border-t border-[var(--hairline)] pt-2 pb-2.5 ${collapsed ? "px-3" : "px-2.5"}`}>
        {!IS_PRO_BUILD && !collapsed ? <StarPromptCard /> : null}
        <ul className="mb-0.5 space-y-0.5">
          {/* A estrela (e o cartão que a pede) só na versão grátis: quem paga
              já apoiou. Aponta para o repositório público. */}
          {!IS_PRO_BUILD ? (
            <li className={collapsed ? "flex justify-center" : undefined}>
              {collapsed ? (
                <Tooltip content={starLabel} side="right" delayMs={200}>
                  {starButton}
                </Tooltip>
              ) : (
                starButton
              )}
            </li>
          ) : null}
          <li className={collapsed ? "flex justify-center" : undefined}>
            {collapsed ? (
              <Tooltip content={discordLabel} side="right" delayMs={200}>
                {discordButton}
              </Tooltip>
            ) : (
              discordButton
            )}
          </li>
          {ENABLE_HELP_BUTTON ? (
            <li className={collapsed ? "flex justify-center" : undefined}>
              {collapsed ? (
                <Tooltip content={helpLabel} side="right" delayMs={200}>
                  {helpButton}
                </Tooltip>
              ) : (
                helpButton
              )}
            </li>
          ) : null}
        </ul>
        {/* Última linha: "What's new" ao lado do recolher (pedido do dono,
            08/10/2026). Recolhida, os dois empilham no centro; janela estreita
            (que já recolhe sozinha) não tem o botão de recolher. */}
        <ul data-testid="nav-footer-plans" className={proActive ? undefined : "mb-1"}>{renderItem(proActive ? PLANS_ITEM : UPGRADE_ITEM)}</ul>
        <div
          data-testid="nav-footer-actions"
          className={collapsed ? "flex flex-col items-center gap-1" : "flex items-center gap-1"}
        >
          <ul className={collapsed ? undefined : "flex-1 min-w-0"}>{FOOTER_ITEMS.map(renderItem)}</ul>
          {narrow ? null : collapsed ? (
            <Tooltip content={collapseLabel} side="right" delayMs={200}>
              {collapseButton}
            </Tooltip>
          ) : (
            collapseButton
          )}
        </div>
      </div>
    </nav>
  );
}

/**
 * O logo do Discord (traço único, na cor do texto), do tamanho dos ícones da
 * barra. A página Plans usa o mesmo no convite para o servidor.
 */
export function DiscordGlyph({ size = 18, className = `shrink-0 ${NAV_ICON_IDLE}` }: { size?: number; className?: string } = {}) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M20.32 4.37a19.8 19.8 0 0 0-4.89-1.52.07.07 0 0 0-.08.04c-.21.38-.44.87-.61 1.25a18.3 18.3 0 0 0-5.49 0 12.6 12.6 0 0 0-.62-1.25.08.08 0 0 0-.08-.04 19.7 19.7 0 0 0-4.89 1.52.07.07 0 0 0-.03.03C.53 9.05-.32 13.58.1 18.06a.08.08 0 0 0 .03.06 19.9 19.9 0 0 0 5.99 3.03.08.08 0 0 0 .08-.03c.46-.63.87-1.3 1.23-1.99a.08.08 0 0 0-.04-.11 13.1 13.1 0 0 1-1.87-.89.08.08 0 0 1-.01-.13l.37-.29a.07.07 0 0 1 .08-.01c3.93 1.79 8.18 1.79 12.06 0a.07.07 0 0 1 .08.01l.37.29a.08.08 0 0 1-.01.13c-.6.35-1.22.65-1.87.89a.08.08 0 0 0-.04.11c.36.7.78 1.36 1.22 1.99a.08.08 0 0 0 .08.03 19.8 19.8 0 0 0 6-3.03.08.08 0 0 0 .03-.05c.5-5.18-.84-9.67-3.55-13.66a.06.06 0 0 0-.03-.03ZM8.02 15.33c-1.18 0-2.16-1.09-2.16-2.42s.96-2.42 2.16-2.42c1.21 0 2.18 1.1 2.16 2.42 0 1.33-.96 2.42-2.16 2.42Zm7.97 0c-1.18 0-2.15-1.09-2.15-2.42s.95-2.42 2.15-2.42c1.21 0 2.18 1.1 2.16 2.42 0 1.33-.95 2.42-2.16 2.42Z" />
    </svg>
  );
}
