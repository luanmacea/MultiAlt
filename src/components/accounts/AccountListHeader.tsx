import { Fragment, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Columns3 } from "lucide-react";
import { useTr } from "../../i18n/text";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { ACCOUNT_LIST_COLUMNS, USAGE_COLUMNS, type AccountListColumn } from "./accountListColumns";

/**
 * Colunas da visão em lista, na mesma grade das linhas (`--acct-cols`, ver
 * `accountListTemplate`). Conta e Status ficam sempre; as outras saem e
 * voltam pelo botão "Columns" (`General.AccountListColumns`).
 */

const COLUMN_LABEL: Record<AccountListColumn, string> = {
  game: "Game",
  time: "Time in game",
  robux: "Robux",
  lastPlayed: "Last played",
  cpu: "CPU",
  ram: "Memory",
  uptime: "Open for",
};

/** `grid-template-columns` das linhas e do cabeçalho, com as colunas ligadas. */
export function accountListTemplate(columns: ReadonlySet<AccountListColumn>): string {
  const parts = ["18px", "minmax(0,1.75fr)", "minmax(0,1.3fr)"];
  if (columns.has("game")) parts.push("minmax(0,1.25fr)");
  if (columns.has("time")) parts.push("84px");
  if (columns.has("robux")) parts.push("88px");
  if (columns.has("lastPlayed")) parts.push("76px");
  if (columns.has("cpu")) parts.push("58px");
  if (columns.has("ram")) parts.push("76px");
  if (columns.has("uptime")) parts.push("70px");
  parts.push("142px");
  return parts.join(" ");
}

export function AccountListHeader({
  columns,
  chosen = columns,
  onToggleColumn,
}: {
  /** As colunas que cabem agora (a grade). */
  columns: ReadonlySet<AccountListColumn>;
  /** As que a pessoa ligou (o menu); com a janela estreita algumas ficam escondidas. */
  chosen?: ReadonlySet<AccountListColumn>;
  onToggleColumn: (column: AccountListColumn, visible: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const t = useTr();
  const wrapRef = useRef<HTMLDivElement>(null);

  useEscapeStack(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    <div role="presentation" className="acct-cols">
      <span />
      <span>{t("Account")}</span>
      <span>{t("Status")}</span>
      {columns.has("game") && <span>{t("Game")}</span>}
      {columns.has("time") && <span className="justify-self-end">{t("Time in game")}</span>}
      {columns.has("robux") && <span className="justify-self-end">{t("Robux")}</span>}
      {columns.has("lastPlayed") && <span>{t("Last played")}</span>}
      {columns.has("cpu") && <span className="justify-self-end">{t("CPU")}</span>}
      {columns.has("ram") && <span className="justify-self-end">{t("Memory")}</span>}
      {columns.has("uptime") && <span className="justify-self-end">{t("Open for")}</span>}
      <div ref={wrapRef} className="relative justify-self-end">
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="acct-cols-btn"
          data-testid="account-columns"
        >
          <Columns3 size={14} strokeWidth={1.9} aria-hidden="true" />
          {t("Columns")}
          <ChevronDown
            size={13}
            strokeWidth={2}
            aria-hidden="true"
            className={`transition-transform duration-150 ${open ? "rotate-180" : ""}`}
          />
        </button>
        {open && (
          <div role="menu" aria-label={t("Columns")} className="ui-popover absolute end-0 top-full mt-1.5 w-52 z-40 p-1.5 animate-scale-in">
            <div className="ui-menu-heading">{t("Show columns")}</div>
            {ACCOUNT_LIST_COLUMNS.map((column) => {
              const on = chosen.has(column);
              return (
                <Fragment key={column}>
                {column === USAGE_COLUMNS[0] && (
                  <>
                    <div role="separator" className="ui-menu-sep" />
                    <div className="ui-menu-heading">{t("Open client")}</div>
                  </>
                )}
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={on}
                  onClick={() => onToggleColumn(column, !on)}
                  className="ui-menu-item"
                >
                  <span aria-hidden="true" className={`acct-check ${on ? "is-checked" : ""}`}>
                    {on && <Check size={12} strokeWidth={3.2} />}
                  </span>
                  {t(COLUMN_LABEL[column])}
                </button>
                </Fragment>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
