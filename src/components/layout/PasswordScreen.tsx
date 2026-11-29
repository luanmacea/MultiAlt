import { useEffect, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, LockKeyhole } from "lucide-react";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import { IS_PRO_BUILD } from "../../pro/edition";
import { lockErrorText, lockWaitSeconds, lockWaitText } from "../../utils/inactivityLock";
import { Button } from "../ui/Button";
import { AppMark } from "./TitleBar";
import { ModalWindowControls } from "./ModalWindowControls";
import { normalizeUnlockBackdropStyle, UnlockBackdrop } from "./UnlockBackdrop";
import { ForgotPasswordDialog } from "./ForgotPasswordDialog";

/** Resposta do `remembered_unlock_state`. */
interface RememberState {
  supported: boolean;
  active: boolean;
  defaultHours?: number;
}

/**
 * A tela de senha. Duas entradas:
 * - `unlock` (boot): destranca o cofre pela ação `store.unlock`, com a opção de
 *   "lembrar de mim" quando o sistema protege a senha guardada;
 * - `lock` (trancado por inatividade, dentro do `LockOverlay`): só confere a
 *   senha (`store.unlockApp`), sem reler contas nem parar nada por baixo.
 *
 * A senha vai **como digitada** para a ação do store (quem apara é o backend)
 * e nunca para `invoke`, log ou toast.
 */
export function PasswordScreen({ mode = "unlock" }: { mode?: "unlock" | "lock" }) {
  const t = useTr();
  const store = useStore();
  const locking = mode === "lock";

  const [password, setPassword] = useState("");
  const [rememberHours, setRememberHours] = useState<number | null>(null);
  const [remember, setRemember] = useState(false);
  const [checking, setChecking] = useState(false);
  const [lockError, setLockError] = useState<string | null>(null);
  // Fim da espera depois de senhas erradas (hora local), para o aviso contar
  // para trás. É só aviso: quem recusa a senha durante a espera é o backend.
  const [waitUntil, setWaitUntil] = useState<number | null>(null);
  const [, setTick] = useState(0);
  // "Forgot password? Start over": só no boot. Trancado por inatividade, as
  // contas estão abertas por baixo e não há o que recomeçar.
  const [forgotOpen, setForgotOpen] = useState(false);

  useEffect(() => {
    if (waitUntil === null) return;
    const timer = window.setInterval(() => {
      if (Date.now() >= waitUntil) setWaitUntil(null);
      else setTick((n) => n + 1);
    }, 250);
    return () => window.clearInterval(timer);
  }, [waitUntil]);

  // Só no boot: o sistema consegue guardar a senha protegida? A caixa sempre
  // chega desmarcada — se um lembrete existisse e valesse, esta tela nem
  // apareceria.
  useEffect(() => {
    if (locking) return;
    let alive = true;
    invoke<RememberState>("remembered_unlock_state")
      .then((state) => {
        if (alive && state?.supported) setRememberHours(state.defaultHours ?? 24);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [locking]);

  const busy = locking ? checking : store.unlocking;
  const waitLeft = waitUntil === null ? null : Math.max(1, Math.ceil((waitUntil - Date.now()) / 1000));
  const error = locking ? (waitLeft !== null ? lockWaitText(waitLeft, t) : lockError) : store.error;

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!password || busy) return;
    if (!locking) {
      await store.unlock(password, remember && rememberHours !== null ? rememberHours : undefined);
      return;
    }
    setChecking(true);
    try {
      const failure = await store.unlockApp(password);
      if (failure === null) {
        setPassword("");
        setLockError(null);
        setWaitUntil(null);
      } else {
        const wait = lockWaitSeconds(failure);
        setWaitUntil(wait === null ? null : Date.now() + wait * 1000);
        setLockError(wait === null ? lockErrorText(failure, t) : null);
      }
    } finally {
      setChecking(false);
    }
  }

  const backdrop = normalizeUnlockBackdropStyle(store.settings?.General?.RestrictedBackgroundStyle);

  return (
    <div className="vault-screen">
      <UnlockBackdrop style={backdrop} />
      <ModalWindowControls visible />

      <div className="vault-brand">
        <AppMark size={20} />
        <span>MultiAlt</span>
        {IS_PRO_BUILD ? <span className="text-[11px] font-bold text-[var(--accent-color)]">PRO</span> : null}
      </div>

      <form className="unlock-stack" onSubmit={(e) => void submit(e)}>
        <span className="unlock-mark">
          <AppMark size={56} radius={16} />
        </span>
        <h1 className="unlock-title">{locking ? t("MultiAlt is locked") : t("Restricted Access")}</h1>
        <p className="unlock-subtitle">
          {locking
            ? t("Locked after a while without use. Enter your password to continue; everything you started keeps running.")
            : t("Type your password to unlock")}
        </p>

        <div className="unlock-card">
          <label className="unlock-field">
            <LockKeyhole size={16} strokeWidth={2} aria-hidden="true" />
            <input
              type="password"
              className="ui-field unlock-input"
              aria-label={t("Password")}
              placeholder={t("Password")}
              autoComplete="current-password"
              autoFocus
              value={password}
              aria-invalid={error ? "true" : undefined}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>

          {!locking && rememberHours !== null ? (
            <label className="unlock-remember">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              <span>{t("Keep me signed in for {{hours}} hours on this computer", { hours: rememberHours })}</span>
            </label>
          ) : null}

          {error ? (
            <div role="alert" className="vault-alert">
              <AlertTriangle size={14} strokeWidth={2} aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : null}

          <Button type="submit" variant="brand" className="unlock-submit" disabled={!password || busy}>
            {busy ? t("Unlocking...") : t("Continue")}
          </Button>

          {!locking ? (
            <button type="button" className="unlock-forgot" onClick={() => setForgotOpen(true)}>
              {t("Forgot password? Start over")}
            </button>
          ) : null}
        </div>
      </form>

      {!locking ? <ForgotPasswordDialog open={forgotOpen} onClose={() => setForgotOpen(false)} /> : null}
    </div>
  );
}
