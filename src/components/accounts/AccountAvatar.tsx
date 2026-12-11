import type { CSSProperties, ReactNode } from "react";
import { Crown, User } from "lucide-react";
import { useStore } from "../../store";
import { isMainAccount, type Account } from "../../types";
import { useTr } from "../../i18n/text";
import { accountInitial, hideAccountAvatar } from "../../utils/accountName";
import type { AccountStatusTone } from "../../utils/accountStatus";
import { STATUS_COLORS, type StatusKind } from "./StatusBadge";
import { Tooltip } from "../ui/Tooltip";

/**
 * O avatar de uma conta na lista (card, linha e pilha do grupo fechado): o
 * headshot do Roblox num círculo; sem foto, a inicial num fundo de cor estável
 * por conta. Em jogo ganha o anel verde; o ponto no canto diz o estado.
 *
 * Desenho em index.css (`.acct-ph*`, `.acct-dot`).
 */

/** Fundo da inicial: tons escuros, um por conta (sempre o mesmo para a mesma conta). */
const INITIAL_TINTS = ["#2b3350", "#263a45", "#3a2f45", "#403331", "#33363f", "#3d3524", "#24393a", "#3b2b3a"];

export function initialTint(userId: number): string {
  return INITIAL_TINTS[Math.abs(Math.trunc(userId)) % INITIAL_TINTS.length];
}

const TONE_COLORS: Record<Exclude<AccountStatusTone, "none">, string> = {
  ingame: "var(--status-ingame)",
  online: "var(--status-online)",
  launching: "var(--status-launching)",
  humancheck: "var(--status-humancheck)",
  invalid: "var(--status-invalid)",
  studio: STATUS_COLORS.studio,
};

/** Uma marca da conta (sessão, moderação, verificação humana, parada há muito tempo). */
export interface AccountMark {
  kind: StatusKind;
  color: string;
  title: string;
}

export type AvatarSize = "card" | "row" | "stack" | "panel" | "hero";

const SIZE_CLASS: Record<AvatarSize, string> = {
  card: "acct-ph",
  row: "acct-ph acct-ph-row",
  stack: "acct-ph acct-ph-stack",
  /** Cabeçalho do painel da conta (SingleSelectSidebar). */
  panel: "acct-ph acct-ph-panel",
  /** Cabeçalho de perfil do Account Utilities. */
  hero: "acct-ph acct-ph-hero",
};

export function AccountAvatar({
  account,
  size,
  tone = "none",
  ring = false,
  mark = null,
  badges,
  zoomOnHover = false,
}: {
  account: Account;
  size: AvatarSize;
  /** Cor do ponto do estado; `none` = sem ponto (a não ser que haja `mark`). */
  tone?: AccountStatusTone;
  /** Anel verde de "em jogo". */
  ring?: boolean;
  /**
   * Quando não há estado ao vivo, o ponto mostra a marca mais importante da
   * conta, com nome para leitor de tela e tooltip (cor + texto, nunca só cor).
   */
  mark?: AccountMark | null;
  /** Selos extras no canto de cima (marcas além da do ponto). */
  badges?: ReactNode;
  zoomOnHover?: boolean;
}) {
  const store = useStore();
  const t = useTr();
  const avatarUrl = store.avatarUrls?.get(account.UserID);
  const hidden = hideAccountAvatar(store);

  let face: ReactNode;
  if (hidden) {
    face = <User aria-hidden="true" strokeWidth={1.5} className="acct-ph-icon" />;
  } else if (avatarUrl) {
    face = (
      <img
        src={avatarUrl}
        alt=""
        loading="lazy"
        draggable={false}
        className={`theme-avatar ${zoomOnHover ? "acct-ph-zoom" : ""}`}
      />
    );
  } else {
    face = <span aria-hidden="true">{accountInitial(account, store)}</span>;
  }

  const style = { "--ph-tint": avatarUrl && !hidden ? "var(--surface-raised)" : initialTint(account.UserID) } as CSSProperties;

  let dot: ReactNode = null;
  if (size !== "stack") {
    if (mark) {
      const hollow = mark.kind === "aged";
      dot = (
        <span className="acct-dot-slot">
          <Tooltip content={mark.title} side="bottom">
            <span
              role="img"
              aria-label={mark.title}
              data-status={mark.kind}
              data-hollow={hollow ? "true" : undefined}
              className="acct-dot"
              style={{ "--dot": mark.color } as CSSProperties}
            />
          </Tooltip>
        </span>
      );
    } else if (tone !== "none") {
      dot = (
        <span className="acct-dot-slot" aria-hidden="true">
          <span className="acct-dot" style={{ "--dot": TONE_COLORS[tone] } as CSSProperties} />
        </span>
      );
    }
  }

  return (
    <span className={SIZE_CLASS[size]} data-ring={ring ? "ingame" : undefined} style={style}>
      <span className="acct-ph-face">{face}</span>
      {dot}
      {badges}
      {/* Coroa da conta principal (`Fields.MainAccount`, no máximo uma). Na
          pilha do grupo fechado não cabe. */}
      {size !== "stack" && isMainAccount(account) ? (
        <span
          role="img"
          aria-label={t("Main account")}
          title={t("Main account")}
          data-testid={`main-account-crown-${account.UserID}`}
          className="absolute -top-1.5 -end-1 z-[2] grid place-items-center rounded-full bg-[var(--surface-raised)] p-[2px] text-amber-400 shadow-sm"
        >
          <Crown size={size === "row" ? 10 : 13} strokeWidth={2.4} aria-hidden="true" />
        </span>
      ) : null}
    </span>
  );
}

/** Pilha de avatares do grupo fechado (até `max`, o resto vira "+N"). */
export function AvatarStack({ accounts, max = 4 }: { accounts: Account[]; max?: number }) {
  const shown = accounts.slice(0, max);
  const rest = accounts.length - shown.length;
  if (shown.length === 0) return null;
  return (
    <span aria-hidden="true" className="acct-stack">
      {shown.map((account) => (
        <AccountAvatar key={account.UserID} account={account} size="stack" />
      ))}
      {rest > 0 && <span className="acct-stack-more">+{rest}</span>}
    </span>
  );
}
