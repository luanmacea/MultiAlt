import { useTr } from "../../../i18n/text";
import { useStore } from "../../../store";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import type { Account } from "../../../types";
import { DialogSection } from "../../ui/Dialog";
import { UtilButton } from "../../ui/UtilButton";
import { UtilInput } from "../../ui/UtilInput";
import { errorToastText, parseUniverseIdInput } from "./helpers";

interface UniversePlace {
  id: number;
  name: string;
}

/**
 * A aba Places: lista os lugares de um jogo pelo Universe ID (ou por um link
 * que o traga) e põe o escolhido como Place ID do lançamento.
 */
export function PlacesTab({ account }: { account: Account }) {
  const t = useTr();
  const store = useStore();
  const [input, setInput] = useState("");
  const [places, setPlaces] = useState<UniversePlace[] | null>(null);
  const [loading, setLoading] = useState(false);

  async function loadPlaces() {
    const universeId = parseUniverseIdInput(input);
    if (universeId === null) {
      // Nunca falha em silêncio: diz o que faltou.
      store.addToast(
        t(
          "Couldn't find a Universe ID in \"{{input}}\". Paste a numeric Universe ID, or a link containing universeId=....",
          { input: input.trim() }
        )
      );
      return;
    }
    setLoading(true);
    try {
      const list = await invoke<UniversePlace[]>("get_universe_places", { universeId, userId: account.UserID });
      setPlaces(Array.isArray(list) ? list : []);
    } catch (e) {
      store.addToast(errorToastText(e, t));
    } finally {
      setLoading(false);
    }
  }

  function pickPlace(place: UniversePlace) {
    store.setPlaceId(String(place.id));
    store.addToast(t("The place is now {{id}}", { id: place.id }));
  }

  return (
    <>
      <DialogSection title="Universe">
        <div className="dlg-stack">
          <p className="dlg-note">
            {t("List the places of a game by its Universe ID, then pick one to set it as the Place ID for launching.")}
          </p>
          <div className="dlg-inline au-narrow">
            <div className="dlg-grow">
              <UtilInput
                value={input}
                onChange={setInput}
                placeholder="Universe ID"
                onKeyDown={(event) => {
                  if (event.key === "Enter") void loadPlaces();
                }}
              />
            </div>
            <UtilButton onClick={loadPlaces} disabled={loading}>
              Load Places
            </UtilButton>
          </div>
        </div>
      </DialogSection>

      {places && (
        <DialogSection title="Places">
          {places.length > 0 ? (
            <ul className="dlg-list au-list-tall" aria-label={t("Places")}>
              {places.map((place) => (
                <li key={place.id}>
                  <button type="button" className="dlg-list-item" onClick={() => pickPlace(place)}>
                    <span className="min-w-0 truncate">{place.name}</span>
                    <span className="dlg-mono text-[var(--ink-muted)]">{place.id}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="dlg-note">{t("No places found")}</p>
          )}
        </DialogSection>
      )}
    </>
  );
}
