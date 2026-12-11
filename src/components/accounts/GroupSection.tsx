import { useState, type CSSProperties, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight, ChevronUp, GripVertical, Lock, LockOpen, Pencil, SlidersHorizontal, X } from "lucide-react";
import { useStore } from "../../store";
import { groupLabel } from "../../types";
import { useTr } from "../../i18n/text";
import type { ParsedGroup } from "../../types";
import { useAccountListView } from "./accountListView";
import type { AccountListColumn } from "./accountListColumns";
import { AccountRow } from "./AccountRow";
import { canRenameGroup, useRenameGroup } from "../../hooks/useRenameGroup";
import { GROUP_COLORS_KEY, parseGroupColors, withGroupColor } from "../../utils/groupColors";
import { useListLiveSources } from "../../hooks/useAccountLiveState";
import { accountLiveState } from "../../utils/accountLiveState";
import { accountStatus, groupStatusCounts } from "../../utils/accountStatus";
import { AvatarStack } from "./AccountAvatar";
import { slotIndexIn } from "./accountDrag";
import { useAccountDragActions, useAccountDragPreview } from "./useAccountDrag";
import type { UsageKind } from "./AccountUsage";
import { GroupDefaultsDialog } from "./GroupDefaultsDialog";
/** Quantas folhas de vão a lista desenha para uma pilha de contas; o total vai no selo. */
const MAX_SLOT_LINES = 5;

/**
 * Um grupo da lista de contas. O cabeçalho é o de canal do Discord: seta,
 * nome em caixa alta, quantas contas e os números ao vivo (em jogo,
 * reconectando, verificação humana, banidas) — as mesmas fontes do card. Grupo
 * fechado mostra a pilha de avatares. Arrastar, setas de ordem, renomear e a
 * caixa do grupo (com seleção múltipla) aparecem no hover/foco.
 *
 * Arraste de contas (useAccountDrag): as levadas ficam montadas mas somem
 * (`dragHidden`), e o vão de encaixe entra onde elas cairiam. O cabeçalho de
 * um grupo fechado acende quando é o destino (soltar põe no fim dele).
 */
