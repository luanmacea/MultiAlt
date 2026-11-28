import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { AlertTriangle, KeyRound, LockKeyhole } from "lucide-react";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { Button } from "../ui/Button";
import { AppMark } from "./TitleBar";
import { ModalWindowControls } from "./ModalWindowControls";

type Method = "password" | "default";

/** Mínimo da senha do cofre (o backend confere de novo, depois de aparar). */
const MIN_PASSWORD_CHARS = 8;

/**
 * Escolha de como o `AccountData.json` é protegido: senha (Pass Lock) ou a
 * chave do aparelho. Na primeira execução é obrigatória; pelas Settings dá
 * para cancelar (botão ou Esc).
 *
 * A senha é validada aparada mas sai **como digitada** para
 * `store.applyEncryptionMethod`: quem apara é o backend, e os dois lados têm
 * de concordar, senão o cofre não abre mais.
 */
export function EncryptionSetupScreen() {
  const t = useTr();
  const store = useStore();
  const firstRun = store.encryptionSetupMode === "firstRun";
  const initialMethod: Method = firstRun || store.accountsEncrypted === true ? "password" : "default";

  const [method, setMethod] = useState<Method>(initialMethod);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  // Outra entrada na tela (modo ou método atual diferente) começa do zero.
  useEffect(() => {
    setMethod(initialMethod);
    setPassword("");
    setConfirmation("");
    setLocalError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.encryptionSetupMode, store.accountsEncrypted]);

  useEscapeStack(!firstRun, () => store.closeEncryptionSetup());

  function problemWith(): string | null {
    if (method !== "password") return null;
    const trimmed = password.trim();
    if (!trimmed) return t("Type a password first");
    if (trimmed.length < MIN_PASSWORD_CHARS) return t("The password needs 8 characters or more");
    if (password !== confirmation) return t("The two passwords are different");
    return null;
  }

  async function apply(event?: FormEvent) {
    event?.preventDefault();
    if (store.applyingEncryption) return;
    const problem = problemWith();
    setLocalError(problem);
    if (problem) return;
    try {
      if (method === "password") {
        await store.applyEncryptionMethod("password", password);
      } else {
        await store.applyEncryptionMethod("default", undefined);
      }
    } catch {
      // O store já pôs o motivo em `encryptionSetupError`.
    }
  }

  const currentMethod =
    store.accountsEncrypted === true
      ? t("In use now: password lock")
      : store.accountsEncrypted === false
        ? t("Current method: Device Key (no password)")
        : "";

  const footer = firstRun
    ? method === "password"
      ? t("This step is needed once, to protect the accounts you save.")
      : t("You can continue without a password: the vault is locked with this device key instead.")
    : method === "password"
      ? t("Settings lets you change this later.")
      : t("Removes the password and re-encrypts AccountData.json with this device key.");

  const shownError = localError ?? store.encryptionSetupError;

  return (
    <div className="vault-screen">
      <ModalWindowControls visible />

      <form className="unlock-stack" style={{ width: "min(520px, 100%)" }} onSubmit={(e) => void apply(e)}>
        <span className="unlock-mark">
          <AppMark size={48} radius={14} />
        </span>
        <h1 className="unlock-title">{firstRun ? t("Protect your accounts") : t("Change account protection")}</h1>
        <p className="unlock-subtitle">{t("Choose how AccountData.json is protected on this device.")}</p>
        {!firstRun && currentMethod ? <p className="unlock-subtitle mt-1">{currentMethod}</p> : null}

        <div className="unlock-card">
          <div className="grid gap-2 sm:grid-cols-2">
            <MethodChoice
              selected={method === "password"}
              onSelect={() => setMethod("password")}
              icon={<LockKeyhole size={16} strokeWidth={2} aria-hidden="true" />}
              title={t("Password lock (recommended)")}
              description={t("Use a password to encrypt AccountData.json. You'll enter it when MultiAlt starts.")}
            />
            <MethodChoice
              selected={method === "default"}
              onSelect={() => {
                // Trocar de método esquece o que foi digitado: nenhuma senha
                // sai com a chave do aparelho.
                setMethod("default");
                setPassword("");
                setConfirmation("");
                setLocalError(null);
              }}
              icon={<KeyRound size={16} strokeWidth={2} aria-hidden="true" />}
              title={t("No Password (Device Key)")}
              description={t(
                "AccountData.json is encrypted with a key stored on this device. No password to type, but a copy of the account file alone does not open your accounts."
              )}
            />
          </div>

          {method === "password" ? (
            <div className="grid gap-3">
              <label className="grid gap-1 text-[12.5px] font-semibold">
                <span>{t("Choose a password")}</span>
                <input
                  type="password"
                  className="ui-field"
                  autoComplete="new-password"
                  placeholder={t("Choose a password")}
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
              <label className="grid gap-1 text-[12.5px] font-semibold">
                <span>{t("Type the password again")}</span>
                <input
                  type="password"
                  className="ui-field"
                  autoComplete="new-password"
                  placeholder={t("Type the password again")}
                  value={confirmation}
                  onChange={(e) => setConfirmation(e.target.value)}
                />
              </label>
              <p className="text-[12px] text-[var(--ink-muted)]">{t("Use 8 characters or more.")}</p>
            </div>
          ) : (
            <div className="grid gap-2 rounded-[10px] border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-[12.5px] leading-[1.45] text-[var(--ink)]">
              <p>
                {t(
                  "Without a password the key sits in a file next to AccountData.json, protected by your Windows user. That stops an AccountData.json copied without that file and another user on this PC — but not a program running as you."
                )}
              </p>
              <p>
                {t(
                  "It also does not protect a leaked backup: the app's backup zip has to carry the key, or the backup could never be restored. Choose a password if you keep backups in cloud storage like OneDrive or Google Drive. You can change this later in Settings."
                )}
              </p>
            </div>
          )}

          {shownError ? (
            <div role="alert" className="vault-alert">
              <AlertTriangle size={14} strokeWidth={2} aria-hidden="true" />
              <span>{shownError}</span>
            </div>
          ) : null}

          <p className="text-[12px] text-[var(--ink-muted)]">{footer}</p>

          <div className="flex gap-2">
            {!firstRun ? (
              <Button className="flex-1" onClick={() => store.closeEncryptionSetup()}>
                {t("Cancel")}
              </Button>
            ) : null}
            <Button type="submit" variant="brand" className="unlock-submit flex-1" disabled={store.applyingEncryption}>
              {store.applyingEncryption ? t("Applying encryption...") : firstRun ? t("Continue") : t("Apply Encryption")}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}

/** Uma das duas escolhas de método (botão com `aria-pressed`). */
function MethodChoice({
  selected,
  onSelect,
  icon,
  title,
  description,
}: {
  selected: boolean;
  onSelect: () => void;
  icon: ReactNode;
  title: string;
  description: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={`grid gap-1 rounded-[12px] border px-3 py-2.5 text-start transition-colors ${
        selected
          ? "border-[var(--accent-color)] bg-[color-mix(in_srgb,var(--accent-color)_10%,transparent)]"
          : "theme-border hover:bg-[var(--panel-soft)]"
      }`}
    >
      <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--ink)]">
        {icon}
        {title}
      </span>
      <span className="text-[12px] leading-[1.4] text-[var(--ink-muted)]">{description}</span>
    </button>
  );
}
