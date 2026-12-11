import { ProLockedSetting } from "../ProLockedSetting";

/**
 * A imagem de fundo PRO travada (build grátis e PRO sem key ativa): visível,
 * desligada, o upgrade num clique. Não lê nem grava nada: a imagem que a pessoa
 * escolheu fica guardada como está.
 */
export function BackgroundLockedRow() {
  return (
    <ProLockedSetting
      feature="custom_gradient"
      label="Background image"
      description="Use your own picture as the app background, and match the accent colour to it."
      testId="theme-background-locked"
    />
  );
}
