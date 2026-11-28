import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { CalendarClock, X } from "lucide-react";
import { useTr } from "../../i18n/text";
import { localDayKey, refreshLicense } from "../../pro/license";
import { currentLicenseStatus, reloadLicenseStatus, useLicenseWatch } from "../../pro/licenseWatch";
import { loyaltyGrace, loyaltyGraceText } from "../../pro/loyaltyStreak";

/** Dia (local) em que a faixa foi dispensada: some até o dia seguinte. */
export const LOYALTY_NOTICE_DISMISSED_KEY = "multialt.loyaltyNoticeDismissedOn";

/** De quanto em quanto tempo a faixa relê o estado (local, sem rede) e o relógio. */
const TICK_MS = 60 * 1000;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function dismissedToday(nowMs: number): boolean {
  try {
    return storage()?.getItem(LOYALTY_NOTICE_DISMISSED_KEY) === localDayKey(nowMs);
  } catch {
    return false;
  }
}

/**
 * Faixa da fidelidade (montada nas duas builds; na PRO a key acabada leva à
 * tela da key, que tem o mesmo aviso, então na prática aparece na grátis): a
 * key guardada neste PC acabou há no máximo 3 dias, e renovar até o fim desse
 * prazo mantém a sequência do desconto de fidelidade da loja
 * (`src/pro/loyaltyStreak.ts`). Não tranca nada; dispensada, some até o dia
 * seguinte. Passados os 3 dias, some de vez.
 *
 * "Renew" abre a loja pelo `license_open_store` (o mesmo endereço do
 * `license_open_renew_page`, que só existe na build PRO). Ao voltar da loja,
 * pergunta ao servidor uma vez: quem renovou vê a faixa sumir.
 */
export function LoyaltyStreakBanner() {
  const t = useTr();
  const { i18n } = useTranslation();
  const status = useLicenseWatch();
  const [now, setNow] = useState(() => Date.now());
  const [dismissed, setDismissed] = useState(() => dismissedToday(Date.now()));
  const storeOpened = useRef(false);

  useEffect(() => {
    if (!currentLicenseStatus()) void reloadLicenseStatus();
    const id = window.setInterval(() => {
      const at = Date.now();
      setNow(at);
      setDismissed(dismissedToday(at));
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const onFocus = () => {
      if (!storeOpened.current) return;
      storeOpened.current = false;
      void refreshLicense()
        .catch(() => undefined)
        .then(() => reloadLicenseStatus());
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  const grace = loyaltyGrace(status, Math.floor(now / 1000));
  if (!grace || dismissed) return null;

  const dismiss = () => {
    try {
      storage()?.setItem(LOYALTY_NOTICE_DISMISSED_KEY, localDayKey(Date.now()));
    } catch {
      // Sem armazenamento, a faixa some só até a próxima abertura.
    }
    setDismissed(true);
  };

  return (
    <div className="app-banner items-center" data-tone="info" data-testid="loyalty-streak-notice" role="status">
      <CalendarClock size={14} strokeWidth={1.9} className="app-banner-icon mt-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">{loyaltyGraceText(grace, i18n.language, t)}</span>
      <button
        type="button"
        className="app-banner-action"
        onClick={() => {
          storeOpened.current = true;
          void invoke("license_open_store").catch(() => undefined);
        }}
      >
        {t("Renew")}
      </button>
      <button type="button" className="app-banner-dismiss" onClick={dismiss} aria-label={t("Dismiss")} title={t("Dismiss")}>
        <X size={14} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  );
}
