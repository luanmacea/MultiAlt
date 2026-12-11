import { memo, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, GripHorizontal, GripVertical, Pin } from "lucide-react";
import { useStore } from "../../store";
import { accountLabel } from "../../utils/accountName";
import { useTr } from "../../i18n/text";
import { timeAgo, getFreshnessColor, parseAccountDate, AGED_AFTER_DAYS } from "../../types";
import type { Account } from "../../types";
import { StatusBadge, STATUS_COLORS } from "./StatusBadge";
import { moderationBadge, moderationLabel } from "../../utils/moderation";
import { standingLabel, standingNeedsAttention } from "../../utils/accountStanding";
import { AccountLiveSegment } from "./AccountLiveSegment";
import { AccountAvatar, type AccountMark } from "./AccountAvatar";
import { CardStatusLine, GameCell, IdleStatusCell, LaunchedMark, PlayTime, useAccountStatus } from "./AccountStatusLine";
import { PlayButton } from "./PlayButton";
import { useLastPlace } from "../../hooks/useAccountLiveState";
import { useRootPlace } from "../../hooks/useRootPlace";
import { useAccountRobux } from "../../hooks/useAccountRobux";
import type { AccountListColumn } from "./accountListColumns";
import { useAccountDragActions } from "./useAccountDrag";
import { Tooltip } from "../ui/Tooltip";
import { UsageCell, UsageLine, type UsageKind } from "./AccountUsage";

/**
 * Uma conta da lista. `variant="card"` é a grade (padrão desde o redesign de
 * 12/11/2026); `row` é a linha da visão em lista, com colunas. As duas têm os
 * mesmos cliques, menu, arrasto, seleção por caixa (`data-account-row`), setas
 * de ordem e o Play.
 *
 * Arrasto (useAccountDrag): no card, o card inteiro; na linha, a alça e a
 * célula do nome (`data-drag-source`) — as outras células da linha continuam
 * começando a seleção por caixa, como no Explorer. Só vira arrasto depois de o
 * mouse andar alguns pixels; antes disso é o clique, que seleciona.
 *
 * `memo`: durante o arraste a lista redesenha a cada troca de destino; as
 * contas que não mudaram de props não precisam redesenhar junto.
 */
