import { getUpdaterSkipVersionKey, type UpdaterFeatureChannel, type UpdaterReleaseChannel } from "./updaterChannels";

/**
 * "Skip This Version": a versão pulada fica no `localStorage`, por par de
 * canais (a chave é a de `getUpdaterSkipVersionKey`, que quem já usa o app tem
 * gravada). A checagem automática do store não abre a janela para ela, e a
 * faixa de atualização some na hora (decisão do dono, D2 da spec B12).
 */
export type SkippableUpdate = { version: string; releaseChannel: UpdaterReleaseChannel; featureChannel: UpdaterFeatureChannel };

const listeners = new Set<() => void>();

const keyOf = (update: SkippableUpdate) => getUpdaterSkipVersionKey(update.releaseChannel, update.featureChannel);

export function isUpdateVersionSkipped(update: SkippableUpdate): boolean {
  try {
    return localStorage.getItem(keyOf(update)) === update.version;
  } catch {
    return false;
  }
}

export function skipUpdateVersion(update: SkippableUpdate): void {
  try {
    localStorage.setItem(keyOf(update), update.version);
  } catch {
    // Armazenamento recusado: a janela fecha do mesmo jeito.
  }
  for (const listener of listeners) listener();
}

/** Avisa quem mostra a faixa quando uma versão é pulada. */
export function onUpdateVersionSkipped(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
