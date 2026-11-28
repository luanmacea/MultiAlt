import { lazy, Suspense, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import { useModalClose } from "../../hooks/useModalClose";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProLockedRow } from "../../pro/ProLockedRow";
import type { Account } from "../../types";
import { Dialog, DialogSection } from "../ui/Dialog";
import { AccountProfileHero, type Loadable, type ProfileCounts, type RobloxUserInfo } from "./AccountProfileHero";
import { AvatarTab } from "./accountUtils/AvatarTab";
import { PlacesTab } from "./accountUtils/PlacesTab";
import { ProfileTab } from "./accountUtils/ProfileTab";
import { SecurityTab, type EmailState } from "./accountUtils/SecurityTab";
import { SocialTab } from "./accountUtils/SocialTab";
import { ACCOUNT_UTILS_TABS, errorToastText, type AccountUtilsTab } from "./accountUtils/helpers";

export { parseUniverseIdInput, validateAvatarJson, type AccountUtilsTab } from "./accountUtils/helpers";

// Copiar o avatar para outras contas é do PRO: na build grátis o código nem
// entra no pacote (a constante de build vira `false` e o import some).
const CopyAvatarSection = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.CopyAvatarSection })))
  : null;

const TAB_LABEL: Record<AccountUtilsTab, string> = {
  profile: "Profile",
  security: "Security",
  social: "Social",
  avatar: "Avatar",
  places: "Places",
};

const INVITE_VALUES = ["AllUsers", "Friends", "NoOne"];

/** Leitura que chegou quando chegou: o que não é do formato esperado vira `null` (falhou). */
function asObject<T extends object>(value: unknown): T | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as T) : null;
}

/**
 * Utilitários da conta selecionada: o perfil no alto e, embaixo, abas com a
 * segurança (senha, e-mail, PIN, sessões), o social, o avatar e os lugares.
 * Sem conta selecionada não desenha nada.
 */
export function AccountUtilsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const store = useStore();
  const { closing, visible, handleClose } = useModalClose(open, onClose);
  const account = store.selectedAccount;
  if (!visible || !account) return null;
  // `key`: trocar de conta recomeça tudo (leituras, abas, campos digitados).
  return <AccountUtilsBody key={account.UserID} account={account} closing={closing} onClose={handleClose} />;
}

