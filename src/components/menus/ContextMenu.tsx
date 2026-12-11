import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AppWindow,
  ArrowDownAZ,
  Copy,
  Crown,
  Eye,
  FileText,
  Folder,
  Info,
  KeyRound,
  LogIn,
  Pencil,
  Pin,
  PinOff,
  Repeat,
  RotateCw,
  Smartphone,
  Tag,
  Ticket,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useStore } from "../../store.tsx";
import { useTr as useText } from "../../i18n/text.ts";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useConfirm, usePrompt as usePromptDialog } from "../../hooks/usePrompt.tsx";
import { useCopyCredentialWarning } from "../../hooks/useCopyCredentialWarning";
import { canRenameGroup, useRenameGroup } from "../../hooks/useRenameGroup";
import { copyAccountSecret, type SecretKind } from "../../utils/copySecret";
import { accountLabel, maskAccountName } from "../../utils/accountName";
import { groupLabel, isMainAccount, MAX_ALIAS_LENGTH, type Account } from "../../types";
import { MenuItemView, type MenuItem } from "./MenuItemView";
import { lockedGroupIn } from "../../utils/accountListPrefs";
import { useAccountGuards } from "../accounts/useAccountGuards";

/**
 * Menu de botão direito da lista de contas. Montado uma vez no App; abre quando
 * o store tem `contextMenu = {x, y}` e age sobre a seleção atual.
 *
 * Toda menção ao nome de uma conta sai mascarada com "Names hidden" ligado.
 */
const EDGE = 8;
const FALLBACK_WIDTH = 220;
const FALLBACK_HEIGHT = 360;
/** Teto do menu inteiro: a janela menos as margens (a mínima é 450 px, o menu passa disso). */
const MENU_MAX_HEIGHT = `calc(100vh - ${2 * EDGE}px)`;

const icon = (Glyph: LucideIcon): ReactNode => <Glyph size={15} strokeWidth={1.8} />;
const SEPARATOR: MenuItem = { label: "", separator: true };

const profileLink = (userId: number) => `https://www.roblox.com/users/${userId}/profile`;

export function ContextMenu() {
  const { contextMenu } = useStore();
  if (!contextMenu) return null;
  return <AccountMenu x={contextMenu.x} y={contextMenu.y} />;
}

