import { useMemo } from "react";
import { useStore } from "../../store";
import { type UseSettingsReturn } from "../../hooks/useSettings";

/**
 * O pedaço do `useSettings` que as seções de janela usam. A página Window
 * management lê e grava pela store (`store.settings` + `store.updateSetting`),
 * como o cartão da grade já fazia: o que uma página grava a outra vê na hora,
 * sem depender de recarregar.
 */
export type SettingsAccess = Pick<UseSettingsReturn, "get" | "getBool" | "getNumber" | "set" | "setBool" | "setNumber">;

export function useStoreSettingsAccess(): SettingsAccess {
  const store = useStore();
  const settings = store.settings;
  const updateSetting = store.updateSetting;
  return useMemo(() => {
    const get = (section: string, key: string, fallback = ""): string => settings?.[section]?.[key] ?? fallback;
    const set = async (section: string, key: string, value: string) => {
      await updateSetting(section, key, value);
    };
    return {
      get,
      getBool: (section: string, key: string) => get(section, key) === "true",
      getNumber: (section: string, key: string, fallback = 0) => {
        const n = parseFloat(get(section, key));
        return Number.isNaN(n) ? fallback : n;
      },
      set,
      setBool: (section: string, key: string, value: boolean) => void set(section, key, value ? "true" : "false"),
      setNumber: (section: string, key: string, value: number) => void set(section, key, String(value)),
    };
  }, [settings, updateSetting]);
}
