import type { ReactNode } from "react";
import { Code2, Copy, Play, Repeat, Server, Star } from "lucide-react";
import { useTr } from "../../i18n/text";
import type { GameEntry } from "./types";
import { FloatingMenu, MenuButton, MenuSeparator, type MenuTone } from "../menus/FloatingMenu";

const ICON = { size: 15, strokeWidth: 1.8 } as const;

/**
 * Um item do menu. O `title` leva o nome do jogo: a ação age sobre ele.
 *
 * Fica **fora** de `GameContextMenu` de propósito. Declarado dentro do corpo,
 * era um tipo novo a cada render, e o React desmontava e remontava os botões —
 * as telas donas do menu leem a store inteira, que se atualiza sozinha a cada
 * poucos segundos, então com o menu aberto e parado os botões eram recriados
 * (24 remoções em 8 s no harness): clique perdido na troca, hover piscando.
 */
function MenuItem({
  icon,
  label,
  tone,
  gameName,
  onPick,
  onClose,
}: {
  icon: ReactNode;
  label: string;
  tone?: MenuTone;
  gameName: string;
  onPick: () => void;
  onClose: () => void;
}) {
  return (
    <MenuButton
      icon={icon}
      label={label}
      tone={tone}
      title={gameName ? `${label} — ${gameName}` : label}
      onSelect={() => {
        onPick();
        onClose();
      }}
    />
  );
}

/**
 * Menu do jogo: tudo que se pode fazer **com aquele jogo**, a partir da lista
 * onde ele aparece.
 *
 * O motivo de existir as ações novas: funcionalidades como Auto Rejoin só
 * podiam ser usadas abrindo a tela delas e colando o Place ID à mão. Aqui a
 * ação já sabe de que jogo se trata.
 *
 * Ação sem callback **não aparece** — item morto é pior que item ausente. As
 * duas telas donas (Choose Game e Server List) passam todas: o Server List já
 * foi a metade sem Auto Rejoin/Scripts/Browse servers, e isso confundia.
 */
export function GameContextMenu({
  x,
  y,
  game,
  onClose,
  onJoin,
  onFavorite,
  onCopyPlaceId,
  onBrowseServers,
  onBotting,
  onScripts,
}: {
  /** Viewport point where the menu opens. */
  x: number;
  y: number;
  game: GameEntry;
  onClose: () => void;
  onJoin: () => void;
  onFavorite: () => void;
  onCopyPlaceId: () => void;
  onBrowseServers?: () => void;
  onBotting?: () => void;
  onScripts?: () => void;
}) {
  const t = useTr();
  /** Liga um item ao jogo e ao fechamento do menu. */
  const itemProps = { gameName: game.name, onClose };

  return (
    <FloatingMenu x={x} y={y} onClose={onClose} testId="game-context-menu">
      <MenuItem
        {...itemProps}
        tone="primary"
        onPick={onJoin}
        label={t("Join Game")}
        icon={<Play {...ICON} fill="currentColor" strokeWidth={0} />}
      />
      {onBrowseServers && (
        <MenuItem {...itemProps} onPick={onBrowseServers} label={t("Browse servers")} icon={<Server {...ICON} />} />
      )}
      <MenuItem {...itemProps} onPick={onFavorite} label={t("Favorite")} icon={<Star {...ICON} />} />
      {(onBotting || onScripts) && <MenuSeparator />}
      {onBotting && (
        <MenuItem {...itemProps} onPick={onBotting} label={t("Auto Rejoin")} icon={<Repeat {...ICON} />} />
      )}
      {onScripts && (
        <MenuItem {...itemProps} onPick={onScripts} label={t("Scripts")} icon={<Code2 {...ICON} />} />
      )}
      <MenuSeparator />
      <MenuItem {...itemProps} onPick={onCopyPlaceId} label={t("Copy the Place ID")} icon={<Copy {...ICON} />} />
    </FloatingMenu>
  );
}
