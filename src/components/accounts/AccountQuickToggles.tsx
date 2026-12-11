import type { ReactNode } from "react";
import { Crown, Keyboard, MousePointer2, Pin, Repeat } from "lucide-react";
import { stopAutoClicker, useAutoClickerStatus } from "../afk-mode/autoClicker";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import { isMainAccount, type Account } from "../../types";
import { Tooltip } from "../ui/Tooltip";

/**
 * Liga/desliga rápido no cabeçalho do painel da conta (lote RAM+, onda 1):
 * Modo AFK e Auto Rejoin **desta** conta, mais conta principal e fixar no topo.
 *
 * As páginas do Modo AFK e do Auto Rejoin continuam donas da configuração
 * (tecla, intervalo, jogo): com o modo parado, o botão abre a página em vez de
 * inventar uma configuração. Com o modo rodando, o botão só põe ou tira esta
 * conta. Tirar do Auto Rejoin é o "Disconnect" do backend, que **nunca fecha**
 * o cliente; voltar uma conta desconectada exige reabrir o cliente, então isso
 * fica na página.
 *
 * Auto clicker (onda 10): ligado nesta conta, o botão para; senão abre a aba
 * Auto clicker do Modo AFK com esta conta (a aba é dona do ponto e do intervalo).
 */

type Toggle = {
  key: string;
  label: string;
  hint: string;
  on: boolean;
  disabled?: boolean;
  icon: ReactNode;
  run: () => void;
};

