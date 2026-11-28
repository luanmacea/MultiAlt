import { useState, type ReactNode } from "react";
import { Copy, Loader2, Play, User, Users } from "lucide-react";
import { FloatingMenu, MenuButton } from "../menus/FloatingMenu";
import { useTr } from "../../i18n/text";
import { shortJobId } from "./friendServers";

/**
 * As peças do card de servidor, no desenho dos "Other Servers" do roblox.com
 * (pedido do dono, 13/11/2026): rostos de quem está lá, "15 of 25 people max",
 * a barra de ocupação, a região/ping, o ID curto e o Join. Uma grade de cards
 * cabe muito mais servidores numa tela larga do que as linhas de antes, que
 * deixavam um vão vazio no meio.
 *
 * Só desenho: quem decide quem cabe, o que é região e como entrar é quem usa
 * (`ServersTab`, a página do jogo e `PrivateServersSection`).
 */

/**
 * Barra de ocupação: jogadores presentes, as vagas que o lote vai ocupar e o
 * espaço que sobra. É o elemento que decide a escolha, então é o único com
 * peso visual no servidor.
 */
export function OccupancyBar({
  playing,
  maxPlayers,
  incoming,
  fits,
}: {
  playing: number;
  maxPlayers: number;
  incoming: number;
  fits: boolean;
}) {
  const total = Math.max(maxPlayers, 1);
  const takenPct = Math.min(100, (playing / total) * 100);
  const incomingPct = fits ? Math.min(100 - takenPct, (incoming / total) * 100) : 0;

  return (
    <div className="srv-meter" data-fits={fits} role="presentation">
      <div className="srv-meter-taken" style={{ width: `${takenPct}%` }} />
      <div className="srv-meter-incoming" style={{ width: `${incomingPct}%` }} />
    </div>
  );
}

/** Um rosto da fileira: a imagem, carregando (`undefined`) ou sem imagem (`null`). */
export interface Face {
  key: string;
  src: string | null | undefined;
  /** Nome para o leitor de tela e o `title` (amigos); jogador anônimo fica sem. */
  label?: string;
  /** Amigo: ganha o anel verde de "em jogo". */
  friend?: boolean;
}

/** Quantos rostos cabem no card antes do "+N". */
export const FACES_SHOWN = 5;

/**
 * Os rostos do servidor, até cinco, e um "+N" com quem sobrou. Sem rosto
 * nenhum para mostrar (a lista não trouxe os tokens), um ícone neutro de
 * pessoas no lugar — o número de jogadores já está logo abaixo.
 */
export function FaceStack({ faces, playing }: { faces: Face[]; playing: number }) {
  const t = useTr();
  const shown = faces.slice(0, FACES_SHOWN);
  const extra = Math.max(playing - shown.length, 0);
  if (shown.length === 0) {
    return (
      <span className="srv-faces" data-empty="true" aria-hidden="true">
        <span className="srv-face" data-kind="none">
          <Users size={15} strokeWidth={1.7} />
        </span>
      </span>
    );
  }
  return (
    <span className="srv-faces">
      {shown.map((face) => (
        <span
          key={face.key}
          className="srv-face"
          data-friend={face.friend || undefined}
          data-loading={face.src === undefined || undefined}
          title={face.label}
          role={face.label ? "img" : undefined}
          aria-label={face.label}
          aria-hidden={face.label ? undefined : true}
        >
          {face.src ? (
            <img src={face.src} alt="" draggable={false} />
          ) : face.src === null ? (
            <User size={14} strokeWidth={1.6} aria-hidden="true" />
          ) : null}
        </span>
      ))}
      {extra > 0 && (
        <span className="srv-face srv-face-more" aria-label={t("{{count}} more players", { count: extra })} role="img">
          +{extra}
        </span>
      )}
    </span>
  );
}

/**
 * O ID curto do servidor: clique copia o Job ID inteiro, botão direito abre o
 * menu com a mesma ação, e o `title` mostra o inteiro.
 */
export function ServerIdButton({ jobId, onCopy }: { jobId: string; onCopy: (jobId: string) => void }) {
  const t = useTr();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button
        type="button"
        className="srv-card-id"
        onClick={() => onCopy(jobId)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        title={t("{{jobId}} — click to copy", { jobId })}
        aria-label={t("Copy the Job ID")}
      >
        {t("ID: {{id}}", { id: shortJobId(jobId) })}
      </button>
      {menu && (
        <FloatingMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          <MenuButton
            icon={<Copy size={15} strokeWidth={1.8} />}
            label={t("Copy the Job ID")}
            onSelect={() => {
              onCopy(jobId);
              setMenu(null);
            }}
          />
        </FloatingMenu>
      )}
    </>
  );
}

/** O Join do card (o caminho de jogar: leva a marca). */
export function CardJoinButton({
  onClick,
  disabled,
  busy,
  title,
  label,
}: {
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
  title?: string;
  label?: string;
}) {
  const t = useTr();
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className="ui-btn ui-btn-sm gl-join srv-card-join"
    >
      {busy ? (
        <Loader2 size={12} className="animate-spin" aria-hidden="true" />
      ) : (
        <Play size={11} fill="currentColor" strokeWidth={0} aria-hidden="true" />
      )}
      {busy ? t("Joining...") : label ?? t("Join")}
    </button>
  );
}

export interface ServerCardProps {
  /** Nome do servidor privado, ou os amigos que estão nele. */
  heading?: ReactNode;
  faces?: ReactNode;
  /** Ocupação; sem ela (servidor de amigo fora da lista) o card não inventa número. */
  occupancy?: { playing: number; maxPlayers: number; incoming: number; fits: boolean; note?: ReactNode } | null;
  /** Região, ping, amigos, permissão. */
  meta?: ReactNode;
  /** O ID curto, à esquerda do Join. */
  id?: ReactNode;
  action: ReactNode;
  /** Servidor em que o lote não cabe: o card esmaece. */
  dim?: boolean;
  kind?: "public" | "private" | "friend" | "hidden";
  testId?: string;
}

export function ServerCard({ heading, faces, occupancy, meta, id, action, dim, kind = "public", testId }: ServerCardProps) {
  const t = useTr();
  return (
    <li className="srv-card" data-kind={kind} data-dim={dim || undefined} data-testid={testId}>
      {heading && <div className="srv-card-head">{heading}</div>}
      {faces}
      {occupancy && (
        <div className="srv-card-occ">
          <p className="srv-card-count">
            {t("{{playing}} of {{max}} people max", { playing: occupancy.playing, max: occupancy.maxPlayers })}
            {occupancy.note}
          </p>
          <OccupancyBar
            playing={occupancy.playing}
            maxPlayers={occupancy.maxPlayers}
            incoming={occupancy.incoming}
            fits={occupancy.fits}
          />
        </div>
      )}
      {meta && <div className="srv-card-meta">{meta}</div>}
      <div className="srv-card-foot">
        {id}
        {action}
      </div>
    </li>
  );
}

/** A grade dos cards: tantas colunas quantas cabem (~210 px cada). */
export function ServerCardGrid({ children, label, testId }: { children: ReactNode; label?: string; testId?: string }) {
  return (
    <ul className="srv-grid" aria-label={label} data-testid={testId}>
      {children}
    </ul>
  );
}