function AccountMenu({ x, y }: { x: number; y: number }) {
  const store = useStore();
  const t = useText();
  const prompt = usePromptDialog();
  const confirm = useConfirm();
  const warnBeforeCopy = useCopyCredentialWarning();
  const renameGroup = useRenameGroup();
  const guards = useAccountGuards();
  const menuRef = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState({ left: x, top: y });

  const close = store.closeContextMenu;
  const closeRef = useRef(close);
  closeRef.current = close;

  // Só enquanto aberto: fechado, o Escape é de quem está embaixo (a seleção).
  useEscapeStack(true, () => closeRef.current());

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const width = menu?.offsetWidth || FALLBACK_WIDTH;
    const height = menu?.offsetHeight || FALLBACK_HEIGHT;
    setSpot({
      left: Math.max(EDGE, Math.min(x, window.innerWidth - width - EDGE)),
      top: Math.max(EDGE, Math.min(y, window.innerHeight - height - EDGE)),
    });
  }, [x, y]);

  useEffect(() => {
    const onPress = (event: MouseEvent) => {
      const menu = menuRef.current;
      if (menu && event.target instanceof Node && menu.contains(event.target)) return;
      closeRef.current();
    };
    document.addEventListener("mousedown", onPress);
    return () => document.removeEventListener("mousedown", onPress);
  }, []);

  const selected = store.selectedAccounts;
  const single: Account | null = selected.length === 1 ? selected[0] : null;
  const userIds = selected.map((account) => account.UserID);
  const launched = userIds.filter((id) => store.launchedByProgram.has(id));
  const botting = store.bottingStatus;
  const bottingIds = new Set(botting?.userIds ?? []);
  const addable = userIds.filter((id) => !bottingIds.has(id));
  const report = { report: userIds.length > 1 };

  const masking = { hideUsernames: store.hideUsernames, hiddenNameLetters: store.hiddenNameLetters };
  const nameOf = (account: Account) => accountLabel(account, masking);
  const mask = (text: string) => maskAccountName(text, store.hideUsernames, store.hiddenNameLetters);

  // ---- ajudantes de cópia ----

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      store.addToast(t("Copied {{label}}", { label }));
    } catch {
      store.addToast(t("Copying failed"));
    }
  };

  const copyFromEach = (pick: (account: Account) => string, label: string) =>
    copyText(selected.map(pick).join("\n"), label);

  /** Cookie e senha não estão na tela: quem copia (ou entrega, no macOS) é o backend, pelos ids. */
  const copySecret = async (secret: SecretKind, label: string) => {
    if (!(await warnBeforeCopy(secret, selected.length))) return;
    try {
      const result = await copyAccountSecret(userIds, secret);
      store.addToast(
        result.clearsInSecs != null
          ? t("Copied {{label}}. Cleared from the clipboard in {{seconds}} s.", { label, seconds: result.clearsInSecs })
          : t("Copied {{label}}", { label })
      );
    } catch {
      store.addToast(t("Copying failed"));
    }
  };

  /** Pede um ticket novo ao Roblox e copia o que `build` fizer com ele. */
  const copyWithTicket = async (question: string, destructive: boolean, build: (ticket: string) => string, label: string) => {
    if (!single) return;
    const ok = destructive ? await confirm(question, true) : await confirm(question);
    if (!ok) return;
    try {
      const ticket = await invoke<string>("get_auth_ticket", { userId: single.UserID });
      await copyText(build(ticket), label);
    } catch (error) {
      store.addToast(t("Error: {{error}}", { error: String(error) }));
    }
  };

  // ---- ações ----

  const setAlias = async () => {
    const options = store.hideUsernames ? { maxLength: MAX_ALIAS_LENGTH, masked: true } : { maxLength: MAX_ALIAS_LENGTH };
    const answer = await prompt(t("Alias:"), single?.Alias || "", options);
    if (answer === null) return;
    const alias = answer.slice(0, MAX_ALIAS_LENGTH);
    for (const account of selected) await store.updateAccount({ ...account, Alias: alias });
    if (answer.length > MAX_ALIAS_LENGTH) {
      store.addToast(t("Alias updated — cut to {{max}} characters", { max: MAX_ALIAS_LENGTH }), "warn");
    } else {
      store.addToast(t("Alias updated"));
    }
  };

  const setDescription = async () => {
    const answer = await prompt(t("Description:"), single?.Description || "");
    if (answer === null) return;
    for (const account of selected) await store.updateAccount({ ...account, Description: answer });
    store.addToast(t("Description updated"));
  };

  const signInAgain = async () => {
    const ok = await confirm(
      t(
        "{{count}} account(s) need to sign in again. A browser window opens for each one, one at a time, with the username and password filled in when they are saved. You solve the CAPTCHA, and the new session goes into the same account.",
        { count: userIds.length }
      )
    );
    if (ok) await store.reloginAccounts(userIds);
  };

  const joinAutoRejoin = async () => {
    if (addable.length === 0) {
      store.addToast(t("Auto Rejoin already has every selected account"));
      return;
    }
    try {
      await store.addBottingAccounts(addable, { report: addable.length > 1 });
    } catch (error) {
      store.addToast(t("The Auto Rejoin action on this account failed: {{error}}", { error: String(error) }));
    }
  };

  const focusClient = async () => {
    if (!single) return;
    try {
      const found = await store.focusRobloxClient(single.UserID);
      if (found === false) store.addToast(t("This account has no open Roblox window"));
    } catch (error) {
      store.addToast(t("Bringing the client to the front failed: {{error}}", { error: String(error) }));
    }
  };

  const removeSelection = async () => {
    if (!guards.allowRemoveFromLockedGroups(userIds)) return;
    const base = single ? t("Remove {{name}}?", { name: nameOf(single) }) : t("Delete these {{count}} accounts?", { count: userIds.length });
    // A conta principal entre as removidas: dito na mesma pergunta.
    const note = single ? "" : guards.mainAccountRemoveNote(userIds);
    const question = single && isMainAccount(single) ? t("Remove your main account, {{name}}?", { name: nameOf(single) }) : note ? `${base} ${note}` : base;
    if (await confirm(question, true)) await store.removeAccounts(userIds, report);
  };

  /** Mover para um grupo pela lista: grupo trancado (de origem ou destino) recusa, com o motivo. */
  const moveTo = (group: string) => {
    const locked = lockedGroupIn(store.accounts, userIds, store.lockedGroups ?? new Set(), group);
    if (locked) {
      store.addToast(t("{{group}} is locked. Unlock it in its header to move accounts.", { group: groupLabel(locked, t) }));
      return;
    }
    return store.moveToGroup(userIds, group, report);
  };

  const moveToNewGroup = async () => {
    const answer = await prompt(t("Group name:"));
    const name = answer?.trim();
    if (name) await moveTo(name);
  };

  const restartLaunched = async () => {
    if (!(await guards.confirmMainAccount(launched, "restart"))) return;
    await store.restartRobloxClients(launched, { report: launched.length > 1 });
  };

  const showDetails = () => {
    if (!single) return;
    const details = {
      Username: mask(single.Username),
      UserID: single.UserID,
      Alias: single.Alias ? mask(single.Alias) : single.Alias,
      Description: single.Description,
      Group: single.Group,
      Valid: single.Valid,
      LastUse: single.LastUse,
      LastAttemptedRefresh: single.LastAttemptedRefresh,
      Fields: single.Fields,
      BrowserTrackerID: single.BrowserTrackerID,
      HasPassword: single.HasPassword,
      HasCookie: single.HasCookie,
    };
    store.showModal(nameOf(single), JSON.stringify(details, null, 2));
  };

  const quickLogin = async () => {
    if (!single) return;
    const account = nameOf(single);
    let fromClipboard = "";
    try {
      fromClipboard = (await navigator.clipboard.readText()).replace(/\D/g, "");
    } catch {
      fromClipboard = "";
    }
    let code: string;
    const usedClipboard = fromClipboard.length === 6;
    if (usedClipboard) {
      code = fromClipboard;
    } else {
      const answer = await prompt(
        t(
          'Enter the 6-digit code that roblox.com/login shows on the device you want to sign in (the "log in with a code" option). This app sends it using {{account}}\'s session, so that device signs in as {{account}}:',
          { account }
        )
      );
      if (!answer) return;
      code = answer.replace(/\D/g, "");
    }
    if (code.length !== 6) {
      store.addToast(t("The code needs exactly 6 digits"));
      return;
    }
    try {
      await invoke("quick_login_enter_code", { userId: single.UserID, code });
      store.addToast(
        usedClipboard
          ? t("Quick login code from your clipboard entered as {{account}}", { account })
          : t("Quick login code entered as {{account}}", { account })
      );
    } catch (error) {
      store.addToast(t("The quick login attempt failed: {{error}}", { error: String(error) }));
    }
  };

  // ---- a lista ----

  const copyMenu: MenuItem[] = [
    { label: "Cookie", action: () => copySecret("cookie", t("cookie")) },
    { label: "Username", action: () => copyFromEach((a) => a.Username, t("username")) },
    { label: "Password", action: () => copySecret("password", t("password")) },
    { label: "User:Pass", action: () => copySecret("userpass", t("user:pass")) },
    { label: "User:Pass:Cookie", action: () => copySecret("userpasscookie", t("user:pass:cookie")) },
    SEPARATOR,
    { label: "User ID", action: () => copyFromEach((a) => String(a.UserID), t("user ID")) },
    { label: "Profile Link", action: () => copyFromEach((a) => profileLink(a.UserID), t("profile link")) },
    { ...SEPARATOR, devOnly: true },
    {
      label: "rbx-player Link",
      devOnly: true,
      action: () => {
        const name = single ? nameOf(single) : "";
        const place = store.placeId;
        return copyWithTicket(
          t(
            "Copy a roblox-player launch link for {{name}}? The app asks Roblox for a new auth ticket to build it, and whoever opens the link joins as {{name}}.",
            { name }
          ),
          false,
          (ticket) =>
            `roblox-player://1/1+launchmode:play+gameinfo:${ticket}+launchtime:${Date.now()}+placelauncherurl:https://assetgame.roblox.com/game/PlaceLauncher.ashx?request=RequestGame%26placeId=${place}+placeId:${place}`,
          t("rbx-player link")
        );
      },
    },
    {
      label: "App Link",
      devOnly: true,
      action: () => {
        const name = single ? nameOf(single) : "";
        const tracker = single?.BrowserTrackerID || String(Math.floor(Math.random() * 1e12));
        return copyWithTicket(
          t(
            "Copy an app launch link for {{name}}? The app asks Roblox for a new auth ticket to build it, and whoever opens the link signs in as {{name}}.",
            { name }
          ),
          false,
          (ticket) => `roblox-player://1/1+launchmode:app+gameinfo:${ticket}+launchtime:${Date.now()}+browsertrackerid:${tracker}`,
          t("app link")
        );
      },
    },
  ];

  const groups: string[] = [];
  for (const account of store.accounts) {
    const group = account.Group || "Default";
    if (!groups.includes(group)) groups.push(group);
  }
  const groupMenu: MenuItem[] = [
    ...groups.map((group) => ({ label: groupLabel(group, t), action: () => moveTo(group) })),
    SEPARATOR,
    { label: "New Group...", action: moveToNewGroup },
  ];

  const autoRejoinLabel =
    addable.length > 1
      ? t("Put {{count}} accounts in Auto Rejoin", { count: addable.length })
      : addable.length === 1
        ? t("Put {{count}} account in Auto Rejoin", { count: 1 })
        : t("Auto Rejoin already has this account");

  const singleGroup = single ? single.Group || "Default" : null;
  const singleGroupLocked = singleGroup !== null && (store.lockedGroups?.has(singleGroup) ?? false);
  const singleIsMain = single ? isMainAccount(single) : false;
  const singlePinned = single ? (store.pinnedAccounts?.has(single.UserID) ?? false) : false;
  /** Conta principal e fixar no topo: de uma conta só (lote RAM+, onda 1). */
  const accountMarks: MenuItem[] = single
    ? [
        {
          label: singleIsMain ? "Unset main account" : "Set as main account",
          icon: icon(Crown),
          action: () => store.setMainAccount(singleIsMain ? null : single.UserID),
        },
        {
          label: singlePinned ? "Unpin from top" : "Pin to top",
          icon: icon(singlePinned ? PinOff : Pin),
          action: () => store.setAccountPinned(single.UserID, !singlePinned),
        },
        SEPARATOR,
      ]
    : [];

  const entries: MenuItem[] = [
    { label: "Set Alias", icon: icon(Tag), action: setAlias },
    { label: "Set Description", icon: icon(FileText), action: setDescription },
    SEPARATOR,
    ...accountMarks,
    { label: "Copy", icon: icon(Copy), submenu: copyMenu.filter((item) => !item.devOnly || store.devMode) },
    { label: "Sign in again", icon: icon(LogIn), action: signInAgain },
    SEPARATOR,
    ...(botting?.active ? [{ label: autoRejoinLabel, icon: icon(Repeat), action: joinAutoRejoin }, SEPARATOR] : []),
    ...(launched.length > 0
      ? [
          ...(single && launched.includes(single.UserID) ? [{ label: "Focus client", icon: icon(AppWindow), action: focusClient }] : []),
          {
            label: launched.length <= 1 ? t("Restart client") : t("Reopen clients ({{count}})", { count: launched.length }),
            icon: icon(RotateCw),
            action: restartLaunched,
          },
          SEPARATOR,
        ]
      : []),
    ...(store.devMode
      ? [
          {
            label: "Get an auth ticket",
            icon: icon(Ticket),
            action: () =>
              copyWithTicket(
                t(
                  "Copy the raw auth ticket of {{name}}? The app asks Roblox for a new one, and whoever holds it signs in as {{name}} until it expires.",
                  { name: single ? nameOf(single) : "" }
                ),
                true,
                (ticket) => ticket,
                t("auth ticket")
              ),
          },
          {
            label: "View/Edit Fields",
            icon: icon(KeyRound),
            action: () => {
              if (single) store.setAccountFieldsOpen(true);
            },
          },
          SEPARATOR,
        ]
      : []),
    { label: "Remove Account", icon: icon(Trash2), tone: "danger", action: removeSelection },
    SEPARATOR,
    { label: "Move to a group", icon: icon(Folder), submenu: groupMenu },
    {
      label: "Copy Group",
      icon: icon(Copy),
      action: () => {
        if (singleGroup) return copyText(singleGroup, t("group"));
      },
    },
    {
      label: "Sort Alphabetically",
      icon: icon(ArrowDownAZ),
      action: () => {
        if (!singleGroup) return;
        if (singleGroupLocked) {
          store.addToast(t("{{group}} is locked. Unlock it in its header to move accounts.", { group: groupLabel(singleGroup, t) }));
          return;
        }
        store.sortGroupAlphabetically(singleGroup);
      },
    },
    ...(single && !singleGroupLocked && canRenameGroup(singleGroup)
      ? [{ label: "Rename Group...", icon: icon(Pencil), action: () => renameGroup(single.Group) }]
      : []),
    { label: "Show or hide the group", icon: icon(Eye), action: () => store.setShowGroups(!store.showGroups) },
    SEPARATOR,
    { label: "Show Details", icon: icon(Info), action: showDetails },
    { label: "Quick Login", icon: icon(Smartphone), action: quickLogin },
  ];

  const visible = entries.filter((item) => !item.devOnly || store.devMode);

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={single ? nameOf(single) : t("{{count}} accounts", { count: userIds.length })}
      className="ui-menu ui-menu-floating ui-menu-capped fixed z-50 animate-scale-in"
      style={{ left: spot.left, top: spot.top, maxHeight: MENU_MAX_HEIGHT }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {/* A lista rola por dentro numa janela baixa; os submenus saem dela (ver MenuItemView). */}
      <div role="none" className="ui-menu-scroll">
        {visible.map((item, index) => (
          <MenuItemView key={`${index}-${item.label}`} item={item} close={close} />
        ))}
      </div>
    </div>
  );
}
