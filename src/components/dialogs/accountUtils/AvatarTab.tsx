import { lazy, Suspense, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../store";
import { useTr } from "../../../i18n/text";
import type { Account } from "../../../types";
import { accountLabel } from "../../../utils/accountName";
import { DialogSection } from "../../ui/Dialog";
import { UtilButton } from "../../ui/UtilButton";
import { UtilInput } from "../../ui/UtilInput";
import { Button } from "../../ui/Button";
import { IS_PRO_BUILD } from "../../../pro/edition";
import { proFeature, type ProFeatureCode } from "../../../pro/catalog";
import { openUpgradeDialog } from "../../../pro/upgradeDialogState";
import { errorToastText, validateAvatarJson } from "./helpers";

// Guarda-roupa e código de roupa: PRO desde 05/12/2026 (decisão do dono). Só a
// build PRO carrega as seções de verdade; a grátis mostra as duas travadas, com
// o selo ao lado do nome (nunca escondidas).
const AvatarWardrobe = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.AvatarWardrobe })))
  : null;
const OutfitCodeSection = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.OutfitCodeSection })))
  : null;

/**
 * Uma seção PRO da aba Avatar na build grátis, no lugar dela: o mesmo título,
 * com o selo, a descrição do catálogo e o caminho do upgrade. Não chama nada.
 */
function LockedAvatarSection({ title, feature }: { title: string; feature: ProFeatureCode }) {
  const t = useTr();
  return (
    <DialogSection title={title} proFeature={feature}>
      <div className="dlg-stack" data-testid={`pro-locked-${feature}`} data-pro-locked={feature}>
        <p className="dlg-note">{t(proFeature(feature).description)}</p>
        <div className="dlg-inline">
          <Button size="sm" variant="tinted" onClick={() => openUpgradeDialog(feature)}>
            {t("Unlock with PRO")}
          </Button>
        </div>
      </div>
    </DialogSection>
  );
}

interface Outfit {
  id: number;
  name: string;
}

/**
 * A aba Avatar: vestir um outfit (de qualquer usuário) e aplicar um JSON de
 * avatar escrito à mão. `children` é o bloco "copiar para outras contas" (grátis desde 03/12/2026),
 * que o diálogo monta.
 */
