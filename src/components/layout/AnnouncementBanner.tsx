import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { Megaphone, X } from "lucide-react";
import { useTr } from "../../i18n/text";
import {
  ANNOUNCEMENTS_FIRST_DELAY_MS,
  ANNOUNCEMENTS_REFRESH_MS,
  KEY_NOTICES_POLL_MS,
  announcementText,
  mergeAnnouncements,
  onAnnouncementsSetting,
  pickAnnouncement,
  readDismissedAnnouncements,
  rememberDismissedAnnouncement,
  type Announcement,
} from "../../announcements";

/**
 * Faixa discreta com o aviso do dono (eventos, sorteios), no alto da página de
 * contas. É informação, não alerta: tom `info`, some com o X e não volta (o id
 * fica guardado). Ver docs/features/announcements.md.
 *
 * A primeira consulta sai um pouco depois da abertura e depois de 6 em 6 horas,
 * sempre fora do caminho de um launch; com `General.ShowAnnouncements` desligada
 * o comando nem é chamado. Falha de rede = nada na tela.
 *
 * Avisos só da chave deste PC (`get_key_notices`, dono, 28/11/2026) aparecem antes dos de todos. Eles chegam
 * com a renovação da licença; a faixa olha de 10 em 10 minutos (leitura local, sem rede).
 */
export function AnnouncementBanner({ visible }: { visible: boolean }) {
  const t = useTr();
  const { i18n } = useTranslation();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [items, setItems] = useState<Announcement[]>([]);
  const [keyItems, setKeyItems] = useState<Announcement[]>([]);
  const [dismissed, setDismissed] = useState(() => readDismissedAnnouncements());

  useEffect(() => {
    let alive = true;
    invoke<string | null>("get_setting", { section: "General", key: "ShowAnnouncements" })
      .then((value) => alive && setEnabled(String(value ?? "").trim().toLowerCase() !== "false"))
      .catch(() => alive && setEnabled(true));
    const off = onAnnouncementsSetting((on) => setEnabled(on));
    return () => {
      alive = false;
      off();
    };
  }, []);

  useEffect(() => {
    if (enabled !== true) {
      setItems([]);
      return;
    }
    let alive = true;
    const load = () => {
      invoke<Announcement[]>("get_announcements")
        .then((list) => alive && setItems(Array.isArray(list) ? list : []))
        .catch(() => undefined);
    };
    let every: ReturnType<typeof setInterval> | undefined;
    const first = setTimeout(() => {
      load();
      every = setInterval(load, ANNOUNCEMENTS_REFRESH_MS);
    }, ANNOUNCEMENTS_FIRST_DELAY_MS);
    return () => {
      alive = false;
      clearTimeout(first);
      if (every) clearInterval(every);
    };
  }, [enabled]);

  useEffect(() => {
    if (enabled !== true) {
      setKeyItems([]);
      return;
    }
    let alive = true;
    const load = () => {
      invoke<Announcement[]>("get_key_notices")
        .then((list) => alive && setKeyItems(Array.isArray(list) ? list : []))
        .catch(() => undefined);
    };
    let every: ReturnType<typeof setInterval> | undefined;
    const first = setTimeout(() => {
      load();
      every = setInterval(load, KEY_NOTICES_POLL_MS);
    }, ANNOUNCEMENTS_FIRST_DELAY_MS);
    return () => {
      alive = false;
      clearTimeout(first);
      if (every) clearInterval(every);
    };
  }, [enabled]);

  const current = enabled && visible ? pickAnnouncement(mergeAnnouncements(keyItems, items), Date.now(), dismissed) : null;
  if (!current) return null;

  const dismiss = () => {
    rememberDismissedAnnouncement(current.id);
    setDismissed(readDismissedAnnouncements());
  };

  return (
    <div className="app-banner items-center" data-tone="info" data-testid="announcement-banner" role="status">
      <Megaphone size={14} strokeWidth={1.9} className="app-banner-icon mt-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">{announcementText(current, i18n.language)}</span>
      {current.url ? (
        <button
          type="button"
          className="app-banner-action"
          onClick={() => void invoke("open_announcement_link", { url: current.url }).catch(() => undefined)}
        >
          {t("Open")}
        </button>
      ) : null}
      <button type="button" className="app-banner-dismiss" onClick={dismiss} aria-label={t("Dismiss")} title={t("Dismiss")}>
        <X size={14} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  );
}
