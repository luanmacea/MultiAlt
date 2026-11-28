import { useTr } from "../../../i18n/text";
import { useStore } from "../../../store";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { useConfirm } from "../../../hooks/usePrompt";
import type { Account } from "../../../types";
import { DialogSection } from "../../ui/Dialog";
import { UtilButton } from "../../ui/UtilButton";
import { UtilInput } from "../../ui/UtilInput";
import { errorToastText } from "./helpers";

interface FoundUser {
  id: number;
  name: string;
}

interface BlockedUser {
  userId: number;
  name: string;
}

/**
 * A aba Social: mandar pedido de amizade ou bloquear alguém pelo nome de
 * usuário, e ver/desbloquear a lista de bloqueados da conta.
 */
export function SocialTab({ account }: { account: Account }) {
  const t = useTr();
  const store = useStore();
  const confirm = useConfirm();
  const userId = account.UserID;

  const [target, setTarget] = useState("");
  const [blocked, setBlocked] = useState<BlockedUser[] | null>(null);
  const [showBlocked, setShowBlocked] = useState(false);

  /** Acha o usuário pelo nome; sem achar, avisa e devolve `null` (nada mais acontece). */
  async function findTarget(): Promise<FoundUser | null> {
    const username = target.trim();
    if (!username) return null;
    try {
      const user = await invoke<FoundUser>("lookup_user", { username });
      if (!user || typeof user.id !== "number") throw new Error(t("Unknown"));
      return user;
    } catch (e) {
      store.addToast(t("No such user: {{error}}", { error: e instanceof Error ? e.message : String(e) }));
      return null;
    }
  }

  async function readBlocked(): Promise<BlockedUser[] | null> {
    try {
      const list = await invoke<BlockedUser[]>("get_blocked_users", { userId });
      return Array.isArray(list) ? list : [];
    } catch {
      store.addToast(t("Could not load the blocked list"));
      return null;
    }
  }

  async function addFriend() {
    const user = await findTarget();
    if (!user) return;
    try {
      await invoke("send_friend_request", { userId, targetUserId: user.id });
      store.addToast(t("{{name}} got your friend request", { name: user.name }));
    } catch (e) {
      store.addToast(errorToastText(e, t));
    }
  }

  async function block() {
    const user = await findTarget();
    if (!user) return;
    try {
      await invoke("block_user", { userId, targetUserId: user.id });
      store.addToast(t("Blocked {{name}}", { name: user.name }));
      // Com a lista aberta, ela passa a mostrar também quem acabou de ser bloqueado.
      if (showBlocked) setBlocked((await readBlocked()) ?? blocked);
    } catch (e) {
      store.addToast(errorToastText(e, t));
    }
  }

  async function toggleBlocked() {
    if (showBlocked) {
      setShowBlocked(false);
      return;
    }
    const list = await readBlocked();
    if (list === null) return;
    setBlocked(list);
    setShowBlocked(true);
  }

  async function unblock(entry: BlockedUser) {
    try {
      await invoke("unblock_user", { userId, targetUserId: entry.userId });
      setBlocked((list) => (list ?? []).filter((item) => item.userId !== entry.userId));
      store.addToast(t("Unblocked {{name}}", { name: entry.name }));
    } catch (e) {
      store.addToast(errorToastText(e, t));
    }
  }

  async function unblockAll() {
    const total = blocked?.length ?? 0;
    if (total === 0) return;
    if (!(await confirm(t("Unblock these {{count}} users?", { count: total }), true))) return;
    try {
      const done = await invoke<number>("unblock_all_users", { userId });
      setBlocked([]);
      store.addToast(t("{{count}} users unblocked", { count: typeof done === "number" ? done : total }));
    } catch (e) {
      store.addToast(errorToastText(e, t));
    }
  }

  return (
    <>
      <DialogSection title="Add or block">
        <div className="dlg-stack">
          <p className="dlg-note">{t("Sends from this account to the Roblox user you type.")}</p>
          <div className="au-narrow">
            <UtilInput value={target} onChange={setTarget} placeholder="Username" />
          </div>
          <div className="dlg-inline">
            <UtilButton onClick={addFriend}>Add Friend</UtilButton>
            <UtilButton variant="danger" onClick={block}>
              Block
            </UtilButton>
          </div>
        </div>
      </DialogSection>

      <DialogSection title="Blocked users">
        <div className="dlg-stack">
          <div className="dlg-inline">
            <UtilButton onClick={toggleBlocked}>{showBlocked ? "Hide blocked users" : "View blocked users"}</UtilButton>
            {showBlocked && blocked && blocked.length > 0 && (
              <UtilButton variant="danger" onClick={unblockAll}>
                {t("Unblock everyone ({{count}})", { count: blocked.length })}
              </UtilButton>
            )}
          </div>
          {showBlocked &&
            (blocked && blocked.length > 0 ? (
              <ul className="dlg-list au-list-tall" aria-label={t("Blocked Users")}>
                {blocked.map((entry) => (
                  <li key={entry.userId} className="dlg-list-item">
                    <span className="min-w-0 truncate">{entry.name}</span>
                    <UtilButton onClick={() => unblock(entry)}>Unblock</UtilButton>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="dlg-note">{t("Nobody is blocked")}</p>
            ))}
        </div>
      </DialogSection>
    </>
  );
}
