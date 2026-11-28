import { useState, useEffect } from "react";
import { Server, User } from "lucide-react";
import { tr, useTr } from "../../i18n/text";
import { useJoinOnlineWarning } from "../../hooks/useJoinOnlineWarning"; // asks before joining an online account
import { usePrompt } from "../../hooks/usePrompt";
import { invoke } from "@tauri-apps/api/core";
import { useModalClose } from "../../hooks/useModalClose"; // keeps the dialog mounted while it fades out
import { useStore } from "../../store";
import { accountLabel, hideAccountAvatar } from "../../utils/accountName";
import { isLaunchAlreadyActiveError, launchErrorText } from "../../utils/robloxErrors";
import { Dialog } from "../ui/Dialog";
import { TabBar } from "./TabBar";
import { ServersTab } from "./ServersTab";
import { GamesTab } from "./GamesTab";
import { FavoritesTab } from "./FavoritesTab";
import { RecentTab } from "./RecentTab";
import { loadFavorites, recordRecentGame, updateFavorites, type GameEntry, type TabId } from "./types";

/**
 * The Server List dialog: browse the public servers of a place, pick a game
 * (Games, Favorites, Recent) and join with the one selected account.
 *
 * The dialog works on **one** account (the store only has `selectedAccount`
 * with exactly one selection). The Choose Game screen is where several
 * accounts launch together.
 */
