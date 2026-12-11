import type { UseSettingsReturn } from "../../../hooks/useSettings";
import { useTr } from "../../../i18n/text";
import { Button } from "../../ui/Button";
import { SettingRow } from "../settingsLayout";
import { InfoTip } from "../../afk-mode/AfkShell";
import { generalKey, type OptimizationProfileId } from "./profileKeys";

/**
 * Os tetos do FPS em um clique (grátis, RAM+ onda 5). O teto vale pelo
 * `FramerateCap` do GlobalBasicSettings_13.xml (o Roblox recusa a FastFlag de
 * FPS), que aceita qualquer número: 5 e 10 servem para alt parada (o Easy setup
 * já grava 5 no plano "bare" e 1 na eficiência extrema). 144 e 240 saíram a
 * pedido do dono (07/12/2026): quem joga a mais de 120 usa o campo de FPS das
 * configurações. Nada de "ilimitado" aqui.
 */
export const QUICK_FPS_VALUES = [5, 10, 30, 60, 120] as const;

export function QuickFps({
  s,
  profile,
  stacked = false,
  infoTip = false,
}: {
  s: UseSettingsReturn;
  profile: OptimizationProfileId;
  /**
   * Botões embaixo do texto em vez de ao lado: para cartões estreitos (aba
   * Session settings), onde lado a lado a descrição virava uma palavra por linha.
   */
  stacked?: boolean;
  /** A descrição atrás de um (i) ao lado do nome, para a aba Session settings. */
  infoTip?: boolean;
}) {
  const t = useTr();
  const unlocked = s.getBool("General", generalKey(profile, "UnlockFPS"));
  const current = s.getNumber("General", generalKey(profile, "MaxFPSValue"), 120);

  function pick(fps: number) {
    s.setBool("General", generalKey(profile, "UnlockFPS"), true);
    s.setNumber("General", generalKey(profile, "MaxFPSValue"), fps);
  }

  const buttons = (
    <div className="flex flex-wrap gap-1.5" data-testid="quick-fps-buttons">
      {QUICK_FPS_VALUES.map((fps) => {
        const active = unlocked && current === fps;
        return (
          <Button
            key={fps}
            size="sm"
            variant={active ? "tinted" : "secondary"}
            aria-pressed={active}
            onClick={() => pick(fps)}
          >
            {t("{{fps}} FPS", { fps })}
          </Button>
        );
      })}
    </div>
  );

  const label = t("FPS in one click");
  const description = t("Turns on Unlock FPS with this cap. Applies on the next launch.");
  return (
    <SettingRow
      label={
        infoTip ? (
          <span className="inline-flex items-center gap-1">
            {label}
            <InfoTip text={description} />
          </span>
        ) : (
          label
        )
      }
      description={infoTip ? undefined : description}
      control={stacked ? undefined : buttons}
      below={stacked ? buttons : undefined}
    />
  );
}