function AccountUtilsBody({ account, closing, onClose }: { account: Account; closing: boolean; onClose: () => void }) {
  const t = useTr();
  const store = useStore();
  const userId = account.UserID;
  const baseId = useId();
  const tabRefs = useRef(new Map<AccountUtilsTab, HTMLButtonElement>());

  const [tab, setTab] = useState<AccountUtilsTab>("profile");

  // Leituras: `undefined` = chegando, `null` = falhou.
  const [profile, setProfile] = useState<Loadable<RobloxUserInfo>>(undefined);
  const [counts, setCounts] = useState<Loadable<ProfileCounts>>(undefined);
  const [robux, setRobux] = useState<Loadable<number>>(undefined);
  const [premium, setPremium] = useState<boolean | null>(null);
  const [emailState, setEmailState] = useState<EmailState>(undefined);
  const [invitePrivacy, setInvitePrivacy] = useState<Loadable<string>>(undefined);
  // A API não diz o valor atual de "Follow Privacy": começa desconhecido.
  const [followPrivacy, setFollowPrivacy] = useState("");

  const [savingName, setSavingName] = useState(false);
  const [savingAbout, setSavingAbout] = useState(false);

  // Todas as leituras saem juntas, cada uma entra quando chega, e nenhuma
  // vale mais depois que o diálogo some. São só leituras: nada derruba sessão.
  useEffect(() => {
    let alive = true;
    const read = (command: string, args: Record<string, unknown>, onValue: (value: unknown) => void, onFail: () => void) => {
      invoke<unknown>(command, args).then(
        (value) => {
          if (alive) onValue(value);
        },
        () => {
          if (alive) onFail();
        }
      );
    };

    read("get_user_info", { userId }, (v) => setProfile(asObject<RobloxUserInfo>(v)), () => setProfile(null));
    read("get_user_profile_card", { userId }, (v) => setCounts(asObject<ProfileCounts>(v)), () => setCounts(null));
    read("get_robux", { userId }, (v) => setRobux(typeof v === "number" ? v : null), () => setRobux(null));
    // Só para o estado do e-mail ("Verified" etc.). O backend lê com a sessão
    // guardada da conta (a tela não tem o cookie); é leitura, não renova nada.
    read(
      "get_account_email_verified",
      { userId },
      (v) => setEmailState(typeof v === "boolean" ? v : "error"),
      () => setEmailState("error")
    );
    read(
      "get_private_server_invite_privacy",
      { userId },
      (v) => setInvitePrivacy(typeof v === "string" && INVITE_VALUES.includes(v) ? v : null),
      () => setInvitePrivacy(null)
    );
    if (IS_PRO_BUILD) {
      read(
        "get_account_report",
        { userId },
        (v) => {
          const value = asObject<{ premium?: { value?: unknown } }>(v)?.premium?.value;
          setPremium(typeof value === "boolean" ? value : null);
        },
        () => setPremium(null)
      );
    }

    return () => {
      alive = false;
    };
    // O diálogo é remontado por conta (`key`): só o `userId` desta montagem importa.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  async function saveDisplayName(name: string): Promise<boolean> {
    const displayName = name.trim();
    if (!displayName) return false;
    setSavingName(true);
    try {
      await invoke("set_display_name", { userId, displayName });
      setProfile((current) => (current ? { ...current, displayName } : current));
      store.addToast(t("Updated the display name"));
      return true;
    } catch (e) {
      store.addToast(errorToastText(e, t));
      return false;
    } finally {
      setSavingName(false);
    }
  }

  async function saveAbout(description: string): Promise<boolean> {
    setSavingAbout(true);
    try {
      // O Roblox devolve o texto que gravou (pode vir filtrado): é esse que a tela passa a mostrar.
      const saved = await invoke<unknown>("set_profile_description", { userId, description });
      const stored = typeof saved === "string" ? saved : description;
      setProfile((current) => (current ? { ...current, description: stored } : current));
      store.addToast(
        stored === description ? t("About updated") : t("About updated. Roblox filtered part of the text.")
      );
      return true;
    } catch (e) {
      store.addToast(errorToastText(e, t));
      return false;
    } finally {
      setSavingAbout(false);
    }
  }

  // Setas, Home e End andam pelas abas (padrão WAI-ARIA de abas).
  function onTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const last = ACCOUNT_UTILS_TABS.length - 1;
    const index = ACCOUNT_UTILS_TABS.indexOf(tab);
    let next: number;
    switch (event.key) {
      case "ArrowRight":
        next = index === last ? 0 : index + 1;
        break;
      case "ArrowLeft":
        next = index === 0 ? last : index - 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      default:
        return;
    }
    event.preventDefault();
    const target = ACCOUNT_UTILS_TABS[next];
    setTab(target);
    tabRefs.current.get(target)?.focus();
  }

  const tabId = (id: AccountUtilsTab) => `${baseId}-tab-${id}`;

  const copyAvatar = (
    <DialogSection title="Copy this avatar to other accounts" proFeature={CopyAvatarSection ? "avatars" : undefined}>
      {CopyAvatarSection ? (
        <Suspense fallback={null}>
          <CopyAvatarSection sourceUserId={userId} />
        </Suspense>
      ) : (
        <ProLockedRow feature="avatars" testId="pro-locked-copy-avatar" />
      )}
    </DialogSection>
  );

  return (
    <Dialog
      title={t("Account Utilities")}
      size="xl"
      maxHeight={640}
      closing={closing}
      onClose={onClose}
      bodyClassName="au-body"
    >
      <AccountProfileHero
        account={account}
        profile={profile}
        counts={counts}
        robux={robux}
        premium={premium}
        savingName={savingName}
        onSaveDisplayName={saveDisplayName}
      />

      <div className="au-tabs">
        <div role="tablist" aria-label={t("Account Utilities")} className="ui-seg au-tablist" onKeyDown={onTabKeyDown}>
          {ACCOUNT_UTILS_TABS.map((id) => {
            const selected = tab === id;
            return (
              <button
                key={id}
                ref={(el) => {
                  if (el) tabRefs.current.set(id, el);
                  else tabRefs.current.delete(id);
                }}
                type="button"
                role="tab"
                id={tabId(id)}
                aria-selected={selected}
                aria-controls={`${baseId}-panel`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setTab(id)}
                className="ui-seg-item au-tab"
              >
                {t(TAB_LABEL[id])}
              </button>
            );
          })}
        </div>
      </div>

      <div role="tabpanel" id={`${baseId}-panel`} aria-labelledby={tabId(tab)} className="au-panel">
        {tab === "profile" && (
          <ProfileTab
            account={account}
            profile={profile}
            aboutSaving={savingAbout}
            onSaveAbout={saveAbout}
            followPrivacy={followPrivacy}
            onFollowPrivacy={setFollowPrivacy}
            invitePrivacy={invitePrivacy}
            onInvitePrivacy={setInvitePrivacy}
          />
        )}
        {tab === "security" && <SecurityTab account={account} emailState={emailState} />}
        {tab === "social" && <SocialTab account={account} />}
        {tab === "avatar" && <AvatarTab account={account}>{copyAvatar}</AvatarTab>}
        {tab === "places" && <PlacesTab account={account} />}
      </div>
    </Dialog>
  );
}
