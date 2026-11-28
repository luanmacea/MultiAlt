import { invoke } from "@tauri-apps/api/core";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { FileCheck2, Gavel, Globe, LayoutList, Server, Users, Wrench } from "lucide-react";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import { MAX_ALIAS_LENGTH, type Account } from "../../types";
import { accountLabel } from "../../utils/accountName";
import { moderationBadge, moderationLabel } from "../../utils/moderation";
import { canAcceptByApi, termsLabel } from "../../utils/terms";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProLockedRow } from "../../pro/ProLockedRow";
import { usePrompt } from "../../hooks/usePrompt";
import { ClientHealthNote, WrongAccountNote } from "../session/ClientHealthNote";
import { Select } from "../ui/Select";
import type { VersionEntry } from "../settings/versions/versionsShared";
import { AccountAvatar } from "./AccountAvatar";
import { useConfirm } from "../../hooks/usePrompt";
import { AccountHistory } from "./AccountHistory";
import { AccountPanelResizeHandle, useAccountPanelWidth } from "./AccountPanelResizeHandle";
import { PanelCheckRow } from "./PanelCheckRow";
import { SidebarSection } from "./SidebarSection";
import { StatusBadge, STATUS_COLORS } from "./StatusBadge";

// Na build PRO o relatório da conta e as exceções de launch chegam sob demanda;
// na grátis a constante é `false` e o código delas nem entra no pacote.
const AccountReportCard = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.AccountReportCard })))
  : null;
const AccountLaunchOverrides = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.AccountLaunchOverrides })))
  : null;

const PRESENCE_TEXT = ["Offline", "Online", "In Game", "In Studio"] as const;

function presenceText(presence: number): string {
  if (presence === 3) return PRESENCE_TEXT[3];
  if (presence >= 2) return PRESENCE_TEXT[2];
  return presence === 1 ? PRESENCE_TEXT[1] : PRESENCE_TEXT[0];
}

function presenceColor(presence: number): string {
  if (presence === 3) return STATUS_COLORS.studio;
  if (presence >= 2) return STATUS_COLORS.ingame;
  return presence === 1 ? STATUS_COLORS.online : "var(--ink-dim)";
}

function versionOptionLabel(entry: VersionEntry): string {
  if (entry.userLabel) return entry.userLabel;
  if (entry.displayVersion) return `${entry.channel} · ${entry.displayVersion}`;
  return `${entry.channel} · ${entry.versionHash.slice(8, 16)}`;
}

