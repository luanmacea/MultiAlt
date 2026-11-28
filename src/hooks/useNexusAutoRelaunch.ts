import { useState, useEffect } from "react";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";

const NONE: ReadonlySet<string> = new Set();

/** Lowercase names of the Nexus accounts whose Auto Relaunch is on. */
function autoRelaunchNames(reply: unknown): ReadonlySet<string> {
  if (!Array.isArray(reply)) return NONE;
  const names = new Set<string>();
  for (const item of reply) {
    if (!item || typeof item !== "object") continue;
    const { username, auto_relaunch } = item as { username?: unknown; auto_relaunch?: unknown };
    if (auto_relaunch === true && typeof username === "string") names.add(username.toLowerCase());
  }
  return names;
}

/**
 * Which accounts the Nexus page has set to Auto Relaunch (lowercase
 * usernames). Read once per change of `enabled`/`refreshKey`; off → empty,
 * without asking the backend. A reply that arrives after the key changed is
 * dropped.
 */
export function useNexusAutoRelaunch(enabled: boolean, refreshKey = ""): ReadonlySet<string> {
  const [names, setNames] = useState<ReadonlySet<string>>(NONE);

  useEffect(() => {
    if (!enabled) {
      setNames(NONE);
      return;
    }
    let current = true;
    tauriInvoke<unknown>("get_nexus_accounts")
      .then((reply) => {
        if (current) setNames(autoRelaunchNames(reply));
      })
      .catch(() => {
        if (current) setNames(NONE);
      });
    return () => {
      current = false;
    };
  }, [enabled, refreshKey]);

  return enabled ? names : NONE;
}
