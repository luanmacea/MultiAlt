/**
 * Avisos do dono (eventos, sorteios): a parte pura da faixa. Ver
 * docs/features/announcements.md. O backend (`get_announcements`) já entrega a
 * lista conferida; aqui fica a escolha do que mostrar.
 */

export interface Announcement {
  id: string;
  /** Idioma → texto. Sempre tem `en`. */
  text: Record<string, string>;
  url: string | null;
  /** Fim do aviso, em milissegundos Unix. */
  endsAt: number | null;
}

/** Ids dispensados (lista em JSON no `localStorage`, uma exceção prevista em docs/architecture.md). */
export const ANNOUNCEMENTS_DISMISSED_KEY = "multialt.announcementsDismissed";
/** Primeira consulta: um pouco depois da abertura, fora do caminho crítico. */
export const ANNOUNCEMENTS_FIRST_DELAY_MS = 8_000;
/** Depois da primeira, de 6 em 6 horas enquanto o app está aberto. */
export const ANNOUNCEMENTS_REFRESH_MS = 6 * 60 * 60 * 1000;
/**
 * Avisos só da chave deste PC (`get_key_notices`): chegam com a renovação da licença, de hora em hora, e não
 * custam rede para ler. A faixa olha de 10 em 10 minutos.
 */
export const KEY_NOTICES_POLL_MS = 10 * 60 * 1000;
/** Os da chave primeiro (são para esta pessoa), depois os de todos, sem repetir id. */
export function mergeAnnouncements(keyItems: readonly Announcement[], publicItems: readonly Announcement[]): Announcement[] {
  const seen = new Set(keyItems.map((a) => a.id));
  return [...keyItems, ...publicItems.filter((a) => !seen.has(a.id))];
}
/** Quantos ids dispensados ficam guardados (os mais novos). */
const DISMISSED_KEEP = 50;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readDismissedAnnouncements(): Set<string> {
  try {
    const raw = storage()?.getItem(ANNOUNCEMENTS_DISMISSED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

export function rememberDismissedAnnouncement(id: string): void {
  try {
    const ids = [...readDismissedAnnouncements().add(id)].slice(-DISMISSED_KEEP);
    storage()?.setItem(ANNOUNCEMENTS_DISMISSED_KEY, JSON.stringify(ids));
  } catch {
    // Sem armazenamento, o aviso volta na próxima abertura.
  }
}

/** O texto no idioma da tela (`pt-BR` → `pt`); idioma sem texto cai no inglês. */
export function announcementText(item: Announcement, language: string): string {
  const base = (language || "en").toLowerCase().split(/[-_]/)[0];
  return item.text[base] ?? item.text.en ?? "";
}

/** O aviso a mostrar: o mais novo que não acabou e não foi dispensado. */
export function pickAnnouncement(
  items: readonly Announcement[],
  nowMs: number,
  dismissed: ReadonlySet<string>,
): Announcement | null {
  return items.find((a) => !dismissed.has(a.id) && (a.endsAt === null || a.endsAt > nowMs)) ?? null;
}

// A tela de Settings avisa a faixa quando a pessoa liga ou desliga a opção.
const settingListeners = new Set<(enabled: boolean) => void>();

export function announceAnnouncementsSetting(enabled: boolean): void {
  settingListeners.forEach((listener) => listener(enabled));
}

export function onAnnouncementsSetting(listener: (enabled: boolean) => void): () => void {
  settingListeners.add(listener);
  return () => void settingListeners.delete(listener);
}
