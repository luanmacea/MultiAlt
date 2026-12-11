import type { useTr } from "../../../i18n/text";

type Translate = ReturnType<typeof useTr>;

/**
 * A frase de um código de erro de reprodução (os mesmos do Modo AFK). Mora fora
 * da aba Recordings (PRO) porque a aba de cliques, que é grátis, também a usa
 * para os erros do ciclo.
 */
export function recordingErrorText(t: Translate, code: string | null, raw: string | null, name: string): string {
  switch (code) {
    case "focusDenied":
      return t("{{name}}: Windows did not let this account's window come to the front, so nothing was sent.", { name });
    case "noWindow":
      return t("{{name}}: has no Roblox client open right now.", { name });
    case "keyRefused":
      return t("{{name}}: Windows refused the key.", { name });
    case "clickRefused":
      return t("{{name}}: Windows refused the click.", { name });
    case "pointCovered":
      return t("{{name}}: another window covers the click point, so nothing was clicked.", { name });
    case "noRecording":
      return t("{{name}}: has no recording to play.", { name });
    case "focusLost":
      return t("{{name}}: another window came to the front, so the rest of the recording was not played.", { name });
    case "stopped":
      return t("{{name}}: stopped in the middle of the recording.", { name });
    default:
      return `${name}: ${raw ?? ""}`.trim();
  }
}