export const AccountRow = memo(function AccountRow({
  account,
  variant = "row",
  columns,
  cardUsage,
  dragHidden = false,
}: {
  account: Account;
  variant?: "row" | "card";
  /** Colunas opcionais da lista (`General.AccountListColumns`). */
  columns?: ReadonlySet<AccountListColumn>;
  /** No card: as partes da linha de uso (CPU, memória, tempo aberto) ligadas no menu Colunas. */
  cardUsage?: readonly UsageKind[];
  /** Levada por um arraste em curso: some do lugar (o vão mostra onde ela vai cair). */
  dragHidden?: boolean;
}) {
  const t = useTr();
  const store = useStore();
  const drag = useAccountDragActions();
  const selected = store.selectedIds.has(account.UserID);
  const multiMode = store.selectedIds.size > 1;
  const isJoining = store.joiningAccounts.has(account.UserID);
  const status = useAccountStatus(account);

  /**
   * Vizinhos da conta **dentro do grupo dela**. As setas fazem o mesmo
   * `reorderAccounts` do arrasto, uma posição por clique — o dono pediu um
   * caminho que não dependa de arrastar, e é também o único que funciona pelo
   * teclado. Nas pontas a seta fica desligada.
   */
  const groupKey = account.Group || "Default";
  // A ordem que está na tela (com as fixadas no topo). Só troca de lugar com a
  // vizinha do mesmo tipo: fixada com fixada, solta com solta — senão a seta
  // mudaria a ordem guardada sem mexer no que se vê.
  const pinned = store.pinnedAccounts?.has(account.UserID) ?? false;
  const shownGroup = store.groups.find((g) => g.accounts.some((a) => a.UserID === account.UserID));
  const irmaos = (shownGroup?.accounts ?? store.accounts.filter((a) => (a.Group || "Default") === groupKey)).filter(
    (a) => (a.Group || "Default") === groupKey && (store.pinnedAccounts?.has(a.UserID) ?? false) === pinned
  );
  // Grupo trancado: a ordem fica como está (só tela; o launch não muda).
  const groupLocked = store.lockedGroups?.has(groupKey) ?? false;
  const posicao = groupLocked ? -1 : irmaos.findIndex((a) => a.UserID === account.UserID);
  const contaAcima = posicao > 0 ? irmaos[posicao - 1] : null;
  const contaAbaixo = posicao >= 0 && posicao < irmaos.length - 1 ? irmaos[posicao + 1] : null;

  function moverPara(alvo: Account | null, e: MouseEvent) {
    // Sem isto o clique sobe para a linha e seleciona a conta.
    e.stopPropagation();
    if (!alvo) return;
    drag.animateLayout(() => void store.reorderAccounts(account.UserID, alvo.UserID));
  }

  const freshness = store.settings?.General?.DisableAgingAlert === "true" ? null : getFreshnessColor(account.LastUse);
  const displayName = accountLabel(account, store);
  // O @username vai junto do apelido, a menos que os nomes estejam escondidos.
  const showUsername = !store.hideUsernames && Boolean(account.Alias?.trim());
  // Alias vai até 240 caracteres: com `WrapLongNames` o nome quebra (inclusive
  // um trecho sem espaço: `min-w-0` + `wrap-anywhere`); sem, é cortado.
  const wrapLongNames = (store.settings?.General?.WrapLongNames ?? "") === "true";
  const nameOverflowClass = wrapLongNames ? "min-w-0 wrap-anywhere" : "truncate";
  const description = account.Description?.trim() ?? "";

  /**
   * As marcas da conta, da mais grave para a menos: moderação, sessão,
   * verificação humana sem resolver, parada há muito tempo. Cada uma tem cor,
   * ícone e nome (StatusBadge) — o estado nunca depende só da cor.
   */
  const marks: AccountMark[] = [];
  const moderation = store.moderationByUserId?.get(account.UserID);
  const moderationKind = moderationBadge(moderation);
  if (moderation && moderationKind) {
    const note = moderation.note?.trim();
    marks.push({
      kind: moderationKind,
      color: STATUS_COLORS[moderationKind],
      title: note
        ? t("{{status}} — moderator note: {{note}}", { status: moderationLabel(moderation, t), note })
        : moderationLabel(moderation, t),
    });
  } else {
    // Perto do ban permanente, mas ainda jogando: o selo de aviso, com a situação.
    const standing = store.standingByUserId?.get(account.UserID);
    if (standing && standingNeedsAttention(standing.status)) {
      marks.push({
        kind: "warned",
        color: STATUS_COLORS.warned,
        title: t("Account status: {{status}}", { status: standingLabel(standing.status, t) }),
      });
    }
  }
  // Conta adicionada por nome de usuário (Quick Add) entra sem cookie e o
  // backend ainda a grava com Valid=true: sem token não há sessão.
  if (!account.HasCookie) {
    marks.push({
      kind: "invalid",
      color: STATUS_COLORS.invalid,
      title: t("No session — paste its cookie or use Browser Login to sign in"),
    });
  } else if (!account.Valid) {
    marks.push({ kind: "invalid", color: STATUS_COLORS.invalid, title: t("Invalid session") });
  }
  // A última sessão parou na verificação "confirme que é humano" e ninguém a
  // resolveu: a próxima abertura vai pedir de novo (pedido do dono, 26/10/2026).
  if (account.HumanCheckAt) {
    marks.push({
      kind: "humancheck",
      color: STATUS_COLORS.humancheck,
      title: t("Roblox asked for a human check last time and it was not solved. Open the account and solve it in the game window."),
    });
  }
  if (freshness) {
    // Contada a partir de `LastUse` — a mesma data da coluna "Last played".
    // Não tem relação com a bolinha vermelha, que é sessão inválida.
    const agedDays = Math.floor((Date.now() - parseAccountDate(account.LastUse).getTime()) / 86400000);
    marks.push({
      kind: "aged",
      color: freshness,
      title: t(
        "Aged: {{days}} days since the Last Use date shown on the right ({{threshold}}+ days). Its session may still be fine — a dead session is the red dot.",
        { days: agedDays, threshold: AGED_AFTER_DAYS }
      ),
    });
  }
  // Card: o foguete de "aberto pelo MultiAlt" vai num selo do avatar (o mesmo
  // da legenda). Na linha de estado ele roubava espaço do nome do jogo, que é
  // o fato principal do card. É a marca menos grave: entra por último.
  if (
    variant === "card" &&
    store.launchedByProgram.has(account.UserID) &&
    !store.adoptedClients.has(account.UserID)
  ) {
    marks.push({ kind: "launched", color: STATUS_COLORS.launched, title: t("Launched by MultiAlt") });
  }
  // Com estado ao vivo ou presença, o ponto do avatar é o estado; sem, é a
  // marca mais grave. As outras marcas vão em selos no canto do avatar.
  const statusOwnsDot = status.live || status.kind === "ingame" || status.kind === "online" || status.kind === "studio";
  const dotMark = statusOwnsDot ? null : (marks[0] ?? null);
  const extraMarks = statusOwnsDot ? marks : marks.slice(1);
  const badges =
    extraMarks.length > 0 ? (
      <span className="acct-badges">
        {extraMarks.map((mark) => (
          <Tooltip key={mark.kind + mark.title} content={mark.title} side="bottom">
            <StatusBadge kind={mark.kind} label={mark.title} color={mark.color} size={variant === "card" ? 14 : 12} />
          </Tooltip>
        ))}
      </span>
    ) : null;

  function handleClick(e: MouseEvent) {
    e.stopPropagation();
    store.handleSelect(account.UserID, e);
  }

  /** Duplo clique: só esta conta e o painel lateral aberto. */
  function handleDoubleClick(e: MouseEvent) {
    e.stopPropagation();
    const target = e.target as HTMLElement | null;
    // Só a alça fica de fora: o cartão inteiro e a célula do nome também são
    // `data-drag-source` (o arraste começa neles) e devem abrir o painel.
    if (target?.closest("button, a, input, textarea, select, [role='checkbox'], [data-drag-handle]")) return;
    store.selectSingle(account.UserID);
    store.setSidebarOpen(true);
  }

  /** Caixa de seleção: soma/tira a conta da seleção, como Ctrl+clique. */
  function toggleFromCheckbox(e: MouseEvent) {
    e.stopPropagation();
    store.handleSelect(account.UserID, {
      altKey: false,
      ctrlKey: true,
      metaKey: false,
      shiftKey: e.shiftKey,
    } as unknown as MouseEvent);
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.target !== e.currentTarget) return;
    // Alt+↑/↓: anda uma posição no grupo (o arraste pelo teclado, como no
    // AutoClicker). Alt+←/→ ficam com Voltar/Avançar de página.
    if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const alvo = e.key === "ArrowUp" ? contaAcima : contaAbaixo;
      if (!alvo) return;
      const el = e.currentTarget as HTMLElement;
      drag.animateLayout(() => void store.reorderAccounts(account.UserID, alvo.UserID));
      // Mover o nó no DOM pode tirar o foco dele: devolve.
      if (document.activeElement !== el) el.focus({ preventScroll: true });
      return;
    }
    if (["Enter", " "].includes(e.key)) {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey || e.key === " ") {
        store.handleSelect(account.UserID, {
          altKey: false,
          ctrlKey: e.ctrlKey || e.metaKey || multiMode,
          metaKey: false,
          shiftKey: e.shiftKey,
        } as unknown as MouseEvent);
      } else {
        store.selectSingle(account.UserID);
      }
    }
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      if (!selected) store.selectSingle(account.UserID);
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      store.openContextMenu(rect.left + 24, rect.top + 24);
    }
  }

  function handleContext(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!selected) store.selectSingle(account.UserID);
    store.openContextMenu(e.clientX, e.clientY);
  }

  // A alça: o arraste começa nela como no resto da conta; o clique nela não
  // seleciona (é a alça, não a conta).
  const dragHandleProps = {
    "data-drag-source": "true",
    "data-drag-handle": "true",
    onClick: (e: MouseEvent) => e.stopPropagation(),
    title: t("Drag to change the order"),
  };

  const checkbox = (
    <span
      role="checkbox"
      aria-checked={selected}
      aria-label={t("Select {{name}}", { name: displayName })}
      tabIndex={-1}
      onClick={toggleFromCheckbox}
      onMouseDown={(e) => e.stopPropagation()}
      className="acct-check"
    >
      {selected && <Check size={12} strokeWidth={3.2} aria-hidden="true" />}
    </span>
  );

  const lastUse = isJoining ? (
    <span className="inline-flex items-center gap-1.5 text-[var(--accent-color)]">
      <span
        aria-hidden="true"
        className="w-2.5 h-2.5 border-[1.5px] border-[var(--accent-color)] border-t-transparent rounded-full animate-spin motion-reduce:animate-none"
      />
      {t("Join")}
    </span>
  ) : (
    <span>{t(timeAgo(account.LastUse))}</span>
  );

  const common = {
    "data-account-row": "true",
    "data-user-id": account.UserID,
    role: "option",
    "aria-selected": selected,
    "aria-label": displayName,
    tabIndex: 0,
    "data-flip-key": `a:${account.UserID}`,
    "data-drag-hidden": dragHidden ? "true" : undefined,
    onClick: handleClick,
    onDoubleClick: handleDoubleClick,
    onKeyDown: handleKeyDown,
    onContextMenu: handleContext,
    onPointerDown: (e: PointerEvent<HTMLElement>) => drag.armDrag(e, account.UserID),
  } as const;

  if (variant === "card") {
    const arrowClass = "acct-card-arrow";
    return (
      <div
        {...common}
        data-variant="card"
        data-drag-source="true"
        data-ingame={status.kind === "ingame" ? "true" : undefined}
        className="acct-card group/row rounded-xl"
      >
        {/* Caixa de seleção no canto (selecionada, em seleção múltipla ou no hover). */}
        <span className={`acct-card-check ${selected || multiMode ? "is-on" : ""}`}>{checkbox}</span>
        {/* Alça do arrasto, em cima e no meio: a dica visual (o card inteiro arrasta). */}
        <span {...dragHandleProps} className="acct-card-grip">
          <GripHorizontal size={14} strokeWidth={1.8} aria-hidden="true" />
        </span>
        <PlayButton
          userId={account.UserID}
          displayName={displayName}
          shape="round"
          className={`acct-card-play ${selected ? "is-on" : ""}`}
        />
        <button
          type="button"
          onClick={(e) => moverPara(contaAcima, e)}
          disabled={!contaAcima}
          aria-label={t("Move up")}
          title={t("Move up")}
          className={`${arrowClass} start-1.5`}
        >
          <ChevronLeft size={14} strokeWidth={2.2} aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={(e) => moverPara(contaAbaixo, e)}
          disabled={!contaAbaixo}
          aria-label={t("Move down")}
          title={t("Move down")}
          className={`${arrowClass} end-1.5`}
        >
          <ChevronRight size={14} strokeWidth={2.2} aria-hidden="true" />
        </button>

        <span data-row-marquee-surface="true" className="mb-[9px]">
          <AccountAvatar
            account={account}
            size="card"
            tone={status.tone}
            ring={status.kind === "ingame"}
            mark={dotMark}
            badges={badges}
            zoomOnHover
          />
        </span>
        <div data-row-marquee-surface="true" className="w-full min-w-0 text-center">
          {pinned ? (
            <div className="flex items-center justify-center gap-1 min-w-0">
              <div className={`acct-card-name min-w-0 ${wrapLongNames ? "wrap-anywhere" : "truncate"}`}>{displayName}</div>
              <PinnedMark />
            </div>
          ) : (
            <div className={`acct-card-name ${wrapLongNames ? "wrap-anywhere" : "truncate"}`}>{displayName}</div>
          )}
          {showUsername && (
            <div className={`text-[12px] leading-4 text-[var(--ink-muted)] ${wrapLongNames ? "wrap-anywhere" : "truncate"}`}>
              @{account.Username}
            </div>
          )}
          <CardStatusLine account={account} status={status} />
          {cardUsage && cardUsage.length > 0 ? <UsageLine userId={account.UserID} kinds={cardUsage} className="mt-0.5" /> : null}
          {description && (
            <Tooltip content={description} side="bottom">
              <div className="mt-0.5 text-[11px] leading-4 text-[var(--ink-muted)] truncate">{description}</div>
            </Tooltip>
          )}
        </div>
      </div>
    );
  }

  const visible = columns ?? new Set<AccountListColumn>(["game", "time", "lastPlayed"]);
  return (
    <div
      {...common}
      data-variant="row"
      className={`acct-row @container/row group/row theme-row-hover ${selected ? "theme-row-selected" : ""}`}
    >
      {/* Alça do arrasto. Na linha, o arrasto começa nela e na célula do nome; as
          outras células começam a seleção por caixa. */}
      <span {...dragHandleProps} className="acct-row-grip">
        <GripVertical size={13} strokeWidth={1.6} aria-hidden="true" />
      </span>
      {checkbox}
      <div data-row-marquee-surface="true" data-drag-source="true" className="flex items-center gap-3 min-w-0">
        <AccountAvatar
          account={account}
          size="row"
          tone={status.tone}
          ring={status.kind === "ingame"}
          mark={dotMark}
          badges={badges}
        />
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <div className={`acct-row-name ${nameOverflowClass}`}>{displayName}</div>
            {pinned ? <PinnedMark /> : null}
            {/* Foguete: aberto pelo MultiAlt (no card ele vai na linha de estado). */}
            <LaunchedMark account={account} />
          </div>
          {(showUsername || description) && (
            <div className="flex items-center gap-1.5 min-w-0 text-[12px] leading-4 text-[var(--ink-muted)]">
              {showUsername && <span className={nameOverflowClass}>@{account.Username}</span>}
              {description ? (
                <Tooltip content={description} side="bottom">
                  <span className="truncate">
                    {showUsername ? "· " : ""}
                    {description}
                  </span>
                </Tooltip>
              ) : null}
            </div>
          )}
        </div>
      </div>

      <div data-row-marquee-surface="true" className="min-w-0 flex items-center">
        {status.live ? (
          <span className="acct-status-cell min-w-0 w-full">
            <AccountLiveSegment userId={account.UserID} layout="column" />
          </span>
        ) : (
          <IdleStatusCell account={account} status={status} />
        )}
      </div>
      {visible.has("game") && (
        <div data-row-marquee-surface="true" className="min-w-0 flex items-center">
          <RowGame account={account} status={status} />
        </div>
      )}
      {visible.has("time") && (
        <div data-row-marquee-surface="true" className="acct-num justify-self-end">
          {status.kind === "ingame" && status.sinceMs !== null ? (
            <PlayTime sinceMs={status.sinceMs} />
          ) : (
            <span className="text-[var(--ink-dim)]">—</span>
          )}
        </div>
      )}
      {visible.has("robux") && (
        <div data-row-marquee-surface="true" className="acct-num justify-self-end">
          <RobuxCell account={account} />
        </div>
      )}
      {visible.has("lastPlayed") && (
        <div data-row-marquee-surface="true" className="text-[12.5px] text-[var(--ink-muted)] tabular-nums truncate">
          {lastUse}
        </div>
      )}
      {!visible.has("lastPlayed") && isJoining && <span className="sr-only">{lastUse}</span>}
      {(["cpu", "ram", "uptime"] as const).map((kind) =>
        visible.has(kind) ? (
          <div key={kind} data-row-marquee-surface="true" className="acct-num justify-self-end">
            <UsageCell userId={account.UserID} kind={kind} />
          </div>
        ) : null
      )}

      <div className="flex items-center justify-end gap-1 min-w-0">
        <PlayButton
          userId={account.UserID}
          displayName={displayName}
          shape="pill"
          className={`acct-row-play ${selected ? "is-on" : ""}`}
        />
        <span className="acct-row-arrows">
          <button
            type="button"
            onClick={(e) => moverPara(contaAcima, e)}
            disabled={!contaAcima}
            aria-label={t("Move up")}
            title={t("Move up")}
            className="acct-row-arrow"
          >
            <ChevronUp size={13} strokeWidth={2} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={(e) => moverPara(contaAbaixo, e)}
            disabled={!contaAbaixo}
            aria-label={t("Move down")}
            title={t("Move down")}
            className="acct-row-arrow"
          >
            <ChevronDown size={13} strokeWidth={2} aria-hidden="true" />
          </button>
        </span>
      </div>
    </div>
  );
});