export function GroupSection({
  group,
  collapsed,
  onToggle,
  columns,
  cardUsage,
}: {
  group: ParsedGroup;
  collapsed: boolean;
  onToggle: () => void;
  /** Colunas opcionais da visão em lista. */
  columns?: ReadonlySet<AccountListColumn>;
  /** Na grade: as partes da linha de uso de cada card. */
  cardUsage?: readonly UsageKind[];
}) {
  const t = useTr();
  const store = useStore();
  const renameGroup = useRenameGroup();
  // Padrões do grupo (grátis): FPS, qualidade, limites e reconexão de todas as contas dele.
  const [editingDefaults, setEditingDefaults] = useState(false);
  const titleColor = parseGroupColors(store.settings?.General?.[GROUP_COLORS_KEY])[group.key.trim()];
  // Cabeçalho: não no grupo implícito "__all__", só com grupos ligados e se o tema não os esconder.
  const showHeader = group.key !== "__all__" && store.showGroups && store.theme?.show_headers !== false;
  const [listView] = useAccountListView();
  const cards = listView === "cards";
  const sources = useListLiveSources();
  const drag = useAccountDragActions();
  const preview = useAccountDragPreview();

  const groupIds = group.accounts.map((account) => account.UserID);
  /**
   * Trancado (`General.LockedGroups`, só tela): sem arrastar, renomear, mudar
   * de lugar ou remover contas pela lista. Launch, fila e a ida automática para
   * `moderadas` não passam por aqui.
   */
  const locked = store.lockedGroups?.has(group.key) ?? false;
  const pickedHere = groupIds.filter((id) => store.selectedIds.has(id)).length;
  const allSelected = groupIds.length > 0 && pickedHere === groupIds.length;
  const someSelected = pickedHere > 0;
  // A caixa do grupo só aparece com seleção múltipla.
  const multiMode = store.selectedIds.size > 1;

  function handleHeaderDragOver(e: React.DragEvent) {
    if (!store.groupDragState) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
  }

  /**
   * O cabeçalho recebe o arraste nativo do punho de grupo (reordenar grupos).
   * Conta não chega por aqui: o arraste de contas é por pointer events e decide
   * o destino sozinho (useAccountDrag). Sem grupo sendo arrastado, nada a fazer
   * — e o drop sobe até a lista (texto de cookie solto em cima do cabeçalho).
   */
  function handleHeaderDrop(e: React.DragEvent) {
    const arrastado = store.groupDragState?.groupKey;
    if (!arrastado) return;
    store.setGroupDragState(null);
    if (arrastado !== group.key) drag.animateLayout(() => void store.reorderGroups(arrastado, group.key));
    e.preventDefault();
    e.stopPropagation();
  }
  /**
   * Vizinhos deste grupo na ordem que está na tela. Arrastar depende de mouse
   * firme e de o navegador cooperar; as setas fazem o mesmo `reorderGroups`,
   * uma posição por clique, e são a única forma de reordenar por teclado.
   */
  const ordem = store.groups.filter((g) => g.key !== "__all__");
  const posicao = ordem.findIndex((g) => g.key === group.key);
  const acima = !locked && posicao > 0 ? ordem[posicao - 1] : null;
  const abaixo = !locked && posicao >= 0 && posicao < ordem.length - 1 ? ordem[posicao + 1] : null;

  function moverPara(alvo: { key: string } | null, e: React.MouseEvent) {
    // Sem isto o clique sobe para o cabeçalho e colapsa o grupo.
    e.stopPropagation();
    if (!alvo) return;
    drag.animateLayout(() => void store.reorderGroups(group.key, alvo.key));
  }


  function toggleGroupSelection() {
    const next = new Set(store.selectedIds);
    for (const id of groupIds) {
      if (allSelected) next.delete(id);
      else next.add(id);
    }
    store.setSelectedIds(next);
  }

  function handleGroupCheckbox(e: React.MouseEvent) {
    e.stopPropagation();
    toggleGroupSelection();
  }

  function handleGroupCheckboxKeyDown(e: React.KeyboardEvent) {
    if (["Enter", " "].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      toggleGroupSelection();
    }
  }

  const counts = groupStatusCounts(
    group.accounts.map((account) =>
      accountStatus(account, {
        live: accountLiveState(account.UserID, sources),
        presence: store.presenceByUserId.get(account.UserID) ?? 0,
        moderation: store.moderationByUserId?.get(account.UserID) ?? null,
      })
    )
  );
  const liveCounts = [
    { key: "ingame", n: counts.ingame, label: t("{{count}} in game", { count: counts.ingame }), color: "var(--status-ingame-ink)" },
    {
      key: "reconnecting",
      n: counts.reconnecting,
      label: t("{{count}} reconnecting", { count: counts.reconnecting }),
      color: "var(--status-launching-ink)",
    },
    {
      key: "humancheck",
      n: counts.humancheck,
      label: t("{{count}} human check", { count: counts.humancheck }),
      color: "var(--status-humancheck-ink)",
    },
    { key: "banned", n: counts.banned, label: t("{{count}} banned", { count: counts.banned }), color: "var(--status-invalid-ink)" },
  ].filter((entry) => entry.n > 0);

  const label = groupLabel(group.key, t);
  const hidden = showHeader && collapsed;

  // O arraste de contas em curso: quem está sendo levado, onde está o vão.
  const dropHot = preview?.target?.group === group.key ? (hidden ? "into" : "target") : undefined;
  const slotTarget = preview ? (preview.target ?? preview.origin) : null;
  const slotAt = slotTarget && slotTarget.group === group.key && !hidden ? slotIndexIn(group.accounts, slotTarget.beforeId) : -1;
  // Várias contas na mão: o vão mostra uma folha por conta (até 5), com o total.
  const carriedCount = preview?.carried.size ?? 1;
  const slotLines = Math.min(carriedCount, MAX_SLOT_LINES);
  const multi = carriedCount > 1;
  const slot =
    slotAt >= 0 && preview ? (
      <div
        key="__drop_slot__"
        data-drop-slot="true"
        data-flip-key="slot"
        data-cancel={preview.target === null ? "true" : undefined}
        data-count={multi ? carriedCount : undefined}
        aria-hidden="true"
        className={`acct-drop-slot ${cards ? "" : "is-row"} ${multi ? "is-multi" : ""}`}
        style={{
          ...(cards ? { minHeight: preview.slotHeight } : { height: preview.slotHeight * (multi ? slotLines : 1) }),
          ...(multi ? ({ "--layers": slotLines } as CSSProperties) : null),
        }}
      >
        {multi &&
          Array.from({ length: slotLines }, (_, i) => (
            <div key={i} className="acct-drop-slot-line" style={{ "--layer": i } as CSSProperties}>
              {i === 0 && <span className="acct-drop-slot-label">{t("{{count}} accounts", { count: carriedCount })}</span>}
            </div>
          ))}
      </div>
    ) : null;
  const items: ReactNode[] = [];
  group.accounts.forEach((account, index) => {
    if (index === slotAt) items.push(slot);
    items.push(
      <AccountRow
        key={account.UserID}
        account={account}
        variant={cards ? "card" : "row"}
        columns={cards ? undefined : columns}
        cardUsage={cards ? cardUsage : undefined}
        dragHidden={preview?.carried.has(account.UserID) ?? false}
      />
    );
  });
  if (slotAt === group.accounts.length) items.push(slot);

  return (
    <div
      role="group"
      aria-label={label}
      data-dnd-group={group.key}
      data-dnd-collapsed={hidden ? "true" : undefined}
      className={showHeader ? "mb-3" : "mb-1"}
    >
      {showHeader && (
        <div
          data-group-header="true"
          data-group-key={group.key}
          data-flip-key={`g:${group.key}`}
          data-drop-hot={dropHot}
          role="button"
          tabIndex={0}
          aria-expanded={collapsed ? false : true}
          className={`acct-group-head group/ghead ${store.groupDragState ? "is-drop-target" : ""}`}
          onClick={onToggle}
          onDragOver={handleHeaderDragOver}
          onDrop={handleHeaderDrop}
          onKeyDown={(e) => {
            if (["Enter", " "].includes(e.key)) {
              e.preventDefault();
              onToggle();
            }
          }}
        >
          {/* Punho do arrasto: começa aqui, e não no cabeçalho inteiro, porque o
              cabeçalho também colapsa o grupo e recebe drop de conta. */}
          <div
            draggable={!locked}
            aria-disabled={locked ? true : undefined}
            onDragStart={(e) => {
              if (locked) {
                e.preventDefault();
                return;
              }
              e.stopPropagation();
              if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", group.key);
              store.setGroupDragState({ groupKey: group.key });
            }}
            // Arrasto cancelado não pode deixar estado velho: o próximo drop de
            // conta acharia que ainda há um grupo sendo movido.
            onDragEnd={() => store.setGroupDragState(null)}
            onClick={(e) => e.stopPropagation()}
            className={`acct-group-grip ${locked ? "opacity-30 cursor-not-allowed" : ""}`}
            title={locked ? t("This group is locked") : t("Drag to reorder groups")}
          >
            <GripVertical size={13} strokeWidth={1.6} aria-hidden="true" />
          </div>

          <div
            className={`overflow-hidden shrink-0 transition-all duration-150 ease-out ${
              multiMode ? "w-[18px] opacity-100" : "w-0 opacity-0"
            }`}
          >
            <div
              role="checkbox"
              aria-checked={allSelected ? true : someSelected ? "mixed" : false}
              aria-label={t("Select every account in {{group}}", { group: label })}
              tabIndex={multiMode ? 0 : -1}
              className="acct-check"
              data-mixed={someSelected && !allSelected ? "true" : undefined}
              onClick={handleGroupCheckbox}
              onKeyDown={handleGroupCheckboxKeyDown}
            >
              {allSelected && <Check size={12} strokeWidth={3.2} aria-hidden="true" />}
              {someSelected && !allSelected && <span aria-hidden="true" className="acct-check-mixed" />}
            </div>
          </div>
          <ChevronRight
            size={14}
            strokeWidth={2.4}
            aria-hidden="true"
            className={`shrink-0 text-[var(--ink-muted)] transition-transform duration-200 ${collapsed ? "" : "rotate-90"}`}
          />
          <span className="acct-group-name">{label}</span>
          {locked ? (
            <span role="img" aria-label={t("Locked")} title={t("This group is locked")} className="shrink-0 text-[var(--ink-muted)]">
              <Lock size={11} strokeWidth={2.2} aria-hidden="true" />
            </span>
          ) : null}
          <span className="acct-group-count">{group.accounts.length}</span>
          {collapsed && <AvatarStack accounts={group.accounts} />}
          {liveCounts.map((entry) => (
            <span key={entry.key} className="acct-group-live" style={{ color: entry.color }}>
              {entry.label}
            </span>
          ))}
          <span aria-hidden="true" className="acct-group-rule" />

          {/* Renomear e setas: o caminho que não depende de arrastar. */}
          <span className="flex items-center gap-0.5 shrink-0">
            {/* Cor da barra de título das janelas do Roblox deste grupo (Windows 11;
                commands/title_color.rs). Vazio = o padrão do Windows. */}
            <label
              className="acct-group-tool relative cursor-pointer"
              title={t("Title bar color of this group's Roblox windows")}
              onClick={(e) => e.stopPropagation()}
            >
              <span
                aria-hidden="true"
                className="block h-3 w-3 rounded-full border border-[var(--ink-muted)]"
                style={titleColor ? { background: titleColor } : undefined}
              />
              <input
                type="color"
                value={titleColor ?? "#808080"}
                aria-label={t("Title bar color of this group's Roblox windows")}
                onChange={(e) => {
                  void store.updateSetting(
                    "General",
                    GROUP_COLORS_KEY,
                    withGroupColor(store.settings?.General?.[GROUP_COLORS_KEY], group.key, e.target.value)
                  );
                }}
                onKeyDown={(e) => e.stopPropagation()}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              />
            </label>
            {titleColor && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void store.updateSetting(
                    "General",
                    GROUP_COLORS_KEY,
                    withGroupColor(store.settings?.General?.[GROUP_COLORS_KEY], group.key, null)
                  );
                }}
                onKeyDown={(e) => e.stopPropagation()}
                aria-label={t("Remove the title bar color")}
                title={t("Remove the title bar color")}
                className="acct-group-tool"
              >
                <X size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
            {/* O `Default` (grupo implícito) não se renomeia, então não ganha o lápis. */}
            <button
              type="button"
              data-testid={`group-lock-${group.key}`}
              aria-pressed={locked}
              onClick={(e) => {
                e.stopPropagation();
                store.setGroupLocked(group.key, !locked);
              }}
              onKeyDown={(e) => e.stopPropagation()}
              aria-label={locked ? t("Unlock group") : t("Lock group")}
              title={
                locked
                  ? t("Unlock group")
                  : t("Lock group: no dragging, renaming or removing its accounts from the list. Launching is never blocked.")
              }
              className="acct-group-tool"
            >
              {locked ? <Lock size={12} strokeWidth={2} aria-hidden="true" /> : <LockOpen size={12} strokeWidth={2} aria-hidden="true" />}
            </button>
            <button
              type="button"
              data-testid={`group-defaults-${group.key}`}
              onClick={(e) => {
                e.stopPropagation();
                setEditingDefaults(true);
              }}
              onKeyDown={(e) => e.stopPropagation()}
              aria-label={t("Group defaults")}
              title={t("Group defaults: FPS, quality, limits and reconnect for every account in this group")}
              className="acct-group-tool"
            >
              <SlidersHorizontal size={12} strokeWidth={2} aria-hidden="true" />
            </button>
            {!locked && canRenameGroup(group.key) && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void renameGroup(group.key);
                }}
                onKeyDown={(e) => e.stopPropagation()}
                aria-label={t("Rename group")}
                title={t("Rename group")}
                className="acct-group-tool"
              >
                <Pencil size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={(e) => moverPara(acima, e)}
              onKeyDown={(e) => e.stopPropagation()}
              disabled={!acima}
              aria-label={t("Move group up")}
              title={t("Move group up")}
              className="acct-group-tool"
            >
              <ChevronUp size={14} strokeWidth={2} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={(e) => moverPara(abaixo, e)}
              onKeyDown={(e) => e.stopPropagation()}
              disabled={!abaixo}
              aria-label={t("Move group down")}
              title={t("Move group down")}
              className="acct-group-tool"
            >
              <ChevronDown size={14} strokeWidth={2} aria-hidden="true" />
            </button>
          </span>
        </div>
      )}
      {editingDefaults ? (
        <GroupDefaultsDialog group={group.key} open onClose={() => setEditingDefaults(false)} />
      ) : null}
      <div data-dnd-body="true" className={`transition-[opacity] duration-200 ${hidden ? "hidden" : ""}`}>
        {/* Grade: ~7 cards por linha a 1440 px, menos na janela pequena. */}
        {cards ? <div className="acct-grid">{items}</div> : items}
      </div>
    </div>
  );
}
