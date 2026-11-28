import { useEffect, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { accountLabel } from "../../utils/accountName";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

interface AccountFieldsDialogProps {
  open: boolean;
  onClose: () => void;
}

/** Uma linha da tela (o `id` só existe para o React). */
interface FieldRow {
  id: number;
  key: string;
  value: string;
}

/** As linhas como vão para o arquivo: chave aparada, sem chave vazia, a última repetida vence. */
function fieldsOf(rows: FieldRow[]): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (key) fields[key] = row.value;
  }
  return fields;
}

/** Mesmo conteúdo, independente da ordem. */
function sameFields(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.prototype.hasOwnProperty.call(b, k) && b[k] === a[k]);
}

/**
 * Os campos livres (`Fields`) da conta selecionada. Grava quando algo mudou:
 * Enter no valor, ao sair de uma caixa, ao remover uma linha e ao fechar.
 *
 * Só mexe em `Fields`: o objeto vai inteiro para `updateAccount`, mas o
 * backend tira cookie, senha e histórico do que está guardado.
 */
export function AccountFieldsDialog({ open, onClose }: AccountFieldsDialogProps) {
  const t = useTr();
  const store = useStore();
  const account = store.selectedAccount;

  const [rows, setRows] = useState<FieldRow[]>([]);
  const [flash, setFlash] = useState(false);
  const nextId = useRef(0);
  const lastSaved = useRef<Record<string, string>>({});
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Ao abrir (ou trocar de conta) a tela começa do que está guardado.
  useEffect(() => {
    if (!open || !account) return;
    const initial = Object.entries(account.Fields ?? {}).map(([key, value]) => ({
      id: nextId.current++,
      key,
      value: value ?? "",
    }));
    setRows(initial);
    lastSaved.current = fieldsOf(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, account?.UserID]);

  useEffect(
    () => () => {
      if (flashTimer.current) clearTimeout(flashTimer.current);
    },
    []
  );

  function save(current: FieldRow[]) {
    if (!account) return;
    const fields = fieldsOf(current);
    if (sameFields(fields, lastSaved.current)) return;
    lastSaved.current = fields;
    void store.updateAccount({ ...account, Fields: fields });
    setFlash(true);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(false), 300);
  }

  function close() {
    save(rows);
    onClose();
  }

  useEscapeStack(open && !!account, close);

  if (!open || !account) return null;

  const edit = (id: number, patch: Partial<FieldRow>) =>
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  const remove = (id: number) => {
    const next = rows.filter((row) => row.id !== id);
    setRows(next);
    save(next);
  };

  // Linha nova vazia (decisão DF9): fechar logo em seguida não grava nada.
  const add = () => setRows((current) => [...current, { id: nextId.current++, key: "", value: "" }]);

  const name = accountLabel(account, store);

  return (
    <Dialog
      title={t("{{name}}: fields", { name })}
      titleTone={flash ? "ok" : undefined}
      onClose={close}
      size="md"
      headerActions={
        <Button size="sm" variant="ghost" iconOnly onClick={add} title={t("Add field")} aria-label={t("Add field")}>
          <Plus size={14} strokeWidth={2} />
        </Button>
      }
    >
      {rows.length === 0 ? (
        <p className="text-[12.5px] text-[var(--ink-muted)]">{t("No fields yet. Use + to create one.")}</p>
      ) : (
        <div className="grid gap-2">
          {rows.map((row) => (
            <div key={row.id} className="flex items-center gap-2">
              <input
                className="ui-field min-w-0 flex-1"
                aria-label={t("Key")}
                placeholder={t("Key")}
                value={row.key}
                onChange={(e) => edit(row.id, { key: e.target.value })}
                onBlur={() => save(rows)}
              />
              <input
                className="ui-field min-w-0 flex-[2]"
                aria-label={t("Value")}
                placeholder={t("Value")}
                value={row.value}
                onChange={(e) => edit(row.id, { value: e.target.value })}
                onBlur={() => save(rows)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") save(rows);
                }}
              />
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                onClick={() => remove(row.id)}
                title={t("Remove field")}
                aria-label={t("Remove field")}
              >
                <Trash2 size={14} strokeWidth={2} />
              </Button>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}
