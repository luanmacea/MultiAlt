import { lazy, Suspense, useState } from "react";
import { Loader2, Pencil, Play, Plus, X } from "lucide-react";
import { useTr } from "../../i18n/text";
import { useConfirm } from "../../hooks/usePrompt";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProBadge } from "../../pro/ProBadge";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { Button } from "../ui/Button";
import type { FavoriteGame, VipServer } from "./types";
import { loadFavorites, makeVipId } from "./types";
import type { PersistFavorites } from "./useFavorites";

// Conferir os links VIP (PRO): só a build PRO carrega estas peças.
const VipLinkStatusLine = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.VipLinkStatusLine })))
  : null;
const VipCheckNowButton = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.VipCheckNowButton })))
  : null;

/**
 * O texto colado em "Private server link or VIP code" parece plausível?
 *
 * O Rust (`extract_private_server_link_code` em
 * `src-tauri/src/commands/launch_shared.rs`, e `normalize_private_server_link_code`
 * em `api/roblox/private_links.rs`) aceita quase qualquer string não-vazia como
 * código literal — inclusive um código puro sem prefixo `vip:` e sem formato de
 * URL (ver o teste `normalize_private_server_link_code("  plain-code  ")`).
 * Então não dá para inventar uma regra de formato nova aqui sem brigar com o
 * que o Rust já aceita: a validação do front só rejeita o que é claramente
 * OUTRA coisa — vazio, texto com espaço no meio (link/código nunca tem) ou sem
 * nenhum caractere alfanumérico.
 *
 * O prefixo `vip:` (convenção de Job ID VIP do projeto) é descontado antes do
 * teste de espaço, porque o próprio Rust aceita espaço logo depois dele
 * (`extract_private_server_link_code("VIP:  ABC%20123 ")`).
 */
export function isPlausibleVipLink(text: string): boolean {
  let value = text.trim();
  if (!value) return false;

  const vipPrefix = value.match(/^vip:\s*/i);
  if (vipPrefix) value = value.slice(vipPrefix[0].length);
  if (!value) return false;

  if (/\s/.test(value)) return false;
  if (!/[a-z0-9]/i.test(value)) return false;
  return true;
}

export interface FavoriteVipPanelProps {
  game: FavoriteGame;
  persist: PersistFavorites;
  addToast: (msg: string) => void;
  /** "Join Game": o servidor público do jogo. */
  onJoinGame: () => void;
  /** "Join" de um VIP salvo. */
  onJoinVip: (vip: VipServer) => void;
  /**
   * Conferência do link antes de salvar, pelo `resolve_join_link` (a Choose
   * Game passa; o Server List não tem conta à mão). Devolve a frase de erro, ou
   * `null` quando o link serve. Não conseguir conferir (sem rede, código puro
   * antigo) nunca impede de salvar: só o que o parser **reconhece** como outra
   * coisa é recusado.
   */
  validateLink?: (link: string) => Promise<string | null>;
  /**
   * Mostra o "Join Game" do servidor público no topo (o balão dos Favoritos). A página do jogo já tem o Play e
   * passa `false`.
   */
  showJoinGame?: boolean;
}

type Draft = { mode: "add" } | { mode: "edit"; vipId: string };

/**
 * O conteúdo do balão de um favorito: "Join Game" (público), os VIPs salvos
 * com "Join", editar e remover, e o formulário para adicionar ou editar um.
 *
 * Era tudo do `FavoritesTab`; saiu daqui para a fileira Favorites da aba
 * Games (Choose Game) usar o mesmo balão — foi a camada de ações do card nova
 * engolindo o clique que escondeu este balão (13/11/2026).
 */
