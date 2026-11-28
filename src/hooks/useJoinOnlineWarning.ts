import { useCallback } from "react";
import { tr } from "../i18n/text";
import { useConfirmWithOptOut } from "./usePrompt";
import { invoke } from "@tauri-apps/api/core";
import { accountLabel } from "../utils/accountName";
import { IS_PRO_BUILD } from "../pro/edition";
import { useStore } from "../store";

/**
 * Asks before a join that would land on an account that is already online.
 *
 * Joining with an account that already has a Roblox session open (in a game,
 * in Studio, or just on the website) can kick that session out. The check
 * reads presence (`get_presence`), lists the accounts at risk by name, and lets
 * the person continue, cancel, or turn the warning off for good
 * (`General.WarnOnOnlineJoin = "false"`).
 *
 * It never blocks a join by itself: when presence cannot be read the join goes
 * through, unless the app already knows from its own tracking that one of the
 * accounts is playing (`knownInGame`).
 *
 * The phrases below are catalog keys written as plain string literals with
 * `{{placeholders}}` — the key extractor skips template literals, and a phrase
 * built with one would never be translated.
 */

/** How many user ids one `get_presence` call takes. */
const PRESENCE_BATCH = 100;
/** How many "name (state)" items the several-accounts question spells out. */
const NAMED_IN_LIST = 4;

/** Presence type → catalog key of its label. */
export function presenceLabelKey(type: number): string {
  if (type === 3) return "In Studio";
  if (type === 2) return "In Game";
  if (type === 1) return "Online";
  return "Offline";
}

/**
 * The Webview tab (PRO) keeps its account signed in on roblox.com, which Roblox
 * reports as "Online". That is not a game session, so it is not a reason to
 * warn: drops the website presence (type 1) of those ids. Mutates `presence`.
 */
export function dropWebviewPresence(presence: Map<number, number>, webviewIds: number[]): void {
  for (const id of webviewIds) {
    if (presence.get(id) === 1) presence.delete(id);
  }
}

type PresenceRow = {
  userId?: number;
  user_id?: number;
  userPresenceType?: number;
  user_presence_type?: number;
};

/** Presence of every id, in batches; throws when a batch fails. */
async function fetchPresence(ids: number[]): Promise<Map<number, number>> {
  const presence = new Map<number, number>();
  for (let start = 0; start < ids.length; start += PRESENCE_BATCH) {
    const batch = ids.slice(start, start + PRESENCE_BATCH);
    const rows = await invoke<PresenceRow[] | null>("get_presence", { userIds: batch });
    for (const row of rows ?? []) {
      const id = row.userId ?? row.user_id;
      if (typeof id !== "number") continue;
      presence.set(id, row.userPresenceType ?? row.user_presence_type ?? 0);
    }
  }
  return presence;
}

export function useJoinOnlineWarning() {
  const askWithOptOut = useConfirmWithOptOut();
  const store = useStore();
  // One function per screen; it reads the settings and accounts current at call time.
  return useCallback(
    async (userIds: number[], knownInGame: number[] = []): Promise<boolean> => {
      if (userIds.length === 0) return true;
      if (store.settings?.General?.WarnOnOnlineJoin === "false") return true;

      const ids = [...new Set(userIds)];
      let presence: Map<number, number>;
      try {
        presence = await fetchPresence(ids);
      } catch {
        // Presence is down: only what the app itself knows can still warn.
        if (knownInGame.length === 0) return true;
        presence = new Map();
      }

      for (const id of knownInGame) {
        if (ids.includes(id) && (presence.get(id) ?? 0) < 2) presence.set(id, 2);
      }

      if (IS_PRO_BUILD && ids.some((id) => presence.get(id) === 1)) {
        let webviewIds: number[] = [];
        try {
          webviewIds = (await invoke<number[] | null>("roblox_web_site_presence")) ?? [];
        } catch {
          webviewIds = [];
        }
        dropWebviewPresence(presence, webviewIds);
      }

      const atRisk = ids
        .map((id) => ({ id, type: presence.get(id) ?? 0 }))
        .filter((entry) => entry.type >= 1)
        .map((entry) => {
          const account = store.accounts.find((a) => a.UserID === entry.id);
          return {
            name: accountLabel(account, store, tr("User {{id}}", { id: entry.id })),
            state: tr(presenceLabelKey(entry.type)),
          };
        });
      if (atRisk.length === 0) return true;

      let message: string;
      if (atRisk.length === 1) {
        message = tr(
          "{{name}} is currently {{state}}. Joining can disconnect its existing Roblox session. Continue anyway?",
          { name: atRisk[0].name, state: atRisk[0].state }
        );
      } else {
        let list = atRisk
          .slice(0, NAMED_IN_LIST)
          .map((entry) => entry.name + " (" + entry.state + ")")
          .join(", ");
        if (atRisk.length > NAMED_IN_LIST) {
          list = tr("{{list}} and {{n}} more", { list, n: atRisk.length - NAMED_IN_LIST });
        }
        message = tr(
          "{{count}} selected accounts are already online: {{list}}. Joining can disconnect their existing Roblox sessions. Continue anyway?",
          { count: atRisk.length, list }
        );
      }

      // The labels go as catalog keys; the dialog translates them.
      const labels = { optOutLabel: "Don't show this warning again", confirmLabel: "Join Anyway", cancelLabel: "Cancel" };
      const answer = await askWithOptOut(message, labels);

      if (answer.confirmed && answer.dontShowAgain) {
        try {
          await invoke("update_setting", { section: "General", key: "WarnOnOnlineJoin", value: "false" });
        } catch {
          // The warning stays on; the join still goes ahead.
        }
        try {
          await store.reloadSettings();
        } catch {
          // Settings reload is best effort.
        }
        store.addToast("Online-join warning disabled", "info");
      }
      return answer.confirmed;
    },
    [store, askWithOptOut]
  );
}
