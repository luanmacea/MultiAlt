/**
 * Os números do "Find my maximum", da "Extreme efficiency" e das FastFlags de
 * desempenho do Easy setup. Grátis nas duas builds desde 07/12/2026 (decisão do
 * dono); de 14/11 a 07/12/2026 foram PRO e vinham só do servidor de licenças,
 * assinados com o passe (anti-crack). Agora moram aqui, iguais aos do servidor
 * (bloco `easySetup` de server/license/src/featureData.json, que continua
 * mandando os mesmos para os apps PRO antigos; a paridade é travada por
 * src/pro/easySetupMaxDataParity.test.ts).
 *
 * - `extreme`: a janela da eficiência extrema (1 FPS, gráficos no 1, 320 × 240,
 *   o menor tamanho que o campo de janela aceita);
 * - `findMaxHeadroom`: a margem do "Find my maximum" (10% de folga na RAM, no
 *   vídeo e na reserva do Windows);
 * - `fastFlagPresetsByGraphics`: quais padrões prontos de FastFlags
 *   (utils/fastFlagPresetFlags.ts) o plano usa em gráficos no 1 e acima dele.
 */
import type { FastFlagPresetCard } from "./fastFlagPresets";

export type FastFlagPresetId = FastFlagPresetCard["id"];

export interface EasySetupMaxData {
  extreme: { fps: number; graphicsLevel: number; window: { width: number; height: number } };
  findMaxHeadroom: number;
  fastFlagPresetsByGraphics: { lowest: readonly FastFlagPresetId[]; other: readonly FastFlagPresetId[] };
}

export const EASY_SETUP_MAX_DATA: EasySetupMaxData = {
  extreme: { fps: 1, graphicsLevel: 1, window: { width: 320, height: 240 } },
  findMaxHeadroom: 1.1,
  fastFlagPresetsByGraphics: { lowest: ["nuke"], other: ["fps", "memory"] },
};
