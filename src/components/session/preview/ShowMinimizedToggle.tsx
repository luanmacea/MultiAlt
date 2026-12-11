// "Show minimized accounts" ao lado das abas Simplified/Detailed/Compact
// (dono, 06/12/2026). Liga `Session.LiveMinimized`: a conta minimizada também
// mostra a imagem, com a técnica da Live (janela restaurada invisível enquanto
// a Sessão está na tela). Desligado por padrão; grátis nas duas builds.
import { useId } from "react";
import { useTr } from "../../../i18n/text";
import { useStore } from "../../../store";
import { LIVE_MINIMIZED_SETTING } from "./previewLayout";

export function ShowMinimizedToggle() {
  const t = useTr();
  const store = useStore();
  const labelId = useId();
  const hintId = useId();
  const { section, key } = LIVE_MINIMIZED_SETTING;
  const checked = store.settings?.[section]?.[key] === "true";
  const flip = () => void store.updateSetting(section, key, checked ? "false" : "true");
  return (
    <div className="sp-minimized-toggle" data-testid="session-show-minimized">
      <div
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={hintId}
        tabIndex={0}
        onClick={flip}
        onKeyDown={(e) => {
          if (e.key !== " " && e.key !== "Enter") return;
          e.preventDefault();
          flip();
        }}
        className="sp-minimized-switch"
      >
        <span className="ui-switch shrink-0" aria-hidden="true" data-on={checked ? "true" : "false"} />
        <span id={labelId}>{t("Show minimized accounts")}</span>
      </div>
      <span id={hintId} className="sp-minimized-hint">
        {t("Makes the PC heavier: a minimized window uses less.")}
      </span>
    </div>
  );
}
