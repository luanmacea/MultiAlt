import { invoke } from "@tauri-apps/api/core";
import { useMemo } from "react";
import { useStore } from "../../store";
import { tr } from "../../i18n/text";

/**
 * Colunas opcionais da visão em lista (`General.AccountListColumns`, botão
 * "Columns" no cabeçalho da lista). Conta e estado estão sempre lá; o resto a
 * pessoa liga e desliga. Robux nasce desligado (pedido do dono: "Robux sempre
 * opcional") — mostrar pede uma leitura por conta ao Roblox.
 *
 * Gravado como lista separada por vírgula; `none` = todas desligadas (o INI
 * não distingue valor vazio de chave ausente).
 */
export type AccountListColumn = "game" | "time" | "robux" | "lastPlayed" | "cpu" | "ram" | "uptime";

/**
 * CPU, memória e tempo aberto do cliente (lote RAM+, onda 1): só leitura, os
 * números do medidor de processos (`usage` do `get_running_instances`, que a
 * tela já pede a cada 2,5 s — nenhuma leitura nova). Desligadas por padrão;
 * ligadas, a grade de cards também ganha a linha de uso.
 */
export const USAGE_COLUMNS: readonly AccountListColumn[] = ["cpu", "ram", "uptime"];

export const ACCOUNT_LIST_COLUMNS: readonly AccountListColumn[] = ["game", "time", "robux", "lastPlayed", ...USAGE_COLUMNS];
const DEFAULT_COLUMNS: readonly AccountListColumn[] = ["game", "time", "lastPlayed"];

export function parseAccountListColumns(raw: string | null | undefined): Set<AccountListColumn> {
  if (raw === undefined || raw === null || raw.trim() === "") return new Set(DEFAULT_COLUMNS);
  const wanted = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part): part is AccountListColumn => (ACCOUNT_LIST_COLUMNS as readonly string[]).includes(part));
  return new Set(wanted);
}

export function serializeAccountListColumns(columns: ReadonlySet<AccountListColumn>): string {
  const ordered = ACCOUNT_LIST_COLUMNS.filter((column) => columns.has(column));
  return ordered.length > 0 ? ordered.join(",") : "none";
}

/** Largura fixa (px) de cada coluna opcional; `game` é flexível (mínimo abaixo). */
const COLUMN_PX: Record<AccountListColumn, number> = {
  game: 150,
  time: 84,
  robux: 88,
  lastPlayed: 76,
  cpu: 58,
  ram: 76,
  uptime: 70,
};
/** Conta (18 alça + nome) + estado + coluna do botão, com folga mínima legível. */
const FIXED_PX = 18 + 170 + 130 + 142;
const COLUMN_GAP_PX = 14;
/** Folga horizontal da linha: margem de 24 de cada lado + padding de 12 + 22. */
const ROW_CHROME_PX = 48 + 34;
/** Ordem em que as colunas somem quando a lista aperta: as de uso, Robux (opcional), Last played, Time, e o Game por último. */
const DROP_ORDER: readonly AccountListColumn[] = ["uptime", "ram", "cpu", "robux", "lastPlayed", "time", "game"];

/**
 * Colunas que cabem na largura da lista (`clientWidth`, em px). A escolha da
 * pessoa não é mexida: isto só esconde por cima enquanto a janela está estreita
 * (mínimo do app: 750 px). Largura 0/desconhecida mostra tudo.
 */
export function fitAccountListColumns(
  wanted: ReadonlySet<AccountListColumn>,
  width: number,
): Set<AccountListColumn> {
  const fit = new Set(wanted);
  if (!(width > 0)) return fit;
  const need = () => {
    let total = FIXED_PX + ROW_CHROME_PX;
    for (const column of fit) total += COLUMN_PX[column];
    return total + COLUMN_GAP_PX * (3 + fit.size);
  };
  for (const column of DROP_ORDER) {
    if (need() <= width) break;
    fit.delete(column);
  }
  return fit;
}

export function useAccountListColumns(): [
  Set<AccountListColumn>,
  (column: AccountListColumn, visible: boolean) => void,
] {
  const store = useStore();
  const raw = store.settings?.General?.AccountListColumns;
  // O mesmo Set enquanto a setting não muda: as linhas são `memo` e um Set novo
  // a cada render as faria redesenhar todas (no arraste, a cada troca de destino).
  const columns = useMemo(() => parseAccountListColumns(raw), [raw]);
  const setVisible = (column: AccountListColumn, visible: boolean) => {
    const next = new Set(columns);
    if (visible) next.add(column);
    else next.delete(column);
    invoke("update_setting", { section: "General", key: "AccountListColumns", value: serializeAccountListColumns(next) })
      .then(() => store.reloadSettings())
      .catch((e) => store.addToast(tr("Could not save: {{error}}", { error: String(e) })));
  };
  return [columns, setVisible];
}