export function AvatarTab({ account, children }: { account: Account; children?: ReactNode }) {
  const t = useTr();
  const store = useStore();
  const userId = account.UserID;

  // O campo de outfits nasce com o usuário da própria conta (mascarado com os nomes ocultos).
  const [outfitUser, setOutfitUser] = useState(account.Username);
  const [outfits, setOutfits] = useState<Outfit[] | null>(null);
  const [pickedOutfit, setPickedOutfit] = useState<number | null>(null);
  const [busy, setBusy] = useState<"load" | "wear" | "json" | null>(null);
  const [json, setJson] = useState("");
  // Build PRO sem key válida: o backend recusou, a seção passa a aparecer travada.
  const [lockedByLicence, setLockedByLicence] = useState<ProFeatureCode[]>([]);
  const lock = (feature: ProFeatureCode) => setLockedByLicence((cur) => (cur.includes(feature) ? cur : [...cur, feature]));

  const jsonError = validateAvatarJson(json, t);

  /**
   * Manda o avatar ao Roblox. Os ids que ele recusa (itens que a conta não
   * tem) abrem a tela de "assets faltando"; sem recusa, avisa que aplicou.
   */
  async function applyAvatar(avatarJson: unknown, appliedText: string) {
    const rejected = await invoke<number[]>("set_avatar", { userId, avatarJson });
    const assetIds = Array.isArray(rejected) ? rejected : [];
    if (assetIds.length === 0) {
      store.addToast(appliedText);
      return;
    }
    store.setMissingAssets({ userId, username: accountLabel(account, store), assetIds });
  }

  async function loadOutfits() {
    const username = outfitUser.trim();
    if (!username || busy) return;
    setBusy("load");
    try {
      let owner: { id: number };
      try {
        owner = await invoke<{ id: number }>("lookup_user", { username });
        if (!owner || typeof owner.id !== "number") throw new Error(t("Unknown"));
      } catch (e) {
        store.addToast(t("No such user: {{error}}", { error: e instanceof Error ? e.message : String(e) }));
        return;
      }
      const list = await invoke<Outfit[]>("get_outfits", { targetUserId: owner.id });
      setOutfits(Array.isArray(list) ? list : []);
      setPickedOutfit(null);
    } catch (e) {
      store.addToast(errorToastText(e, t));
    } finally {
      setBusy(null);
    }
  }

  async function wearOutfit() {
    if (pickedOutfit === null || busy) return;
    setBusy("wear");
    try {
      const details = await invoke<unknown>("get_outfit_details", { outfitId: pickedOutfit });
      await applyAvatar(details, t("Outfit applied"));
    } catch (e) {
      store.addToast(errorToastText(e, t));
    } finally {
      setBusy(null);
    }
  }

  async function applyJson() {
    if (jsonError || !json.trim() || busy) return;
    setBusy("json");
    try {
      await applyAvatar(JSON.parse(json), t("Avatar applied"));
    } catch (e) {
      store.addToast(errorToastText(e, t));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <DialogSection title="Outfits">
        <div className="dlg-stack">
          <p className="dlg-note">{t("Copy an outfit from any user, including this one, onto this account.")}</p>
          <div className="dlg-inline au-narrow">
            <div className="dlg-grow">
              <UtilInput value={outfitUser} onChange={setOutfitUser} placeholder="Username" masked={store.hideUsernames} />
            </div>
            <UtilButton onClick={loadOutfits} disabled={busy === "load"}>
              Load Outfits
            </UtilButton>
          </div>
          {outfits &&
            (outfits.length > 0 ? (
              <>
                <ul className="dlg-list au-list-tall" aria-label={t("Outfits")}>
                  {outfits.map((outfit) => (
                    <li key={outfit.id}>
                      <button
                        type="button"
                        className="dlg-list-item"
                        aria-pressed={pickedOutfit === outfit.id}
                        onClick={() => setPickedOutfit(outfit.id)}
                      >
                        {outfit.name}
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="dlg-inline">
                  <UtilButton onClick={wearOutfit} disabled={pickedOutfit === null || busy === "wear"}>
                    Wear Outfit
                  </UtilButton>
                </div>
              </>
            ) : (
              <p className="dlg-note">{t("This account has no outfits")}</p>
            ))}
        </div>
      </DialogSection>

      {AvatarWardrobe && !lockedByLicence.includes("avatar_wardrobe") ? (
        <Suspense fallback={null}>
          <AvatarWardrobe account={account} onLocked={() => lock("avatar_wardrobe")} />
        </Suspense>
      ) : (
        <LockedAvatarSection title="Wardrobe" feature="avatar_wardrobe" />
      )}

      {OutfitCodeSection && !lockedByLicence.includes("outfit_codes") ? (
        <Suspense fallback={null}>
          <OutfitCodeSection account={account} onLocked={() => lock("outfit_codes")} />
        </Suspense>
      ) : (
        <LockedAvatarSection title="Outfit code" feature="outfit_codes" />
      )}

      <DialogSection title="Avatar as JSON">
        <div className="dlg-stack">
          <textarea
            value={json}
            onChange={(event) => setJson(event.target.value)}
            aria-label={t("Avatar as JSON")}
            aria-invalid={jsonError ? true : undefined}
            placeholder='{"assets":[{"id":1818}]}'
            spellCheck={false}
            className="ui-field au-about-field dlg-mono"
          />
          {jsonError && (
            <p className="dlg-error" role="alert">
              {jsonError}
            </p>
          )}
          <p className="dlg-note">
            {t(
              "Looking for an item by name instead? Use Wear Outfit above — it lists outfits by name and builds this JSON for you."
            )}
          </p>
          <div className="dlg-inline">
            <UtilButton onClick={applyJson} disabled={Boolean(jsonError) || !json.trim() || busy === "json"}>
              Apply Avatar JSON
            </UtilButton>
          </div>
        </div>
      </DialogSection>

      {children}
    </>
  );
}
