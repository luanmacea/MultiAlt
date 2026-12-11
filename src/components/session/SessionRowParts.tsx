// Peças da linha da lista "Em jogo" na Session › Simplificada (06/12/2026,
// redesenho a pedido do dono: cada conta uma linha, no desenho das linhas do
// relatório de uso da barra do topo, só que mais rica). As colunas são do
// index.css (`.sx-row`, um gabarito só para todas as linhas); aqui só o
// conteúdo de cada célula. Nenhuma leitura nova: tudo vem da store.
import { useId, type ReactNode } from "react";
import { Lock, User } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useTr } from "../../i18n/text";
import { useGameIdentity } from "../../hooks/useGameIdentity";
import { formatMemoryReading } from "../../utils/memoryLimit";
import { serverInfoParts } from "../../utils/serverUptime";
import { formatCpuPercent } from "../accounts/AccountUsage";
import { AccountAvatar } from "../accounts/AccountAvatar";
import { UsageBar } from "../layout/titlebar/usageCharts";
import { barFraction } from "../layout/titlebar/usageHistory";
import type { Account, ClientServer, CurrentSession, ProcessUsage } from "../../types";

/** Foto da conta (ou o boneco, para cliente sem conta na lista). */
export function RowAvatar({ account }: { account: Account | undefined }) {
  return (
    <span className="ud-avatar sx-avatar">
      {account ? (
        <AccountAvatar account={account} size="stack" />
      ) : (
        <span className="ud-avatar-none">
          <User size={12} strokeWidth={1.8} aria-hidden="true" />
        </span>
      )}
    </span>
  );
}

/**
 * Etiqueta curta do estado (07/12/2026, pedido do dono: a frase longa em
 * vermelho virou uma etiqueta). A frase inteira fica no tooltip (`title`) e,
 * para o leitor de tela, num texto escondido ligado por `aria-describedby`.
 * `attempt`: o número da tentativa da reconexão, ao lado do nome.
 */
export function RowTag({
  label,
  full,
  tone,
  icon,
  attempt = null,
  timer = false,
  testId,
}: {
  label: string;
  full: string;
  tone: "bad" | "warn" | "muted";
  icon?: ReactNode;
  attempt?: number | null;
  /** A frase tem contagem regressiva: `timer`, que o leitor não lê a cada segundo. */
  timer?: boolean;
  testId?: string;
}) {
  const id = useId();
  return (
    <span className="sx-tag" data-tone={tone} title={full} aria-describedby={id} data-testid={testId}>
      {icon}
      <span className="sx-tag-text">{label}</span>
      {attempt !== null ? (
        <span className="sx-tag-n" aria-hidden="true">
          {attempt}
        </span>
      ) : null}
      <span id={id} className="sr-only" role={timer ? "timer" : undefined}>
        {full}
      </span>
    </span>
  );
}

/**
 * O jogo da conta, só quando a linha está fora do grupo do jogo ("Needs
 * attention", "No game"): dentro do grupo o cabeçalho já diz o jogo e o
 * servidor, e a linha não repete (07/12/2026). O servidor fica no tooltip.
 * Sem sessão, um traço; dentro do grupo, a célula vazia.
 */
export function RowWhere({
  session,
  server,
  showGame,
}: {
  session: CurrentSession | undefined;
  server: ClientServer | null | undefined;
  showGame: boolean;
}) {
  const t = useTr();
  const identity = useGameIdentity(session && showGame ? session.placeId : null, session?.userId ?? null);
  if (!showGame) return null;
  if (!session) return <span className="sx-dim" aria-hidden="true">—</span>;
  const game = identity?.name ?? t("Place {{placeId}}", { placeId: session.placeId });
  const kind =
    session.privateServer === true ? t("Private server") : session.privateServer === false ? t("Public server") : null;
  const info = serverInfoParts(server, Date.now(), t);
  const full = [game, kind, ...info].filter(Boolean).join(" · ");
  return (
    <span className="sx-where" title={full} data-testid={`session-row-where-${session.userId}`}>
      {session.privateServer ? <Lock size={10} strokeWidth={1.75} aria-hidden="true" className="shrink-0" /> : null}
      <span className="sx-where-game">{game}</span>
    </span>
  );
}

/** CPU do cliente: a barra (largura fixa) contra o mais pesado da lista e, colado nela, o número. */
export function RowCpu({
  userId,
  usage,
  maxCpu,
  children,
}: {
  userId: number;
  usage: ProcessUsage | undefined;
  maxCpu: number;
  children?: React.ReactNode;
}) {
  const t = useTr();
  const language = useTranslation().i18n.language;
  const cpu = usage ? formatCpuPercent(usage.cpuPercent, language) : "—";
  return (
    <span className="ud-cell sx-meter" data-testid={`session-row-cpu-${userId}`} aria-label={`${t("CPU")} ${cpu}`}>
      <UsageBar tone="cpu" fraction={barFraction(usage?.cpuPercent ?? null, maxCpu)} />
      <span className="ud-value" data-testid={`session-row-usage-${userId}`}>
        {cpu}
      </span>
      {children}
    </span>
  );
}

/**
 * Escala da barra de RAM sem teto: a conta mais pesada, nunca menos de 2 GB —
 * contra a mais pesada pura, ela sempre enchia a barra e parecia no limite.
 */
export const RAM_BAR_FLOOR_MB = 2048;
export function ramBarReference(maxRamMb: number): number {
  return Math.max(RAM_BAR_FLOOR_MB, maxRamMb);
}

/** RAM sem teto de memória (cliente do site, ou sem a função): a barra contra `ramBarReference`. */
export function RowRam({ usage, maxRam }: { usage: ProcessUsage | undefined; maxRam: number }) {
  const t = useTr();
  const language = useTranslation().i18n.language;
  const ram = usage ? formatMemoryReading(usage.ramMb, language) : "—";
  return (
    <span className="ud-cell sx-meter" aria-label={`${t("RAM")} ${ram}`}>
      <UsageBar tone="ram" fraction={barFraction(usage?.ramMb ?? null, ramBarReference(maxRam))} />
      <span className="ud-value">{ram}</span>
    </span>
  );
}
