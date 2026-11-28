import { LockKeyhole } from "lucide-react";
import { useTr } from "../../i18n/text";
import { proFeature } from "../../pro/catalog";
import { ProBadge } from "../../pro/ProBadge";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { Button } from "../ui/Button";

/*
 * Os dados de mentira do desenho borrado. Vão mascarados como o valor PRO do
 * Easy setup (dígitos viram 0, letras viram x): mesmo que alguém tire o borrão,
 * não há número nem nome de verdade — a grátis nem pede o relatório ao backend.
 */
const STATS = [
  { label: "Drops", value: "00", sub: "00 xxxxxxxx xxxx xxxxx xxxxxxxx" },
  { label: "Accounts affected", value: "0 xx 00", sub: "00 xxxxxxxx xxxxxx" },
  { label: "Time in game", value: "00 x", sub: "xxx xxxxxxxx xxxxx xx" },
  { label: "Drops per hour in game", value: "0.0", sub: "0 xxxxx 0x 00x xx xxxx" },
] as const;

/** Motivo, largura da barra e a parte "junto com outras contas" (em %). */
const REASONS: ReadonlyArray<readonly [string, number, number]> = [
  ["xxxx xxxxxxxxxx", 100, 70],
  ["xxxxxx xxxxxxx xx xxxxxx", 64, 0],
  ["xxxx xxxxxxx xxxxxx xxxxxxxxx", 42, 30],
  ["xxxxxx xxx xxx", 26, 0],
  ["xxxxxx xxxxxxxx", 14, 0],
];

/** Barras da linha do tempo: [sozinha, junto], na escala de 0 a 6. */
const BARS: ReadonlyArray<readonly [number, number]> = [
  [0, 0], [1, 0], [0, 0], [0, 3], [0, 0], [1, 0], [0, 0], [0, 0], [2, 0], [0, 0], [0, 0], [1, 4],
  [0, 0], [0, 0], [1, 0], [0, 0], [0, 0], [0, 2], [1, 0], [0, 0], [0, 0], [2, 1], [0, 0], [1, 0],
  [0, 0], [0, 0], [0, 4], [0, 0],
];
const BAR_SCALE = 6;

const BURSTS = [
  ["xxx 00, 00:00", "0 xxxxxxxx", "xxxx xxxxxxxxxx"],
  ["xxx 00, 00:00", "0 xxxxxxxx", "xxxx xxxxxxxxxx"],
  ["xxx 00, 00:00", "0 xxxxxxxx", "xxxxxx xxxxxxx"],
] as const;

/** Linhas da tabela: quando, conta, motivo, código, jogo, tempo em jogo, depois. */
const ROWS = [
  ["00x xxx", "xxxxxxxxxx", "xxxx xxxxxxxxxx", "000", "xxxxxxx xxxxxxxx", "0x 00x", "xxxxxxxxxxx"],
  ["0x xxx", "xxxxxxx", "xxxxxx xxxxxxx xx xxxxxx", "—", "xxxxx xxxxxx", "00x", "xxxx xxxx"],
  ["0x xxx", "xxxxxxxxxxxx", "xxxx xxxxxxxxxx", "000", "xxxxxxx xxxxxxxx", "0x 00x", "xxxxxxxxxxx"],
  ["xxxxxxxxx", "xxxxxxxx", "xxxx xxxxxxx xxxxxx", "000", "xxxxx xxxxxx", "0x 00x", "xxxxxxxxxxx"],
  ["0 xxxx xxx", "xxxxxxxxxx", "xxxxxx xxx xxx", "000", "xxxxxxx xxxxxxxx", "00x", "xxxx xxxx"],
] as const;

const COLUMNS = [
  ["drop-col-when", "When"],
  ["drop-col-account", "Account"],
  ["drop-col-reason", "Reason"],
  ["drop-col-code", "Code"],
  ["drop-col-game", "Game"],
  ["drop-col-ingame", "In game"],
  ["drop-col-after", "After"],
] as const;

/**
 * O relatório de quedas travado (`drop_report`, PRO desde 14/11/2026): o mesmo
 * desenho do relatório — números, motivos, linha do tempo, cada queda e o
 * diagnóstico —, cada bloco borrado, com o caminho do upgrade em cima. Regra do
 * dono: função PRO nunca some, fica à vista e borrada (como o Easy setup). É o
 * que a build grátis mostra e o que a PRO mostra sem licença. Nada aqui é dado
 * de verdade, e o borrado não entra no Tab nem no leitor de tela (`inert`).
 */