/** Alfinete de "fixada no topo" (só visual: o launch segue a ordem da lista). */
function PinnedMark() {
  const t = useTr();
  return (
    <span role="img" aria-label={t("Pinned to top")} title={t("Pinned to top")} className="shrink-0 text-[var(--ink-muted)]">
      <Pin size={11} strokeWidth={2.2} aria-hidden="true" className="rotate-45" />
    </span>
  );
}

/**
 * O jogo da linha: o de agora (aceso) ou o último do histórico (apagado). O
 * último vale pelo raiz do jogo, o mesmo que o Play abre — o place do
 * histórico pode ser um sub-place de teleporte ("Life Sentence (New Player)").
 */
function RowGame({ account, status }: { account: Account; status: ReturnType<typeof useAccountStatus> }) {
  const last = useLastPlace(account.UserID);
  const current = status.live && status.placeId !== null;
  const lastRoot = useRootPlace(current ? null : (last?.placeId ?? null));
  return (
    <GameCell
      userId={account.UserID}
      placeId={current ? status.placeId : (lastRoot ?? last?.placeId ?? null)}
      current={current}
    />
  );
}

/** Robux da conta (coluna opcional). Nomes ocultos escondem o saldo também. */
function RobuxCell({ account }: { account: Account }): ReactNode {
  const store = useStore();
  const hasSession = account.HasCookie;
  const robux = useAccountRobux(account.UserID, hasSession);
  const icon = (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="acct-robux-icon">
      <path d="M8 1.6 13.6 4.8v6.4L8 14.4 2.4 11.2V4.8z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <rect x="6" y="6" width="4" height="4" rx="0.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
  if (!hasSession || robux === null) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[var(--ink-dim)]">
        {icon}—
      </span>
    );
  }
  if (robux === undefined) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[var(--ink-dim)]">
        {icon}
        <span className="acct-skeleton" />
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5">
      {icon}
      {store.hideUsernames ? "****" : robux.toLocaleString("en-US")}
    </span>
  );
}
