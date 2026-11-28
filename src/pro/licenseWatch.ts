import { useSyncExternalStore } from "react";
import { getLicenseStatus, type LicenseStatus } from "./license";

/**
 * O último estado da licença que a tela conhece, para quem mostra o tempo que
 * falta (aviso de renovação, linha em Settings, tela de fim da key). Quem fala
 * com o backend publica aqui (`publishLicenseStatus`) — ativar uma key na
 * página Plans, por exemplo, atualiza tudo de uma vez.
 */
let current: LicenseStatus | null = null;
const listeners = new Set<() => void>();

function isStatus(value: unknown): value is LicenseStatus {
  return !!value && typeof value === "object" && typeof (value as LicenseStatus).state === "string";
}

export function publishLicenseStatus(next: unknown) {
  current = isStatus(next) ? next : null;
  for (const listener of listeners) listener();
}

/** Lê o estado no backend (sem rede) e publica. Erro vira "não sei". */
export async function reloadLicenseStatus(): Promise<LicenseStatus | null> {
  try {
    publishLicenseStatus(await getLicenseStatus());
  } catch {
    publishLicenseStatus(null);
  }
  return current;
}

export function currentLicenseStatus(): LicenseStatus | null {
  return current;
}

export function useLicenseWatch(): LicenseStatus | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