export function DropReportLocked() {
  const t = useTr();
  const info = proFeature("drop_report");
  return (
    <div data-testid="drop-reasons" className="drop-report drop-report-locked">
      <header data-testid="drop-report-locked" className="drop-report-head drop-locked-head">
        <div className="min-w-0">
          <h2 className="drop-report-title drop-locked-title">
            {t(info.title)}
            <ProBadge feature="drop_report" />
          </h2>
          <p className="drop-locked-intro">{t(info.description)}</p>
        </div>
        <Button variant="tinted" data-testid="drop-report-unlock" onClick={() => openUpgradeDialog("drop_report")}>
          <LockKeyhole size={14} strokeWidth={1.8} aria-hidden="true" />
          {t("Unlock with PRO")}
        </Button>
      </header>

      <div data-testid="drop-report-preview" className="drop-locked-preview" aria-hidden="true" inert>
        <dl className="drop-stats">
          {STATS.map((stat) => (
            <div key={stat.label} className="drop-stat">
              <dt className="drop-stat-label">{t(stat.label)}</dt>
              <dd className="drop-stat-value tabular-nums drop-locked-blur">{stat.value}</dd>
              <dd className="drop-stat-sub drop-locked-blur">{stat.sub}</dd>
            </div>
          ))}
        </dl>

        <div className="drop-report-grid">
          <section className="session-card drop-card">
            <div className="drop-card-head">
              <h3 className="drop-card-title">{t("Top reasons")}</h3>
              <Legend />
            </div>
            <ol className="drop-rank drop-locked-blur">
              {REASONS.map(([label, width, together]) => (
                <li key={label} className="drop-rank-item">
                  <div className="drop-rank-row">
                    <span className="drop-rank-label">
                      <span className="truncate">{label}</span>
                    </span>
                    <span className="drop-rank-track">
                      <span className="drop-rank-fill" style={{ width: `${width}%` }}>
                        {together > 0 && <span className="drop-rank-together" style={{ width: `${together}%` }} />}
                      </span>
                    </span>
                    <span className="drop-rank-num tabular-nums">
                      <span className="drop-rank-count">00</span>
                      <span className="drop-rank-share">00%</span>
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          </section>

          <section className="session-card drop-card">
            <div className="drop-card-head">
              <h3 className="drop-card-title">{t("When they dropped")}</h3>
              <Legend />
            </div>
            <div className="drop-hist drop-locked-blur">
              <div className="drop-hist-plot">
                <span className="drop-hist-grid" style={{ bottom: "50%" }} />
                <div className="drop-hist-bars">
                  {BARS.map(([alone, together], index) => (
                    <span key={index} className="drop-hist-col">
                      {alone + together > 0 && (
                        <span className="drop-hist-stack" style={{ height: `${((alone + together) / BAR_SCALE) * 100}%` }}>
                          {alone > 0 && <span className="drop-hist-alone" style={{ flexGrow: alone }} />}
                          {together > 0 && <span className="drop-hist-together" style={{ flexGrow: together }} />}
                        </span>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            </div>
            <div className="drop-bursts-block">
              <h4 className="drop-subtitle">{t("Dropped together")}</h4>
              <ul className="drop-bursts drop-locked-blur">
                {BURSTS.map(([when, count, reason], index) => (
                  <li key={index} className="drop-burst">
                    <span className="drop-burst-when tabular-nums">{when}</span>
                    <span className="drop-burst-count tabular-nums">{count}</span>
                    <span className="drop-burst-reason">{reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        </div>

        <section className="drop-table-block">
          <div className="drop-table-head">
            <h3 className="drop-card-title">{t("Each drop")}</h3>
          </div>
          <table className="drop-table drop-locked-table">
            <thead>
              <tr>
                {COLUMNS.map(([className, label]) => (
                  <th key={className} scope="col" className={className}>
                    {t(label)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row, index) => (
                <tr key={index} className="drop-table-row">
                  {row.map((cell, column) => (
                    <td key={COLUMNS[column][0]} className={COLUMNS[column][0]}>
                      <span className="drop-locked-cell">{cell}</span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="session-card drop-card drop-diagnosis">
          <h3 className="drop-card-title">{t("Diagnosis")}</h3>
          {/* Frases de exemplo (as de sempre), não conclusões de verdade. */}
          <div className="drop-locked-blur mt-2" data-example="">
            <p className="text-[13px] font-semibold text-[var(--ink)]">{t("Your connection dropped, not MultiAlt")}</p>
            <p className="text-[12px] theme-muted">{t("8 of 9 connection drops hit all your accounts in the same minute.")}</p>
            <p className="mt-2 text-[13px] font-semibold text-[var(--ink)]">{t("Drops come after a similar time in game")}</p>
            <p className="text-[12px] theme-muted">{t("6 of 7 drops happened after about 3h 00m in game.")}</p>
          </div>
        </section>
      </div>
    </div>
  );
}

function Legend() {
  const t = useTr();
  return (
    <p className="drop-legend">
      <span className="drop-legend-item">
        <span className="drop-swatch drop-swatch-together" />
        {t("With other accounts")}
      </span>
      <span className="drop-legend-item">
        <span className="drop-swatch drop-swatch-alone" />
        {t("Alone")}
      </span>
    </p>
  );
}
