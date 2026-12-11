import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, EyeOff, MonitorX } from "lucide-react";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProBadge } from "../../pro/ProBadge";
import { ProLockedMenuItem } from "../../pro/ProLockedMenuItem";
import { Button } from "../ui/Button";
import { Tooltip } from "../ui/Tooltip";

/** Classe do rótulo que some (vira só leitor de tela) quando a barra encolhe. */
const SHRINK_LABEL = "@max-[52rem]:sr-only";

/**
 * Modo streamer (lote RAM+, onda 1): um clique esconde os nomes e, na PRO com
 * licença, tira o MultiAlt das gravações (`hide_from_capture`). Desligar
 * devolve o que estava antes (`store.setStreamerMode`). Ocupa o lugar do antigo
 * "Names shown/hidden" da barra — nada de botão novo — e a seta ao lado abre o
 * que ele esconde, com "Hide names only" para quem só quer os nomes.
 *
 * A parte de gravações é PRO: aparece travada com o selo na grátis e com o
 * selo também na PRO (regra do dono, 14/11/2026).
 */
export function StreamerModeButton() {
  const store = useStore();
  const t = useTr();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const on = store.streamerMode;
  const capturePart = store.settings?.General?.StreamerHidesCapture !== "false";

  useEscapeStack(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const hint = on
    ? t("Streamer mode is on. Click to put back what was on before.")
    : IS_PRO_BUILD
      ? t("Hide the account names and keep MultiAlt out of recordings and streams, in one click.")
      : t("Hide the account names for screenshots and streams, in one click.");

  return (
    <div ref={wrapRef} className="relative flex items-center">
      <Tooltip content={hint} side="bottom">
        <Button
          size="sm"
          variant="ghost"
          data-tour="toolbar-names"
          data-testid="streamer-mode"
          aria-pressed={on}
          onClick={() => void store.setStreamerMode(!on)}
        >
          <span aria-hidden="true" className="ui-switch" data-on={on ? "true" : "false"} />
          <span className={SHRINK_LABEL}>{t("Streamer mode")}</span>
        </Button>
      </Tooltip>
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("What streamer mode hides")}
        data-testid="streamer-mode-menu"
        onClick={() => setOpen((v) => !v)}
        className="!w-6 -ms-1"
      >
        <ChevronDown size={13} aria-hidden="true" className={`transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
      </Button>
      {open ? (
        <div
          role="menu"
          aria-label={t("What streamer mode hides")}
          className="ui-popover absolute end-0 top-full z-50 mt-1.5 w-72 p-1.5 animate-scale-in"
        >
          <div className="ui-menu-heading">{t("Streamer mode hides")}</div>
          <div className="ui-menu-item cursor-default" aria-disabled="true">
            <EyeOff size={15} strokeWidth={1.8} aria-hidden="true" />
            <span className="flex-1">{t("Account names")}</span>
            <Check size={13} strokeWidth={2.6} aria-hidden="true" className="theme-muted" />
          </div>
          {IS_PRO_BUILD ? (
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={capturePart}
              onClick={() => void store.updateSetting("General", "StreamerHidesCapture", capturePart ? "false" : "true")}
              className="ui-menu-item"
            >
              <MonitorX size={15} strokeWidth={1.8} aria-hidden="true" />
              <span className="flex flex-1 items-center gap-1.5">
                {t("MultiAlt in recordings and streams")}
                <ProBadge feature="hide_from_capture" />
              </span>
              <span aria-hidden="true" className={`acct-check ${capturePart ? "is-checked" : ""}`}>
                {capturePart && <Check size={12} strokeWidth={3.2} />}
              </span>
            </button>
          ) : (
            <ProLockedMenuItem
              feature="hide_from_capture"
              icon={<MonitorX size={15} strokeWidth={1.8} aria-hidden="true" />}
              label={t("MultiAlt in recordings and streams")}
              onOpen={() => setOpen(false)}
            />
          )}
          <div role="separator" className="ui-menu-sep" />
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={store.hideUsernames}
            onClick={() => store.setHideUsernames(!store.hideUsernames)}
            className="ui-menu-item"
          >
            <EyeOff size={15} strokeWidth={1.8} aria-hidden="true" />
            <span className="flex-1">{t("Hide names only")}</span>
            <span aria-hidden="true" className={`acct-check ${store.hideUsernames ? "is-checked" : ""}`}>
              {store.hideUsernames && <Check size={12} strokeWidth={3.2} />}
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