export function FavoriteVipPanel({ game, persist, addToast, onJoinGame, onJoinVip, validateLink, showJoinGame = true }: FavoriteVipPanelProps) {
  const t = useTr();
  const confirm = useConfirm();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftLink, setDraftLink] = useState("");
  const [draftName, setDraftName] = useState("");
  const [draftError, setDraftError] = useState("");
  const [checking, setChecking] = useState(false);
  const vips = game.vipServers ?? [];

  function openDraft(next: Draft, link = "", name = "") {
    setDraft(next);
    setDraftLink(link);
    setDraftName(name);
    setDraftError("");
  }

  function closeDraft() {
    setDraft(null);
    setDraftLink("");
    setDraftName("");
    setDraftError("");
    setChecking(false);
  }

  /**
   * Era `prompt()` do link seguido de `prompt()` do nome: cancelar o segundo
   * (o nome, opcional) jogava fora o link que a pessoa acabou de digitar no
   * primeiro. É um formulário inline no próprio balão — os dois campos
   * juntos — e o link é validado antes de salvar, não só lá no launch.
   */
  async function handleSave() {
    if (!draft || checking) return;
    const link = draftLink.trim();
    if (!isPlausibleVipLink(link)) {
      setDraftError(t("That doesn't look like a private server link or VIP code."));
      return;
    }
    if (validateLink) {
      setChecking(true);
      let problem: string | null = null;
      try {
        problem = await validateLink(link);
      } catch {
        problem = null;
      }
      setChecking(false);
      if (problem) {
        setDraftError(problem);
        return;
      }
    }

    const current = loadFavorites().find((f) => f.placeId === game.placeId) ?? game;
    const currentVips = current.vipServers ?? [];
    if (draft.mode === "add") {
      const name = draftName.trim() || `${t("VIP")} ${currentVips.length + 1}`;
      const newVip: VipServer = { id: makeVipId(), name, link };
      // Jogo que ainda não é favorito (a página do jogo): o link salvo o põe nos Favoritos, que é onde os VIPs moram.
      const saved = persist((list) =>
        list.some((f) => f.placeId === game.placeId)
          ? list.map((f) =>
              f.placeId === game.placeId
                ? { ...f, vipServers: [...(f.vipServers ?? []), newVip], privateServer: undefined }
                : f
            )
          : [...list, { ...game, addedAt: Date.now(), vipServers: [newVip], privateServer: undefined }]
      );
      if (!saved) return;
      addToast(t("VIP server added"));
    } else {
      const before = currentVips.find((v) => v.id === draft.vipId);
      if (!before) {
        closeDraft();
        return;
      }
      const name = draftName.trim() || before.name;
      // Trocar o link tira o antigo da lista: é uma troca pedida pela pessoa,
      // e o `updateFavorites` só a aceita assim.
      const saved = persist(
        (list) =>
          list.map((f) =>
            f.placeId === game.placeId
              ? {
                  ...f,
                  vipServers: (f.vipServers ?? []).map((v) => (v.id === draft.vipId ? { ...v, name, link } : v)),
                  privateServer: undefined,
                }
              : f
          ),
        { userDelete: link !== before.link }
      );
      if (!saved) return;
      addToast(t("VIP server saved"));
    }
    closeDraft();
  }

  async function handleRemoveVip(vip: VipServer) {
    const ok = await confirm(
      t(
        'Remove the VIP server "{{name}}" from "{{game}}"? Its link is deleted from this computer and cannot be recovered.',
        { name: vip.name || t("VIP"), game: game.name }
      ),
      true
    );
    if (!ok) return;
    const saved = persist(
      (list) =>
        list.map((f) =>
          f.placeId === game.placeId
            ? { ...f, vipServers: (f.vipServers ?? []).filter((v) => v.id !== vip.id), privateServer: undefined }
            : f
        ),
      { userDelete: true }
    );
    if (!saved) return;
    if (draft?.mode === "edit" && draft.vipId === vip.id) closeDraft();
    addToast(t("VIP server removed"));
  }

  const form = (
    <div className="gl-vip-form">
      <input
        autoFocus
        value={draftLink}
        onChange={(e) => {
          setDraftLink(e.target.value);
          if (draftError) setDraftError("");
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") void handleSave();
          if (e.key === "Escape") {
            e.preventDefault();
            closeDraft();
          }
        }}
        placeholder={t("Private server link or VIP code")}
        aria-label={t("Private server link or VIP code")}
        aria-invalid={draftError ? true : undefined}
        className="ui-field ui-field-sm gl-mono"
        spellCheck={false}
        autoComplete="off"
      />
      <input
        value={draftName}
        onChange={(e) => setDraftName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void handleSave();
          if (e.key === "Escape") {
            e.preventDefault();
            closeDraft();
          }
        }}
        placeholder={t("Name for this server (optional)")}
        aria-label={t("Name for this server (optional)")}
        className="ui-field ui-field-sm"
        autoComplete="off"
      />
      {draftError && <p className="gl-error">{draftError}</p>}
      <div className="gl-vip-form-actions">
        <Button size="sm" variant="tinted" onClick={() => void handleSave()} disabled={checking}>
          {checking ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : null}
          {checking ? t("Checking link...") : t("Save")}
        </Button>
        <Button size="sm" variant="ghost" onClick={closeDraft}>
          {t("Cancel")}
        </Button>
      </div>
    </div>
  );

  return (
    <>
      {showJoinGame ? (
        <Button variant="brand" onClick={onJoinGame} className="w-full justify-center">
          <Play size={13} fill="currentColor" strokeWidth={0} aria-hidden="true" />
          {t("Join Game")}
        </Button>
      ) : null}

      {vips.length > 0 && (
        <section className="gl-vips" aria-label={t("VIP servers")}>
          <div className="gl-vips-head">
            <h4 className="gl-vips-title">{t("VIP servers")}</h4>
            {VipCheckNowButton ? (
              <Suspense fallback={null}>
                <VipCheckNowButton />
              </Suspense>
            ) : (
              <button
                type="button"
                data-testid="vip-check-locked"
                className="gl-vip-check-now"
                onClick={() => openUpgradeDialog("vip_link_check")}
                title={t("Check automatically whether these links still work")}
              >
                {t("Check links")}
                <ProBadge />
              </button>
            )}
          </div>
          <ul className="gl-vips-list">
            {vips.map((vip) =>
              draft?.mode === "edit" && draft.vipId === vip.id ? (
                <li key={vip.id}>{form}</li>
              ) : (
                <li key={vip.id} className="gl-vip" title={vip.link}>
                  <div className="gl-vip-text">
                    <div className="gl-vip-name">{vip.name}</div>
                    <div className="gl-vip-link">{vip.link}</div>
                    {VipLinkStatusLine ? (
                      <Suspense fallback={null}>
                        <VipLinkStatusLine
                          link={vip.link}
                          favoritePlaceId={game.placeId}
                          onEdit={() => openDraft({ mode: "edit", vipId: vip.id }, vip.link, vip.name)}
                          onRemove={() => void handleRemoveVip(vip)}
                        />
                      </Suspense>
                    ) : null}
                  </div>
                  <Button
                    size="sm"
                    variant="tinted"
                    onClick={() => onJoinVip(vip)}
                    aria-label={t("Join {{name}}", { name: vip.name })}
                  >
                    {t("Join")}
                  </Button>
                  <button
                    type="button"
                    onClick={() => openDraft({ mode: "edit", vipId: vip.id }, vip.link, vip.name)}
                    title={t("Edit")}
                    aria-label={t("Edit {{name}}", { name: vip.name })}
                    className="gl-vip-icon"
                  >
                    <Pencil size={13} strokeWidth={2} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void handleRemoveVip(vip);
                    }}
                    title={t("Remove")}
                    aria-label={t("Remove {{name}}", { name: vip.name })}
                    className="gl-vip-icon gl-vip-remove"
                  >
                    <X size={14} strokeWidth={2} aria-hidden="true" />
                  </button>
                </li>
              )
            )}
          </ul>
        </section>
      )}

      {draft?.mode === "add" ? (
        form
      ) : (
        <button type="button" onClick={() => openDraft({ mode: "add" })} className="gl-add">
          <Plus size={14} strokeWidth={2} aria-hidden="true" />
          {t("Add VIP Server")}
        </button>
      )}
    </>
  );
}
