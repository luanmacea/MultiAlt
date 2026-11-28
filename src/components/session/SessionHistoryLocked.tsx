import { Gamepad2, LockKeyhole, Users } from "lucide-react";
import { useTr } from "../../i18n/text";
import { proFeature } from "../../pro/catalog";
import { ProBadge } from "../../pro/ProBadge";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { Button } from "../ui/Button";

/*
 * Linhas de mentira do histórico borrado: jogo, quando, contas e duração. Vão
 * mascaradas como o valor PRO do Easy setup (dígitos viram 0, letras viram x),
 * então não há jogo, data nem conta de verdade nem no HTML.
 */
const ROWS: ReadonlyArray<readonly [string, string, string, string]> = [
  ["xxxxxxx xxxxxxxxx", "xxxxxxxxx, 00:00", "0", "0x 00x"],
  ["xxxxx xxxxxx", "xxxxxxxxx, 00:00", "00", "00x"],
  ["xxxxxxxxx xxxx xxxxxxxxx", "x xxxx xxx", "0", "0x 00x"],
  ["xxxxxxx xxxxxxxxx", "x xxxx xxx", "0", "00x"],
];

/**
 * O histórico de sessões travado (`session_history`): embaixo da última sessão
 * — que a grátis vê de verdade —, a lista inteira no mesmo desenho das linhas
 * da PRO, borrada, com o caminho do upgrade por cima (pedido do dono,
 * 14/11/2026: "ele vê o que está perdendo sem ter acesso", como o Easy setup).
 * `older` é quantas sessões gravadas ficam escondidas (o backend manda o
 * total; nunca os dados delas). O borrado não entra no Tab nem no leitor de
 * tela (`inert`).
 */
export function SessionHistoryLocked({ older }: { older: number }) {
  const t = useTr();
  const info = proFeature("session_history");
  const title =
    older === 1
      ? t("1 older session saved")
      : older > 1
        ? t("{{count}} older sessions saved", { count: older })
        : t(info.title);
  return (
    <div data-testid="session-history-locked" className="sh-locked">
      <ul data-testid="session-history-preview" className="sh-locked-rows" aria-hidden="true" inert>
        {ROWS.map(([game, when, accounts, duration], index) => (
          <li key={index} className="session-history-row">
            <div className="flex min-w-0 items-center gap-2.5 px-3 py-2 pe-11">
              <span className="sh-locked-icon shrink-0 w-7 h-7 rounded-md bg-[var(--panel-soft)] flex items-center justify-center theme-muted">
                <Gamepad2 size={14} strokeWidth={1.6} />
              </span>
              <span className="sh-locked-blur min-w-0 flex-1">
                <span className="block truncate text-[13px] font-semibold text-[var(--ink)]">{game}</span>
                <span className="block truncate text-[12px] theme-muted tabular-nums">{when}</span>
              </span>
              <span className="sh-locked-blur shrink-0 inline-flex items-center gap-1 text-[12px] theme-muted tabular-nums">
                <Users size={12} strokeWidth={1.75} />
                {accounts}
              </span>
              <span className="sh-locked-blur w-[64px] shrink-0 text-end text-[12.5px] font-semibold text-[var(--ink)] tabular-nums">
                {duration}
              </span>
            </div>
          </li>
        ))}
      </ul>
      <div className="sh-locked-overlay">
        <div className="sh-locked-card">
          <div className="min-w-0 flex-1">
            <p className="sh-locked-title">
              {title}
              <ProBadge feature="session_history" />
            </p>
            <p className="sh-locked-text">{t(info.description)}</p>
          </div>
          <Button variant="tinted" size="sm" data-testid="session-history-unlock" onClick={() => openUpgradeDialog("session_history")}>
            <LockKeyhole size={13} strokeWidth={1.8} aria-hidden="true" />
            {t("Unlock with PRO")}
          </Button>
        </div>
      </div>
    </div>
  );
}
