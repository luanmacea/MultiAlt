import { useTr } from "../../i18n/text";
import { useEffect, useId, useRef, useState, type FocusEvent } from "react";
import { useStore } from "../../store";
import { ChevronDown, Globe, User, X } from "lucide-react";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { HOVER_CLOSE_DELAY_MS } from "../ui/hoverClose";
import { accountLabel, hideAccountAvatar } from "../../utils/accountName";
import type { Account } from "../../types";

/**
 * As contas do lote no cabeçalho da Choose Game, compactas: uma pilha de até
 * quatro rostos, "+N" e "7 accounts" (com uma conta só, o nome dela). Um chip
 * por conta quebrava linha com 7 contas e empurrava as abas para fora da tela;
 * a prévia tem sempre a mesma altura e não cresce com o lote.
 *
 * Passar o mouse (ou focar) abre a lista inteira — foto, nome e o "x" que tira
 * a conta do lote. Abrir não rouba o foco; o mouse pode entrar na lista (ela é
 * filha da área que abre), e o Escape fecha só a lista.
 */

/** Quantos rostos a prévia mostra antes do "+N". */
export const PREVIEW_FACES = 4;

export function previewFaces<T>(items: T[], max = PREVIEW_FACES): { shown: T[]; extra: number } {
  return { shown: items.slice(0, max), extra: Math.max(items.length - max, 0) };
}

/** Espera antes de abrir no hover (passar de raspão não abre) e antes de fechar. */
const OPEN_DELAY_MS = 250;
const CLOSE_DELAY_MS = HOVER_CLOSE_DELAY_MS;

export function SelectedAccountsPreview({
  accounts,
  onRemove,
  webviewUserId,
  onPickWebview,
}: {
  accounts: Account[];
  /** Tira a conta do lote; a última não sai (o botão fica desligado). */
  onRemove: (userId: number) => void;
  /**
   * PRO: a conta com a sessão aberta na aba Webview. Só vem junto de
   * `onPickWebview`; sem ele (edição grátis) a lista é a de sempre.
   */
  webviewUserId?: number;
  /** Clicar na linha (fora do "x") usa essa conta no site. */
  onPickWebview?: (userId: number) => void;
}) {
  const t = useTr();
  const store = useStore();
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listId = useId();
  const hideAvatars = hideAccountAvatar(store);

  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const later = (next: boolean, ms: number) => {
    clear();
    timer.current = setTimeout(() => setOpen(next), ms);
  };
  useEffect(() => clear, []);
  useEscapeStack(open, () => {
    clear();
    setOpen(false);
  });

  const { shown, extra } = previewFaces(accounts);
  const names = accounts.map((a) => accountLabel(a, store));
  const label = accounts.length === 1 ? names[0] : t("{{count}} accounts", { count: accounts.length });
  const canRemove = accounts.length > 1;

  function face(account: Account, className: string) {
    const src = hideAvatars ? undefined : store.avatarUrls.get(account.UserID);
    return src ? (
      <img src={src} alt="" draggable={false} className={className} />
    ) : (
      <span className={className} aria-hidden="true">
        <User size={11} strokeWidth={2} />
      </span>
    );
  }

  function handleBlur(e: FocusEvent<HTMLDivElement>) {
    const next = e.relatedTarget as Node | null;
    if (next && e.currentTarget.contains(next)) return;
    // Tirar uma conta some com o botão focado (o foco cai no nada): com o mouse
    // em cima, quem fecha é o mouse sair.
    if (!next && e.currentTarget.matches?.(":hover")) return;
    later(false, 0);
  }

  return (
    <div
      className="cg-accts"
      data-open={open || undefined}
      onMouseEnter={() => later(true, open ? 0 : OPEN_DELAY_MS)}
      onMouseLeave={() => later(false, CLOSE_DELAY_MS)}
      onFocus={() => {
        clear();
        setOpen(true);
      }}
      onBlur={handleBlur}
    >
      <button
        type="button"
        data-testid="cg-accounts-trigger"
        className="cg-accts-trigger"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={t("Selected accounts: {{names}}", { names: names.join(", ") })}
        onClick={() => {
          clear();
          setOpen((was) => !was);
        }}
      >
        <span className="cg-accts-stack" aria-hidden="true">
          {shown.map((account) => (
            <span key={account.UserID} className="cg-accts-face">
              {face(account, "cg-accts-img")}
            </span>
          ))}
          {extra > 0 && <span className="cg-accts-face cg-accts-more">+{extra}</span>}
        </span>
        <span className="cg-accts-label">{label}</span>
        <ChevronDown size={13} strokeWidth={2} aria-hidden="true" className="cg-accts-chevron" />
      </button>

      {open && (
        <div id={listId} data-testid="cg-accounts-list" className="cg-accts-pop" role="group" aria-label={t("Selected accounts")}>
          <ul className="cg-accts-list">
            {accounts.map((account, i) => (
              <li key={account.UserID} className="cg-accts-item">
                {onPickWebview ? (
                  <button
                    type="button"
                    className="cg-accts-pick"
                    data-active={account.UserID === webviewUserId || undefined}
                    aria-pressed={account.UserID === webviewUserId}
                    title={t("Use on the website")}
                    onClick={() => onPickWebview(account.UserID)}
                  >
                    {face(account, "cg-accts-item-img")}
                    <span className="cg-accts-item-name">{names[i]}</span>
                    {account.UserID === webviewUserId && (
                      <span className="cg-accts-web" role="img" aria-label={t("Signed in on the website")} title={t("Signed in on the website")}>
                        <Globe size={13} strokeWidth={2} aria-hidden="true" />
                      </span>
                    )}
                  </button>
                ) : (
                  <>
                    {face(account, "cg-accts-item-img")}
                    <span className="cg-accts-item-name">{names[i]}</span>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => onRemove(account.UserID)}
                  disabled={!canRemove}
                  aria-label={t("Remove {{name}} from this launch", { name: names[i] })}
                  title={canRemove ? t("Remove from this launch") : t("Keep at least one account selected")}
                  className="cg-accts-x"
                >
                  <X size={12} strokeWidth={2.2} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