/** As builds instaladas, relidas quando uma instalação termina. */
function useInstalledVersions(reloadKey: number): VersionEntry[] {
  const [list, setList] = useState<VersionEntry[]>([]);
  const [bump, setBump] = useState(0);

  useEffect(() => {
    let alive = true;
    invoke<VersionEntry[]>("versions_list_installed")
      .then((entries) => {
        if (alive) setList(Array.isArray(entries) ? entries : []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [reloadKey, bump]);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let alive = true;
    try {
      listen<{ stage?: string }>("version-install-progress", (event) => {
        if (event.payload?.stage === "ready") setBump((n) => n + 1);
      })
        .then((unlisten) => {
          if (alive) stop = unlisten;
          else unlisten();
        })
        .catch(() => {});
    } catch {
      // Fora do Tauri não há eventos: a lista fica a da abertura.
    }
    return () => {
      alive = false;
      stop?.();
    };
  }, []);

  return list;
}

function RobuxChip({ account }: { account: Account }) {
  const store = useStore();
  const enabled = store.showRobux;
  const [robux, setRobux] = useState<number | null>(null);

  // Leitura direta (sem renovar a sessão), a cada conta mostrada; erro só
  // deixa o saldo de fora.
  useEffect(() => {
    setRobux(null);
    if (!enabled) return;
    let alive = true;
    invoke<number>("get_robux", { userId: account.UserID })
      .then((value) => {
        if (alive && typeof value === "number") setRobux(value);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [enabled, account.UserID]);

  if (!enabled || robux === null) return null;
  return (
    <span data-testid="account-robux" className="acct-chip-robux">
      <span className="acct-chip-robux-mark">R$</span>{" "}
      {store.hideUsernames ? "****" : robux.toLocaleString("en-US")}
    </span>
  );
}

/** Banimento e termos, na build grátis (na PRO o relatório da conta junta os dois). */
function FreeChecks({ account }: { account: Account }) {
  const store = useStore();
  const t = useTr();
  const confirm = useConfirm();
  const moderation = store.moderationByUserId.get(account.UserID);
  const terms = store.termsByUserId.get(account.UserID);
  const note = moderation?.note?.trim();

  const acceptPending = async () => {
    const ok = await confirm(t("You accept Roblox's updated Terms for {{count}} account(s).", { count: 1 }));
    if (ok) await store.acceptTerms(account.UserID);
  };

  return (
    <>
      <PanelCheckRow
        testId="moderation-status"
        icon={<Gavel size={15} strokeWidth={1.75} />}
        label={
          moderation ? (
            <span className="acct-pcheck-value">{moderationLabel(moderation, t)}</span>
          ) : (
            <span className="acct-pcheck-muted">{t("Ban status not checked yet")}</span>
          )
        }
        actions={
          <button
            type="button"
            className="ui-btn ui-btn-secondary ui-btn-sm"
            title={t("Asks Roblox if this account is banned or warned. Read-only: it doesn't sign anything out.")}
            onClick={() => void store.checkModeration(account.UserID)}
          >
            {t("Check ban status")}
          </button>
        }
      >
        {note ? <p className="acct-pcheck-note">{t("Moderator note: {{note}}", { note })}</p> : null}
      </PanelCheckRow>

      <ProLockedRow feature="account_status" layout="stacked" />

      <PanelCheckRow
        testId="terms-status"
        icon={<FileCheck2 size={15} strokeWidth={1.75} />}
        label={
          <span data-testid="terms-status-text" className={terms?.kind === "pending" ? "acct-pcheck-warn" : "acct-pcheck-muted"}>
            {termsLabel(terms, t)}
          </span>
        }
        stackActions={terms?.kind === "pending"}
        actions={
          <>
            <button
              type="button"
              className="ui-btn ui-btn-secondary ui-btn-sm"
              title={t("Asks Roblox if this account has updated terms to accept. Read-only: it doesn't sign anything out.")}
              onClick={() => void store.checkTerms(account.UserID)}
            >
              {t("Check terms")}
            </button>
            {canAcceptByApi(terms) ? (
              <button
                type="button"
                className="ui-btn ui-btn-tinted ui-btn-sm"
                title={t("Accepts Roblox's updated Terms of Use and Privacy Policy for this account.")}
                onClick={() => void acceptPending()}
              >
                {t("Accept terms")}
              </button>
            ) : null}
            {terms?.kind === "pending" ? (
              <button
                type="button"
                className="ui-btn ui-btn-ghost ui-btn-sm"
                title={t('Opens this account\'s browser so you can click "I agree" yourself.')}
                onClick={() => void store.openAccountBrowser(account.UserID)}
              >
                {t("Open in browser")}
              </button>
            ) : null}
          </>
        }
      />
    </>
  );
}

/** O painel de uma conta: cabeçalho, verificações, ferramentas, versão, apelido, notas e histórico. */
export function SingleSelectSidebar() {
  const store = useStore();
  const t = useTr();
  const prompt = usePrompt();
  const account = store.selectedAccount;
  const panelRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const panelWidth = useAccountPanelWidth(panelRef);

  const [aliasDraft, setAliasDraft] = useState(account?.Alias ?? "");
  const [notesDraft, setNotesDraft] = useState(account?.Description ?? "");
  const shownUserId = account?.UserID ?? null;
  const [versionsKey, setVersionsKey] = useState(0);

  // Outra conta no painel: campos com os valores dela, rolagem no topo e a
  // lista de versões pedida de novo.
  const lastUserId = useRef(shownUserId);
  useEffect(() => {
    if (lastUserId.current === shownUserId) return;
    lastUserId.current = shownUserId;
    setAliasDraft(account?.Alias ?? "");
    setNotesDraft(account?.Description ?? "");
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    setVersionsKey((n) => n + 1);
  }, [shownUserId, account]);

  const versions = useInstalledVersions(versionsKey);

  if (!account) return null;

  const hidden = store.hideUsernames;
  const name = accountLabel(account, store);
  const hasAlias = Boolean(account.Alias?.trim());
  const showPresence = store.settings?.General?.ShowPresence === "true";
  const presence = store.presenceByUserId.get(account.UserID) ?? 0;
  const moderation = store.moderationByUserId.get(account.UserID);
  const modKind = moderationBadge(moderation);
  const health = store.clientHealth.get(account.UserID);

  const saveAlias = () => {
    void store.updateAccount({ ...account, Alias: aliasDraft.slice(0, MAX_ALIAS_LENGTH) });
    store.addToast(t("Alias updated"));
  };

  const saveNotes = () => {
    void store.updateAccount({ ...account, Description: notesDraft });
    store.addToast(t("Description updated"));
  };

  const joinGroup = async () => {
    const answer = await prompt("Group ID:");
    if (!answer || !answer.trim()) return;
    const groupId = Number.parseInt(answer.trim(), 10);
    if (!Number.isFinite(groupId) || groupId <= 0) {
      store.addToast(t("That group ID is not valid"));
      return;
    }
    try {
      const outcome = await invoke<string>("join_group", { userId: account.UserID, groupId });
      if (outcome === "pending") store.addToast(t("Join request sent to group {{groupId}}", { groupId }));
      else if (outcome === "alreadyMember") store.addToast(t("Already in group {{groupId}}", { groupId }));
      else store.addToast(t("Now in group {{groupId}}", { groupId }));
    } catch (e) {
      store.addToast(t("Joining the group failed: {{error}}", { error: String(e) }));
    }
  };

  const tools = [
    { key: "servers", label: t("Server List"), icon: <Server size={15} />, run: () => store.setServerListOpen(true) },
    { key: "utils", label: t("Utilities"), icon: <Wrench size={15} />, run: () => store.setAccountUtilsOpen(true) },
    { key: "browser", label: t("Browser"), icon: <Globe size={15} />, run: () => void store.openAccountBrowser(account.UserID) },
    { key: "group", label: t("Join Group"), icon: <Users size={15} />, run: () => void joinGroup() },
  ];

  const versionValue = store.settings?.Versions?.DefaultVersion ?? "";
  const versionOptions = [
    { value: "", label: t("Latest installed") },
    ...versions.map((entry) => ({ value: `${entry.channel}:${entry.versionHash}`, label: versionOptionLabel(entry) })),
  ];

  return (
    <aside
      ref={panelRef}
      data-tour="launch-sidebar"
      className="acct-panel"
      style={{ width: panelWidth.width }}
    >
      <AccountPanelResizeHandle
        panelRef={panelRef}
        width={panelWidth.width}
        max={panelWidth.max}
        containerWidth={panelWidth.containerWidth}
        onCommit={panelWidth.commit}
        onReset={panelWidth.reset}
      />

      <header className="acct-panel-head">
        <div className="acct-panel-id">
          <AccountAvatar account={account} size="panel" />
          <div className="min-w-0">
            <div className="acct-panel-name">{name}</div>
            {hasAlias && !hidden ? <div className="acct-panel-user">@{account.Username}</div> : null}
            {showPresence ? (
              <div className="acct-panel-presence" style={{ color: presenceColor(presence) }}>
                <span aria-hidden="true" className="acct-panel-presence-dot" style={{ background: presenceColor(presence) }} />
                <span>{t(presenceText(presence))}</span>
              </div>
            ) : null}
          </div>
        </div>
        <div className="acct-panel-meta">
          <span className={`ui-chip ${account.Valid ? "acct-chip-ok" : "acct-chip-bad"}`}>
            {account.Valid ? t("Valid") : t("Invalid")}
          </span>
          {moderation && modKind ? (
            <span className="inline-flex items-center gap-1 text-[11.5px]" title={moderationLabel(moderation, t)}>
              <StatusBadge kind={modKind} label={moderationLabel(moderation, t)} size={12} />
            </span>
          ) : null}
          {!hidden ? <span className="acct-chip-id">{`ID: ${account.UserID}`}</span> : null}
          <RobuxChip account={account} />
        </div>
        {health ? (
          <div className="acct-panel-health flex-col gap-1">
            <ClientHealthNote health={health} wrap />
            <WrongAccountNote health={health} />
          </div>
        ) : null}
      </header>

      <div ref={scrollRef} data-testid="account-sidebar-scroll" className="acct-panel-scroll">
        <SidebarSection title="Checks">
          <div className="acct-pchecks">
            {AccountReportCard ? (
              <Suspense fallback={null}>
                <AccountReportCard account={account} />
              </Suspense>
            ) : (
              <FreeChecks account={account} />
            )}
          </div>
        </SidebarSection>

        <SidebarSection title="Tools">
          <div role="group" aria-label={t("Account utilities and quick actions")} className="acct-tools">
            {tools.map((tool) => (
              <button key={tool.key} type="button" className="acct-tool" onClick={tool.run}>
                <span aria-hidden="true" className="contents">
                  {tool.icon}
                </span>
                <span>{tool.label}</span>
              </button>
            ))}
          </div>
        </SidebarSection>

        {AccountLaunchOverrides ? (
          // `acct-overrides` (display: contents) não entra no gap da coluna; só
          // dá à coluna dos rótulos (FPS, Volume...) e aos campos o desenho do painel.
          <div className="acct-overrides">
            <Suspense fallback={null}>
              <AccountLaunchOverrides account={account} />
            </Suspense>
          </div>
        ) : (
          <SidebarSection title="Launch Exceptions">
            <ProLockedRow feature="account_overrides" layout="stacked" />
          </SidebarSection>
        )}

        {versions.length > 0 ? (
          <SidebarSection
            title="Roblox Version (all accounts)"
            hint={t("Global setting — every account launches with this version, not just this one.")}
          >
            <Select
              value={versionValue}
              options={versionOptions}
              onChange={(value) => store.setDefaultVersion(value || null)}
            />
            <button
              type="button"
              className="acct-panel-link self-start"
              onClick={() => store.setVersionsDialogOpen(true)}
            >
              <LayoutList size={13} aria-hidden="true" />
              {t("Manage versions...")}
            </button>
          </SidebarSection>
        ) : null}

        <SidebarSection title="Alias" hint={t("Display name shown in the account list")}>
          <div className="acct-panel-inline">
            <input
              type="text"
              value={aliasDraft}
              {...{ maxLength: MAX_ALIAS_LENGTH }}
              placeholder={hidden ? t("Alias") : account.Username}
              onChange={(e) => setAliasDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  saveAlias();
                }
              }}
              className={`ui-field min-w-0 flex-1 ${hidden ? "masked-input" : ""}`}
            />
            <button type="button" className="ui-btn ui-btn-secondary acct-panel-btn" onClick={saveAlias}>
              {t("Set")}
            </button>
          </div>
        </SidebarSection>

        <SidebarSection title="Description" hint={t("Private notes about this account")}>
          <textarea
            rows={3}
            value={notesDraft}
            placeholder={t("Notes...")}
            onChange={(e) => setNotesDraft(e.target.value)}
            className="ui-field acct-panel-notes w-full"
          />
          <button type="button" className="ui-btn ui-btn-secondary acct-panel-btn self-end" onClick={saveNotes}>
            {t("Save")}
          </button>
        </SidebarSection>

        <AccountHistory account={account} />
      </div>
    </aside>
  );
}
