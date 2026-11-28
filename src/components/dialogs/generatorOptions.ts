import { useCallback, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/**
 * Pieces shared by the "New Accounts" dialog and Settings › Account Generator
 * (spec docs/gpl-rewrite/specs/B10-generator.md, D5): the choices both lists
 * offer, the BloxGen defaults and the "Test API key" call.
 */

export const GENERATOR_DEFAULT_PROVIDER = "bloxgen";
export const GENERATOR_DEFAULT_ENDPOINT = "https://core.bloxgen.net";
export const GENERATOR_DEFAULT_ACCOUNT_TYPE = "alt";
export const GENERATOR_DEFAULT_GROUP = "BloxGen";
export const GENERATOR_KEY_PLACEHOLDER = "BLOX-XXXXXXXXXXXXXXXX";
export const GENERATOR_MAX_DELAY_SECONDS = 3600;
export const GENERATOR_MAX_ACCOUNTS = 10000;

/** The providers the backend accepts (only BloxGen today). */
export const GENERATOR_PROVIDERS = [{ value: "bloxgen", label: "BloxGen" }];

/** BloxGen's account types; the value sent is the label itself. */
export const GENERATOR_ACCOUNT_TYPES = ["alt", "+30 days old", "+1 year old", "5+ years old", "dump"].map((type) => ({
  value: type,
  label: type,
}));

/** Outcome of the last key test: the balance, or the backend's error as it came. */
export type KeyTestOutcome = { ok: true; balance: number } | { ok: false; message: string };

/**
 * "Test API key": asks the backend for the balance behind a key. The previous
 * outcome is dropped as soon as a new test starts.
 */
export function useKeyTest() {
  const [testing, setTesting] = useState(false);
  const [outcome, setOutcome] = useState<KeyTestOutcome | null>(null);

  const run = useCallback(async (provider: string, endpoint: string, apiKey: string) => {
    setOutcome(null);
    setTesting(true);
    try {
      const balance = await invoke<number>("generator_test_key", { provider, endpoint, apiKey });
      setOutcome({ ok: true, balance });
    } catch (error) {
      setOutcome({ ok: false, message: String(error) });
    } finally {
      setTesting(false);
    }
  }, []);

  /** Shows a message in the outcome's place (the "An API key is required" of Start). */
  const fail = useCallback((message: string) => setOutcome({ ok: false, message }), []);

  return { testing, outcome, run, fail };
}

/** The balance with the four decimals the screens show. */
export function formatBalance(balance: number): string {
  return Number(balance).toFixed(4);
}
