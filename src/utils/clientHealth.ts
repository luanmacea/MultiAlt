/**
 * O texto curto da saúde de um cliente (queda com motivo), igual na Sessão e
 * no painel da conta. Só o que o backend mandou: nada aqui decide se caiu.
 */
import type { TOptions } from "i18next";
import type { ClientHealth } from "../types";

type Translate = (text: string, options?: TOptions) => string;

export interface ClientHealthLabel {
  /** O que aparece ao lado do nome. */
  label: string;
  /** Detalhe para o tooltip (código do Roblox), quando houver. */
  detail: string;
  /**
   * `drop`: caiu (vermelho); `hung`: janela travada (âmbar); `challenge`: a
   * verificação "confirme que é humano" do Roblox espera a pessoa (âmbar).
   */
  tone: "drop" | "hung" | "challenge";
}

/** `null` quando não há nada a avisar (cliente em jogo, ou sem informação). */
export function clientHealthLabel(health: ClientHealth | null | undefined, t: Translate): ClientHealthLabel | null {
  const label = dropLabel(health, t);
  if (label) return { ...label, tone: "drop" };
  if (health?.challenge) {
    return {
      label: t("Roblox human check"),
      detail: t("Roblox is asking to confirm you're human. Solve it in the game window."),
      tone: "challenge",
    };
  }
  // Queda vence: uma conta caída com a janela travada mostra o motivo.
  if (health?.notResponding) {
    return {
      label: t("Not responding"),
      detail: t("The Roblox window has not responded for 30 seconds"),
      tone: "hung",
    };
  }
  return null;
}

function dropLabel(
  health: ClientHealth | null | undefined,
  t: Translate
): Omit<ClientHealthLabel, "tone"> | null {
  const drop = health?.drop;
  if (!drop) return null;
  const detail = drop.code !== null ? t("Roblox error code {{code}}", { code: drop.code }) : "";
  switch (drop.kind) {
    case "disconnected":
      switch (drop.reason) {
        case "connectionLost":
          return { label: t("Disconnected: lost connection"), detail };
        case "joinedElsewhere":
          return { label: t("Disconnected: the account joined somewhere else"), detail };
        case "idle":
          return { label: t("Disconnected: idle for too long"), detail };
        case "noAccess":
          return { label: t("Disconnected: Roblox won't let this account back in"), detail };
        default:
          return { label: t("Disconnected from the game"), detail };
      }
    case "kicked":
      return drop.message
        ? { label: t("Kicked: {{message}}", { message: drop.message }), detail }
        : { label: t("Kicked from the game"), detail };
    case "serverShutdown":
      return { label: t("The server shut down"), detail };
    case "crashed":
      return { label: t("Closed without leaving the game"), detail };
    default:
      return null;
  }
}

/**
 * O cliente que o app abriu entrou como outra conta do Roblox
 * (`commands/client_health.rs`, `wrong_account`). `null` quando não.
 */
export function wrongAccountLabel(health: ClientHealth | null | undefined, t: Translate): string | null {
  const id = health?.wrongAccountUserId;
  if (typeof id !== "number") return null;
  return t("Opened as a different Roblox account (user {{id}})", { id });
}

/**
 * O toast do evento `roblox-client-wrong-account`. A fila de launch só é
 * citada quando o backend de fato a parou (havia conta esperando a vez).
 */
export function wrongAccountToast(name: string, loggedUserId: number, queueStopped: boolean, t: Translate): string {
  return queueStopped
    ? t("{{name}} opened as a different Roblox account (user {{id}}). The launch queue was paused.", {
        name,
        id: loggedUserId,
      })
    : t("{{name}} opened as a different Roblox account (user {{id}}).", { name, id: loggedUserId });
}

/**
 * A etiqueta curta do estado, para a linha da Session › Simplificada
 * (07/12/2026, pedido do dono: "em vez de mensagens grandes, só uma tag
 * pequena"). `label` cabe numa etiqueta; `full` é a frase inteira (com o
 * código do Roblox), para o tooltip e o leitor de tela. Mesma ordem de
 * `clientHealthLabel`: a queda vence a janela travada.
 */
export interface StatusTag {
  label: string;
  full: string;
  /** `bad` vermelho, `warn` âmbar, `muted` neutro. */
  tone: "bad" | "warn" | "muted";
}

/** Recado de kick que fala de AFK/idle (o texto vem do jogo, em inglês quase sempre). */
const AFK_KICK = /\b(afk|idle|inactiv\w*)\b/i;

export function clientHealthTag(health: ClientHealth | null | undefined, t: Translate): StatusTag | null {
  const info = clientHealthLabel(health, t);
  if (!info) return null;
  const full = info.detail ? `${info.label} (${info.detail})` : info.label;
  if (info.tone === "hung") return { label: t("Not responding"), full, tone: "warn" };
  if (info.tone === "challenge") return { label: t("Human check"), full, tone: "warn" };
  const drop = health!.drop!;
  let label: string;
  switch (drop.kind) {
    case "disconnected":
      label =
        drop.reason === "connectionLost"
          ? t("Lost connection")
          : drop.reason === "joinedElsewhere"
            ? t("Elsewhere")
            : drop.reason === "idle"
              ? t("Kicked AFK")
              : drop.reason === "noAccess"
                ? t("No access")
                : t("Disconnected");
      break;
    case "kicked":
      label = drop.message && AFK_KICK.test(drop.message) ? t("Kicked AFK") : t("Kicked");
      break;
    case "serverShutdown":
      label = t("Shutdown");
      break;
    case "crashed":
      label = t("Crashed");
      break;
    default:
      label = t("Disconnected");
  }
  return { label, full, tone: "bad" };
}

/** O cliente entrou como outra conta: a etiqueta e a frase inteira. */
export function wrongAccountTag(health: ClientHealth | null | undefined, t: Translate): StatusTag | null {
  const label = wrongAccountLabel(health, t);
  if (!label) return null;
  return {
    label: t("Other account"),
    full: `${label}. ${t("The client stays open. Check which account is logged in to it.")}`,
    tone: "bad",
  };
}
