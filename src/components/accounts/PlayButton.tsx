import { useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { AppWindow, Loader2, Play, RotateCw } from "lucide-react";
import { useTr } from "../../i18n/text";
import { useGameIdentity } from "../../hooks/useGameIdentity";
import { usePlayAccount } from "../../hooks/usePlayAccount";
import { useRootPlace } from "../../hooks/useRootPlace";
import { Tooltip } from "../ui/Tooltip";
import type { PlayAction } from "../../utils/accountStatus";

/**
 * O Play de uma conta: redondo no canto do card, pílula na linha da lista.
 * Leva o degradê da marca — é o caminho de jogar (Button `brand`). O que ele
 * faz está em `decidePlay`; o rótulo diz qual será, antes do clique.
 *
 * O rótulo vai na dica do app (`Tooltip`), não no `title` nativo: no WebView2
 * do app de verdade a dica nativa deste botão saía como uma barra escura sem
 * texto (teste de ponta a ponta de 13/11/2026).
 *
 * Entrar no último jogo abre o raiz do jogo (`usePlayAccount`); o nome no
 * rótulo é o desse raiz, para dizer o jogo que vai abrir de fato.
 */
export function PlayButton({
  userId,
  displayName,
  shape,
  className = "",
}: {
  userId: number;
  displayName: string;
  shape: "round" | "pill";
  className?: string;
}) {
  const t = useTr();
  const { action, play } = usePlayAccount(userId);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  const placeId = action.kind === "join" || action.kind === "rejoin" ? action.placeId : null;
  const root = useRootPlace(action.kind === "join" ? action.placeId : null);
  const identity = useGameIdentity(root ?? placeId, userId);
  const game = placeId ? (identity?.name ?? t("Place {{placeId}}", { placeId })) : null;

  const busy = action.kind === "busy" || running;
  const label = playLabel(action, game, displayName, t);
  const pillText = action.kind === "focus" ? t("Show window") : action.kind === "retry" ? t("Try now") : t("Play");
  const Icon = busy ? Loader2 : action.kind === "focus" ? AppWindow : action.kind === "retry" ? RotateCw : Play;

  async function run(event: MouseEvent | KeyboardEvent) {
    // O clique não pode selecionar a conta nem abrir o menu do card.
    event.stopPropagation();
    if (busy || runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    try {
      await play();
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }

  return (
    <Tooltip content={label} anchor="contents">
      <button
        type="button"
        data-testid={`account-play-${userId}`}
        data-action={action.kind}
        aria-label={label}
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={run}
        onKeyDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        className={`${shape === "round" ? "acct-play-round" : "acct-play-pill"} ${className}`}
      >
        <Icon
          aria-hidden="true"
          size={shape === "round" ? 14 : 12}
          strokeWidth={2.4}
          className={busy ? "animate-spin motion-reduce:animate-none" : action.kind === "focus" || action.kind === "retry" ? "" : "acct-play-glyph"}
        />
        {shape === "pill" && <span>{pillText}</span>}
      </button>
    </Tooltip>
  );
}

function playLabel(action: PlayAction, game: string | null, name: string, t: ReturnType<typeof useTr>): string {
  switch (action.kind) {
    case "busy":
      return t("{{name}} is already opening", { name });
    case "focus":
      return t("Show {{name}}'s game window", { name });
    case "retry":
      return t("Reconnect {{name}} now", { name });
    case "rejoin":
    case "join":
      return t("Play {{game}} with {{name}}", { game: game ?? "", name });
    case "choose":
    default:
      return t("Choose a game for {{name}}", { name });
  }
}
