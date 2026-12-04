import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useConfirm } from "../../hooks/usePrompt";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import { accountLabel } from "../../utils/accountName";
import { AccountPicker } from "../pages/avatars/AccountPicker";
import { Button } from "../ui/Button";

/**
 * "Copy this avatar to other accounts" (ideia 66; grátis nas duas builds desde 03/12/2026): o avatar que
 * esta conta veste agora vai para as contas marcadas, uma por vez, pelo mesmo
 * lote da página Avatars (`avatar_copy_to_accounts`). Cada conta veste o que
 * já tem e os itens oficiais gratuitos (resgatados de graça); **nada é
 * comprado** — peça paga que a conta não tem fica de fora.
 */

interface AvatarAccountResult {
  userId: number;
  status: "ok" | "skipped" | "failed";
  reason: string | null;
  claimed: number;
  missing: number;
}

interface AvatarBatchSnapshot {
  running: boolean;
  total: number;
  done: number;
  currentUserId: number | null;
  accounts: AvatarAccountResult[];
}

type Translate = ReturnType<typeof useTr>;

/** "3 copied, 1 failed · 4 items left out (not owned, not free)". */
export function copySummary(snapshot: AvatarBatchSnapshot, t: Translate): string {
  const ok = snapshot.accounts.filter((a) => a.status === "ok").length;
  const failed = snapshot.accounts.filter((a) => a.status === "failed").length;
  const skipped = snapshot.accounts.filter((a) => a.status === "skipped").length;
  const missing = snapshot.accounts.reduce((sum, a) => sum + a.missing, 0);
  const parts = [t("{{count}} copied", { count: ok })];
  if (failed) parts.push(t("{{count}} failed", { count: failed }));
  if (skipped) parts.push(t("{{count}} skipped", { count: skipped }));
  const head = parts.join(", ");
  return missing > 0 ? `${head} · ${t("{{count}} item(s) left out: not owned and not free", { count: missing })}` : head;
}

export function CopyAvatarSection({ sourceUserId }: { sourceUserId: number }) {
  const t = useTr();
  const store = useStore();
  const confirm = useConfirm();
  const targets = useMemo(() => store.accounts.filter((a) => a.UserID !== sourceUserId), [store.accounts, sourceUserId]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [snapshot, setSnapshot] = useState<AvatarBatchSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!busy) return;
    let unlisten: (() => void) | undefined;
    let alive = true;
    void listen<AvatarBatchSnapshot>("avatar-batch-state", (event) => {
      if (alive) setSnapshot(event.payload);
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [busy]);

  const count = targets.filter((a) => picked.has(a.UserID)).length;
  const sourceName = accountLabel(
    store.accounts.find((a) => a.UserID === sourceUserId),
    store
  );

  async function run() {
    if (count === 0 || busy) return;
    const ok = await confirm(
      t(
        "Copy what {{name}} is wearing to {{count}} account(s)? Each account wears the items it already owns and the free official items (claimed for free). Nothing is bought: a paid item the account doesn't own is left out.",
        { name: sourceName, count }
      )
    );
    if (!ok) return;
    setBusy(true);
    setError("");
    setSnapshot(null);
    try {
      const result = await invoke<AvatarBatchSnapshot>("avatar_copy_to_accounts", {
        sourceUserId,
        userIds: targets.filter((a) => picked.has(a.UserID)).map((a) => a.UserID),
      });
      setSnapshot(result);
      // A foto das contas que mudaram (sem apagar a antiga no meio).
      const changed = (result?.accounts ?? []).filter((a) => a.status === "ok").map((a) => a.userId);
      if (changed.length > 0) void store.refreshAvatarHeadshots?.(changed)?.catch?.(() => {});
    } catch (e) {
      setError(String(e));
    }
    setBusy(false);
  }

  return (
    <div className="dlg-stack">
      <p className="dlg-note">
        {t(
          "Copies what this account is wearing now to the accounts you pick. Only items each account owns, or free official items, are worn: nothing is bought."
        )}
      </p>
      <div className="au-copy-picker flex flex-col">
        <AccountPicker accounts={targets} avatarUrls={new Map()} picked={picked} onChange={setPicked} disabled={busy} />
      </div>
      <div className="dlg-inline">
        <Button variant="tinted" onClick={run} disabled={busy || count === 0}>
          {busy
            ? snapshot
              ? t("Copying {{done}}/{{total}}...", { done: snapshot.done, total: snapshot.total })
              : t("Copying...")
            : t("Copy to {{count}} account(s)", { count })}
        </Button>
        {busy && (
          <Button variant="ghost" onClick={() => void invoke("avatar_cancel_batch").catch(() => {})}>
            {t("Cancel")}
          </Button>
        )}
      </div>
      {error && <p className="dlg-error">{error}</p>}
      {snapshot && !busy && <p className="dlg-note" role="status">{copySummary(snapshot, t)}</p>}
    </div>
  );
}
