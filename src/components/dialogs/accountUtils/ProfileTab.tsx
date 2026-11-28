import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../store";
import { useTr } from "../../../i18n/text";
import type { Account } from "../../../types";
import { DialogSection } from "../../ui/Dialog";
import { Select } from "../../ui/Select";
import { AccountAgeVoiceSection } from "../AccountAgeVoiceSection";
import { AboutSection, type Loadable, type RobloxUserInfo } from "../AccountProfileHero";
import { errorToastText } from "./helpers";

/** Quem pode seguir/entrar na conta: o código em texto ("0" a "4") que o Roblox usa. */
const FOLLOW_OPTIONS = [
  { value: "0", label: "Everyone" },
  { value: "1", label: "Friends, following and followers" },
  { value: "2", label: "Friends, Followed" },
  { value: "3", label: "Friends" },
  { value: "4", label: "No one" },
];

/** Quem pode convidar a conta para servidores privados. */
const INVITE_OPTIONS = [
  { value: "AllUsers", label: "Everyone" },
  { value: "Friends", label: "Friends" },
  { value: "NoOne", label: "No one" },
];

/** Enquanto o valor atual é desconhecido, o seletor mostra isto (e não deixa escolhê-lo). */
function withPlaceholder(options: { value: string; label: string }[], current: string, label: string) {
  return current ? options : [{ value: "", label, disabled: true }, ...options];
}

/**
 * A aba Profile: o "About" da conta, a privacidade (quem entra no jogo dela e
 * quem a convida para servidores privados) e faixa etária/voz.
 */
export function ProfileTab({
  account,
  profile,
  aboutSaving,
  onSaveAbout,
  followPrivacy,
  onFollowPrivacy,
  invitePrivacy,
  onInvitePrivacy,
}: {
  account: Account;
  profile: Loadable<RobloxUserInfo>;
  aboutSaving: boolean;
  onSaveAbout: (description: string) => Promise<boolean>;
  followPrivacy: string;
  onFollowPrivacy: (privacy: string) => void;
  /** `undefined` = lendo; `null` = a leitura falhou. */
  invitePrivacy: Loadable<string>;
  onInvitePrivacy: (privacy: string) => void;
}) {
  const t = useTr();
  const store = useStore();
  const userId = account.UserID;

  async function changeFollowPrivacy(privacy: string) {
    try {
      await invoke("set_follow_privacy", { userId, privacy });
      onFollowPrivacy(privacy);
      await store.loadAccounts().catch(() => {});
    } catch (e) {
      store.addToast(errorToastText(e, t));
    }
  }

  async function changeInvitePrivacy(privacy: string) {
    try {
      await invoke("set_private_server_invite_privacy", { userId, privacy });
      onInvitePrivacy(privacy);
      store.addToast(t("Updated who can join private servers"));
      await store.loadAccounts().catch(() => {});
    } catch (e) {
      store.addToast(errorToastText(e, t));
    }
  }

  const inviteValue = invitePrivacy ?? "";

  return (
    <>
      <AboutSection profile={profile} hidden={store.hideUsernames} saving={aboutSaving} onSave={onSaveAbout} />

      <DialogSection title="Privacy">
        <div className="au-rows">
          <div className="au-row">
            <div className="au-row-text">
              <span className="au-row-label">{t("Follow Privacy")}</span>
              <span className="au-row-hint">{t("Who can join this account in game.")}</span>
            </div>
            <Select
              className="au-row-control"
              ariaLabel="Follow Privacy"
              value={followPrivacy}
              options={withPlaceholder(FOLLOW_OPTIONS, followPrivacy, "Unknown")}
              onChange={(privacy) => void changeFollowPrivacy(privacy)}
            />
          </div>
          <div className="au-row">
            <div className="au-row-text">
              <span className="au-row-label">{t("Private Servers")}</span>
              <span className="au-row-hint">{t("Who can invite this account to private servers.")}</span>
            </div>
            <Select
              className="au-row-control"
              ariaLabel="Private Servers"
              value={inviteValue}
              options={withPlaceholder(INVITE_OPTIONS, inviteValue, invitePrivacy === undefined ? "Loading..." : "Unknown")}
              onChange={(privacy) => void changeInvitePrivacy(privacy)}
            />
          </div>
        </div>
      </DialogSection>

      <AccountAgeVoiceSection userId={userId} />
    </>
  );
}