export function AccountQuickToggles({ account }: { account: Account }) {
  const store = useStore();
  const t = useTr();
  const userId = account.UserID;

  // ── Modo AFK ──
  const afk = store.afkStatus;
  const afkIds = afk?.accounts.map((a) => a.userId) ?? [];
  const inAfk = Boolean(afk?.active) && afkIds.includes(userId);
  const afkToggle: Toggle = {
    key: "afk",
    label: t("AFK"),
    on: inAfk,
    icon: <Keyboard size={14} strokeWidth={1.9} aria-hidden="true" />,
    hint: !afk?.active
      ? t("AFK mode is off. Click to open it with this account selected.")
      : inAfk
        ? t("This account is in AFK mode. Click to take it out (the others keep going).")
        : t("AFK mode is on. Click to add this account to it."),
    run: () => {
      if (!afk?.active) {
        store.openAfkMode({ tab: "clicks" });
        return;
      }
      const next = inAfk ? afkIds.filter((id) => id !== userId) : [...afkIds, userId];
      void store.setAfkAccounts(next).catch(() => {});
    },
  };

  // ── Auto Rejoin ──
  const bottingEnabled = store.settings?.General?.BottingEnabled === "true";
  const botting = store.bottingStatus;
  const entry = botting?.active ? botting.accounts.find((a) => a.userId === userId) : undefined;
  const rejoinOn = Boolean(entry && !entry.disconnected);
  const isRejoinMain = Boolean(entry?.isPlayer);
  let rejoinHint: string;
  let rejoinRun: () => void;
  if (!bottingEnabled) {
    rejoinHint = t("Auto Rejoin is off. Click to turn it on in Settings › Keep in game.");
    rejoinRun = () => {
      store.addToast(t("Auto Rejoin is off — enable it in Settings › Keep in game."));
      store.openSettingsSection("keep-in-game");
    };
  } else if (!botting?.active) {
    rejoinHint = t("Auto Rejoin is not running. Click to open it with this account selected.");
    rejoinRun = () => store.openBottingDialog();
  } else if (!entry) {
    rejoinHint = t("Auto Rejoin is running without this account. Click to add it (nothing is closed or reopened now).");
    rejoinRun = () => void store.addBottingAccounts([userId]).catch(() => {});
  } else if (entry.disconnected) {
    rejoinHint = t("Auto Rejoin stopped rejoining this account. Bringing it back reopens its client, so it is done on the Auto Rejoin page.");
    rejoinRun = () => store.openBottingDialog();
  } else if (isRejoinMain) {
    rejoinHint = t("This is a main account of the Auto Rejoin session: it stays in. Change it on the Auto Rejoin page.");
    rejoinRun = () => {};
  } else {
    rejoinHint = t("Auto Rejoin is rejoining this account. Click to stop rejoining it: its client stays open.");
    rejoinRun = () => void store.bottingAccountAction(userId, "disconnect").catch(() => {});
  }
  const rejoinToggle: Toggle = {
    key: "rejoin",
    label: t("Auto Rejoin"),
    on: rejoinOn,
    disabled: rejoinOn && isRejoinMain,
    icon: <Repeat size={14} strokeWidth={1.9} aria-hidden="true" />,
    hint: rejoinHint,
    run: rejoinRun,
  };

  // ── Auto clicker ──
  const clicker = useAutoClickerStatus();
  const clickerOn = Boolean(clicker?.running) && (clicker?.userIds ?? []).includes(userId);
  const clickerToggle: Toggle = {
    key: "autoclicker",
    label: t("Auto clicker"),
    on: clickerOn,
    icon: <MousePointer2 size={14} strokeWidth={1.9} aria-hidden="true" />,
    hint: clickerOn
      ? t("The auto clicker is clicking on this account. Click to stop it.")
      : t("Auto clicker is off. Click to open it with this account selected."),
    run: () => {
      if (clickerOn) {
        void stopAutoClicker().catch(() => {});
        return;
      }
      store.openAfkMode({ tab: "autoClicker", targetUserIds: [userId] });
    },
  };

  // ── Conta principal e fixar no topo ──
  const isMain = isMainAccount(account);
  const pinned = store.pinnedAccounts?.has(userId) ?? false;
  const mainToggle: Toggle = {
    key: "main",
    label: t("Main"),
    on: isMain,
    icon: <Crown size={14} strokeWidth={1.9} aria-hidden="true" />,
    hint: isMain
      ? t("This is your main account. Click to unset it.")
      : t("Make this your main account: a crown on its picture, and closing or restarting its client asks first."),
    run: () => void store.setMainAccount(isMain ? null : userId),
  };
  const pinToggle: Toggle = {
    key: "pin",
    label: t("Pin"),
    on: pinned,
    icon: <Pin size={14} strokeWidth={1.9} aria-hidden="true" className="rotate-45" />,
    hint: pinned
      ? t("Pinned to the top of its group. Click to unpin.")
      : t("Pin to the top of its group. Only the list changes: the launch order stays the same."),
    run: () => store.setAccountPinned(userId, !pinned),
  };

  const toggles = [afkToggle, rejoinToggle, clickerToggle, mainToggle, pinToggle];
  return (
    <div role="group" aria-label={t("Quick toggles for this account")} className="mt-2.5 flex flex-wrap items-center gap-1" data-testid="account-quick-toggles">
      {toggles.map((toggle) => (
        <Tooltip key={toggle.key} content={toggle.hint} side="bottom">
          <button
            type="button"
            data-testid={`account-toggle-${toggle.key}`}
            aria-pressed={toggle.on}
            aria-label={toggle.label}
            aria-disabled={toggle.disabled ? true : undefined}
            onClick={() => {
              if (!toggle.disabled) toggle.run();
            }}
            className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11.5px] font-semibold transition-colors ${
              toggle.on
                ? "border-[var(--accent-color)] bg-[var(--accent-color)]/15 text-[var(--ink)]"
                : "border-[var(--hairline-strong)] text-[var(--ink-muted)] hover:text-[var(--ink)]"
            } ${toggle.disabled ? "cursor-not-allowed opacity-70" : ""}`}
          >
            {toggle.icon}
            <span>{toggle.label}</span>
          </button>
        </Tooltip>
      ))}
    </div>
  );
}
