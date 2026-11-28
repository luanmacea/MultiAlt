import { ProLockedSetting } from "../ProLockedSetting";

/**
 * O degradê PRO travado (build grátis e PRO sem key ativa): visível, desligado,
 * o upgrade num clique. Não lê nem grava nada — o degradê que a pessoa fez
 * fica guardado como está.
 */
export function GradientLockedRow() {
  return (
    <ProLockedSetting
      feature="custom_gradient"
      label="Custom gradient"
      description="Paint the app's background with your own gradient: pick 2 to 4 colors, the direction and the intensity, or let Surprise me find a palette that keeps every text readable."
      testId="theme-gradient-locked"
    />
  );
}