export function ServerListDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const store = useStore();
  const t = useTr();
  const confirmJoin = useJoinOnlineWarning();
  const prompt = usePrompt();
  const { closing, visible, handleClose } = useModalClose(open, onClose);

  const [tab, setTab] = useState<TabId>("servers");
  const [place, setPlace] = useState(store.placeId);
  const [openSignal, setOpenSignal] = useState(0);
  const [prefill, setPrefill] = useState<{ jobId: string; nonce: number }>({ jobId: "", nonce: 0 });

  const account = store.selectedAccount;
  const userId = account?.UserID || null;
  const general = store.settings?.General;
  const maxRecent = parseInt(general?.MaxRecentGames || "8", 10) || 8;
  const maxRecentJobs = parseInt(general?.MaxRecentJobs || "12", 10) || 12;

  // Opening the dialog, or the app changing its place while it is open, brings
  // the dialog back to the store's place and reloads the list.
  useEffect(() => {
    if (!open) return;
    setPlace(store.placeId);
    setOpenSignal((n) => n + 1);
  }, [open, store.placeId]);

  if (!visible) return null;

  function goToPlace(placeId: number) {
    const text = String(placeId);
    setPlace(text);
    store.setPlaceId(text);
  }

  function fillJobId(jobId: string) {
    setPrefill((prev) => ({ jobId, nonce: prev.nonce + 1 }));
  }

  function selectGame(placeId: number, name?: string, iconUrl?: string | null, privateServer?: string) {
    goToPlace(placeId);
    fillJobId(privateServer || "");
    setTab("servers");
    void recordRecentGame(placeId, userId, maxRecent, { name, iconUrl }).catch(() => {});
  }

  function selectRecentJob(placeId: number | null, raw: string) {
    if (placeId) goToPlace(placeId);
    fillJobId(raw);
    setTab("servers");
  }

  function browseServers(placeId: number) {
    goToPlace(placeId);
    fillJobId("");
    setTab("servers");
  }

  function openBotting(placeId: number) {
    store.setPlaceId(String(placeId));
    store.openBottingDialog(String(placeId));
  }

  function openScripts(placeId: number) {
    store.setPlaceId(String(placeId));
    store.setServerListOpen(false);
    store.setScriptsOpen(true);
  }

  async function joinGame(placeId: number) {
    if (userId === null) {
      store.addToast(t("Pick an account first"));
      return;
    }
    if (!(await confirmJoin([userId]))) return;
    try {
      // A public server of the game: every launch field spelled out, nothing from the store.
      const publicJoin = { placeId, userId, jobId: "", linkCode: "", joinVip: false, followUser: false };
      await invoke("launch_roblox", { ...publicJoin, shuffleJob: false, launchData: "" });
      store.addToast(t("Launching game..."));
    } catch (e) {
      store.addToast(
        isLaunchAlreadyActiveError(e)
          ? t("Another launch is still running")
          : tr("Joining failed: {{error}}", { error: launchErrorText(e, t) })
      );
    }
  }

  async function addFavorite(game: GameEntry) {
    if (loadFavorites().some((f) => f.placeId === game.placeId)) {
      store.addToast(t("This is already a favorite"));
      return;
    }
    const typed = await prompt(t("Favorite name:"), game.name);
    if (!typed || !typed.trim()) return;
    const name = typed.trim();
    const saved = updateFavorites((list) =>
      list.some((f) => f.placeId === game.placeId)
        ? list
        : [...list, { placeId: game.placeId, name, iconUrl: game.iconUrl, addedAt: Date.now() }]
    );
    if (!saved) return;
    store.addToast(t("Now in your favorites"));
  }

  /**
   * Joins a row or the typed target. Place and Job ID go to the store's join
   * **explicitly**: reading them back from the store right after setting them
   * could still see the previous game's values (the "wrong VIP" class of bug).
   */
  async function joinServer(jobId: string) {
    store.setJobId(jobId);
    store.setPlaceId(place);
    const selectedCount = store.selectedAccounts.length;
    if (userId === null) {
      if (selectedCount === 0) {
        store.addToast(t("Pick an account first"));
      } else {
        store.addToast(
          tr(
            "Place and Job ID are filled in. Select one account to join from here, or use Choose Game to launch several."
          ),
          "info"
        );
      }
      return;
    }
    if (!(await confirmJoin([userId]))) return;
    void store.joinServer(userId, { placeId: place, jobId });
  }

  const avatar = userId !== null ? store.avatarUrls?.get(userId) : undefined;
  const subtitle = account ? (
    <span className="sl-account">
      {avatar && !hideAccountAvatar(store) ? (
        <img src={avatar} alt="" className="sl-account-avatar" />
      ) : (
        <span className="sl-account-avatar" aria-hidden="true">
          <User size={11} strokeWidth={2} />
        </span>
      )}
      <span className="truncate">{accountLabel(account, store)}</span>
    </span>
  ) : null;

  return (
    <Dialog
      title={t("Server List")}
      icon={<Server size={16} strokeWidth={1.8} />}
      subtitle={subtitle}
      toolbar={<TabBar activeTab={tab} onTabChange={setTab} />}
      onClose={handleClose}
      closing={closing}
      size="2xl"
      testId="server-list-dialog"
      className="h-[min(700px,var(--modal-max-h))] flex flex-col"
      bodyClassName="sl-body flex-1 min-h-0 flex flex-col"
    >
      {tab === "servers" && (
        <ServersTab
          placeId={place}
          setPlaceId={(id) => {
            setPlace(id);
            store.setPlaceId(id);
          }}
          onJoinServer={(jobId) => void joinServer(jobId)}
          addToast={store.addToast}
          userId={userId}
          refreshOnOpenSignal={openSignal}
          prefillJobId={prefill.jobId}
          prefillNonce={prefill.nonce}
          accountName={(id) => {
            const owner = store.accounts.find((a) => a.UserID === id);
            return owner ? accountLabel(owner, store) : null;
          }}
        />
      )}
      {tab === "games" && (
        <GamesTab
          onSelectGame={(placeId, name, iconUrl) => selectGame(placeId, name, iconUrl)}
          onJoinGame={(placeId) => void joinGame(placeId)}
          addToast={store.addToast}
          onAddFavorite={(game) => void addFavorite(game)}
          onBrowseServers={browseServers}
          onBotting={openBotting}
          onScripts={openScripts}
        />
      )}
      {tab === "favorites" && (
        <FavoritesTab
          onSelectGame={(placeId, privateServer) => selectGame(placeId, undefined, undefined, privateServer)}
          addToast={store.addToast}
          onBrowseServers={browseServers}
          onBotting={openBotting}
          onScripts={openScripts}
        />
      )}
      {tab === "recent" && (
        <RecentTab
          onSelectGame={(placeId, name, iconUrl) => selectGame(placeId, name, iconUrl)}
          onJoinGame={(placeId) => void joinGame(placeId)}
          maxRecent={maxRecent}
          userId={userId}
          onBrowseServers={browseServers}
          onAddFavorite={(game) => void addFavorite(game)}
          onBotting={openBotting}
          onScripts={openScripts}
          onSelectJob={selectRecentJob}
          maxRecentJobs={maxRecentJobs}
          addToast={store.addToast}
        />
      )}
    </Dialog>
  );
}
