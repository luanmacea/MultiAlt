import { useState, useRef, useMemo, useEffect, useCallback } from "react";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { publishShowProTags, publishShowProTagsFrom } from "../pro/proTags";

/**
 * RAMSettings.ini as seen by a screen: the whole file loaded once, edits shown
 * at once and written to the backend in small batches (one `update_setting`
 * per key) shortly after the last change.
 */

type SettingsMap = Record<string, Record<string, string>>;

interface PendingWrite {
  section: string;
  key: string;
  value: string;
}

/** Quiet time after the last edit before the batch goes out. */
const SAVE_DELAY_MS = 160;
/** Retry delay when an edit arrives while a batch is still being written. */
const BUSY_RETRY_MS = 120;

/**
 * A barra lateral lê as settings da store, e esta tela grava por uma instância própria do hook: sem avisar, a store
 * ficaria com o valor velho (o ponto verde do Discord alerts seguia aceso depois de desligar). A store ouve este
 * evento e aplica os valores que o backend aceitou.
 */
function announceWritten(writes: PendingWrite[]) {
  if (writes.length === 0) return;
  window.dispatchEvent(new CustomEvent("ram-settings-written", { detail: { writes } }));
}

function announceSaved() {
  window.dispatchEvent(
    new CustomEvent("ram-action-status", {
      detail: { message: "Settings saved", tone: "success", timeoutMs: 2200 },
    })
  );
}

export function useSettings() {
  const [settings, setSettings] = useState<SettingsMap>({});
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  const queue = useRef(new Map<string, PendingWrite>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef<Promise<void> | null>(null);
  const alive = useRef(true);

  /** Writes everything queued, round after round, until nothing is left. */
  const writeQueued = useCallback(async (): Promise<boolean> => {
    let anyWritten = false;
    while (queue.current.size > 0) {
      const round = [...queue.current.values()];
      queue.current.clear();
      const results = await Promise.all(
        round.map((w) =>
          tauriInvoke("update_setting", { section: w.section, key: w.key, value: w.value }).then(
            () => true,
            () => false
          )
        )
      );
      if (results.some(Boolean)) anyWritten = true;
      announceWritten(round.filter((_, i) => results[i]));
    }
    return anyWritten;
  }, []);

  const saveNow = useCallback(async () => {
    const run = (async () => {
      const wrote = await writeQueued();
      if (!alive.current) return;
      setSaving(false);
      if (wrote) announceSaved();
    })();
    inFlight.current = run;
    try {
      await run;
    } finally {
      if (inFlight.current === run) inFlight.current = null;
    }
  }, [writeQueued]);

  const schedule = useCallback(
    (delay: number) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        if (inFlight.current) {
          schedule(BUSY_RETRY_MS);
          return;
        }
        void saveNow();
      }, delay);
    },
    [saveNow]
  );

  const load = useCallback(async () => {
    try {
      const all = await tauriInvoke<SettingsMap>("get_all_settings");
      if (!alive.current) return;
      // O que a pessoa mudou e ainda espera na fila continua valendo na tela:
      // reler o arquivo (ex.: `versions-changed`) não pode desfazer a edição.
      const merged: SettingsMap = { ...all };
      for (const w of queue.current.values()) merged[w.section] = { ...merged[w.section], [w.key]: w.value };
      setSettings(merged);
      publishShowProTagsFrom(merged);
      setLoaded(true);
    } catch {
      // Not loaded yet: the screen keeps showing its loading state.
    }
  }, []);

  const set = useCallback(
    async (section: string, key: string, value: string) => {
      setSettings((prev) => ({ ...prev, [section]: { ...prev[section], [key]: value } }));
      if (section === "General" && key === "ShowProTags") publishShowProTags(value);
      queue.current.set(`${section}\u0000${key}`, { section, key, value });
      setSaving(true);
      schedule(SAVE_DELAY_MS);
    },
    [schedule]
  );

  const setBool = useCallback(
    (section: string, key: string, value: boolean): void => {
      void set(section, key, value ? "true" : "false");
    },
    [set]
  );

  const setNumber = useCallback(
    (section: string, key: string, value: number): void => {
      void set(section, key, String(value));
    },
    [set]
  );

  /** Writes what is waiting right away (the reset does this before touching the file). */
  const flush = useCallback(async () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (inFlight.current) await inFlight.current;
    if (queue.current.size > 0) await saveNow();
  }, [saveNow]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      if (queue.current.size > 0) void writeQueued();
    };
  }, [writeQueued]);

  const get = useCallback(
    (section: string, key: string, fallback = "") => settings[section]?.[key] ?? fallback,
    [settings]
  );

  const getBool = useCallback((section: string, key: string) => get(section, key) === "true", [get]);

  const getNumber = useCallback(
    (section: string, key: string, fallback = 0) => {
      const parsed = parseFloat(get(section, key));
      return Number.isNaN(parsed) ? fallback : parsed;
    },
    [get]
  );

  return useMemo(
    () => ({ settings, loaded, saving, load, flush, get, getBool, getNumber, set, setBool, setNumber }),
    [settings, loaded, saving, load, flush, get, getBool, getNumber, set, setBool, setNumber]
  );
}

export type UseSettingsReturn = ReturnType<typeof useSettings>;
