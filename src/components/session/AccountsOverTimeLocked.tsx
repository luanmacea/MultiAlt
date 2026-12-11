import { LockKeyhole } from "lucide-react";
import { useTr } from "../../i18n/text";
import { ProBadge } from "../../pro/ProBadge";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { Button } from "../ui/Button";

/** O degrau de mentira do desenho borrado: não é dado de ninguém, e o borrado não entra no Tab (`inert`). */
const FAKE_PATH = "M0 40 H20 V28 H46 V12 H78 V20 H110 V6 H150 V24 H190 V16 H220 V40";

/** O gráfico "Accounts over time" travado (`session_history`): título, selo e o convite, com o desenho borrado. */
export function AccountsOverTimeLocked() {
  const t = useTr();
  return (
    <section data-testid="accounts-over-time-locked" className="session-card mb-3">
      <div className="session-card-head">
        <h2 className="session-card-title inline-flex items-center gap-2">
          {t("Accounts over time")}
          <ProBadge feature="session_history" />
        </h2>
        <Button size="sm" variant="tinted" className="ms-auto" onClick={() => openUpgradeDialog("session_history")}>
          <LockKeyhole size={14} strokeWidth={1.8} aria-hidden="true" />
          {t("Unlock with PRO")}
        </Button>
      </div>
      <p className="session-card-text">{t("How many accounts were in game at each moment, from every session you played.")}</p>
      <div aria-hidden="true" inert>
        <svg viewBox="0 0 220 40" preserveAspectRatio="none" className="sh-locked-blur h-16 w-full">
          <path d={FAKE_PATH} fill="none" stroke="currentColor" strokeWidth="1.5" className="text-violet-300" />
        </svg>
      </div>
    </section>
  );
}
