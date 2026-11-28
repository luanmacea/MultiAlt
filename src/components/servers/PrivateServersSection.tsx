import { useState, useRef, useEffect } from "react";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { ChevronRight, Loader2, Lock, RefreshCw, User } from "lucide-react";
import { CardJoinButton, FaceStack, ServerCard, ServerCardGrid } from "./ServerCard";
import { Button } from "../ui/Button";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { hideAccountAvatar } from "../../utils/accountName";
import type { PrivateServer, PrivateServersPage } from "../../types";

/**
 * Seção "Private servers" da aba Servers: os servidores privados deste place
 * que **cada conta selecionada** pode acessar, lidos com o cookie dela
 * (`get_private_servers`, só leitura, sem refresh de sessão).
 *
 * - Fechada por padrão: cada conta custa uma chamada à API, e a maioria das
 *   aberturas da aba é para os públicos. Aberta, fica aberta (preferência local).
 * - Uma conta por vez, na ordem da seleção; o erro de uma não esconde as outras.
 * - Cada servidor aparece uma vez só (`groupPrivateServers`), com as contas que
 *   o veem; quem não tem nenhum vira uma nota curta no fim.
 * - Entrar passa pelo caminho VIP de sempre (`vip:<accessCode>`), e vão só as
 *   contas selecionadas que **veem** aquele servidor — mandar quem não tem
 *   acesso seria uma recusa do Roblox por conta.
 */

const OPEN_KEY = "ram_private_servers_open";
/** Espera a digitação do Place ID parar antes de perguntar (cada conta é uma chamada). */
const PLACE_DEBOUNCE_MS = 400;

type AccountEntry = {
  status: "loading" | "done" | "error";
  servers: PrivateServer[];
  cursor: string | null;
  error: string | null;
  loadingMore: boolean;
};

/** A identidade de um servidor privado entre contas (o mesmo VIP visto por duas). */
export function privateServerKey(server: PrivateServer): string {
  if (server.vipServerId != null) return `vip:${server.vipServerId}`;
  if (server.accessCode) return `code:${server.accessCode}`;
  return `job:${server.id ?? ""}:${server.name ?? ""}`;
}

/** As contas selecionadas (na ordem da seleção) cuja lista carregada tem este servidor. */
export function accountsWithAccess(
  key: string,
  entries: Map<number, { servers: PrivateServer[] }>,
  userIds: number[]
): number[] {
  return userIds.filter((id) => entries.get(id)?.servers.some((server) => privateServerKey(server) === key));
}

export interface PrivateServerGroup {
  key: string;
  /** A cópia que a tela mostra: a da primeira conta que tem o código de entrada. */
  server: PrivateServer;
  /** As contas selecionadas que veem este servidor, na ordem da seleção. */
  holders: number[];
}

/**
 * Cada servidor privado **uma vez só**, na ordem em que aparece (conta a conta,
 * na ordem da seleção), com todas as contas que o veem. O mesmo VIP visto por
 * três contas era listado três vezes, um sob cada conta.
 */
export function groupPrivateServers(
  entries: Map<number, { servers: PrivateServer[] }>,
  userIds: number[]
): PrivateServerGroup[] {
  const groups = new Map<string, PrivateServerGroup>();
  for (const userId of userIds) {
    for (const server of entries.get(userId)?.servers ?? []) {
      const key = privateServerKey(server);
      const group = groups.get(key);
      if (!group) {
        groups.set(key, { key, server, holders: [userId] });
        continue;
      }
      if (!group.holders.includes(userId)) group.holders.push(userId);
      if (!group.server.accessCode && server.accessCode) group.server = server;
    }
  }
  return [...groups.values()];
}

/** Quantos rostos das contas aparecem antes do "+N". */
const HOLDER_FACES = 4;

/** Quem pode entrar: os rostos das contas (até quatro) e "3 of your 4 accounts can join". */
function HolderFaces({ holders, names, text }: { holders: number[]; names: string[]; text: string }) {
  const store = useStore();
  const hide = hideAccountAvatar(store);
  const extra = holders.length - HOLDER_FACES;
  return (
    <span className="prv-holders" data-testid="private-server-holders" title={names.join(", ")}>
      <span className="prv-holder-faces" aria-hidden="true">
        {holders.slice(0, HOLDER_FACES).map((id) => {
          const src = hide ? undefined : store.avatarUrls.get(id);
          return (
            <span key={id} className="prv-holder-face">
              {src ? <img src={src} alt="" draggable={false} /> : <User size={11} strokeWidth={2} />}
            </span>
          );
        })}
        {extra > 0 && <span className="prv-holder-face prv-holder-more">+{extra}</span>}
      </span>
      <span className="prv-holders-text">{text}</span>
    </span>
  );
}

function readOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

function writeOpen(open: boolean) {
  try {
    localStorage.setItem(OPEN_KEY, open ? "1" : "0");
  } catch {
    // Preferência de conveniência: sem storage, a seção só não lembra.
  }
}

export interface PrivateServersSectionProps {
  /** Contas selecionadas — cada uma tem a sua lista. */
  userIds: number[];
  /** Place digitado (0 = nenhum válido). */
  placeId: number;
  /** Entra no servidor com as contas que o veem. */
  onJoin: (server: PrivateServer, userIds: number[]) => Promise<unknown> | void;
  /**
   * Nome de uma conta **do usuário** como a tela mostra (com a máscara de
   * nomes), ou `null` para quem não é conta dele. Sem isto, mostra o id.
   */
  accountName?: (userId: number) => string | null;
  className?: string;
  /** Linhas (a aba de sempre e o Server List) ou cards (a página do jogo da PRO). */
  variant?: "rows" | "cards";
}

export function PrivateServersSection({
  userIds,
  placeId,
  onJoin,
  accountName,
  className = "",
  variant = "rows",
}: PrivateServersSectionProps) {
  const t = useTr();
  const [open, setOpen] = useState(readOpen);
  const [entries, setEntries] = useState<Map<number, AccountEntry>>(new Map());
  const [joining, setJoining] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const generation = useRef(0);
  const userKey = userIds.join(",");

  useEffect(() => {
    if (!open || !(placeId > 0) || userIds.length === 0) {
      generation.current++;
      setEntries(new Map());
      return;
    }
    const gen = ++generation.current;
    const ids = [...userIds];
    setEntries(
      new Map(ids.map((id) => [id, { status: "loading", servers: [], cursor: null, error: null, loadingMore: false }]))
    );
    const timer = setTimeout(async () => {
      for (const userId of ids) {
        if (generation.current !== gen) return;
        let next: AccountEntry;
        try {
          const page = await tauriInvoke<PrivateServersPage>("get_private_servers", { userId, placeId, cursor: null });
          next = {
            status: "done",
            servers: page?.data ?? [],
            cursor: page?.nextPageCursor || null,
            error: null,
            loadingMore: false,
          };
        } catch (e) {
          next = { status: "error", servers: [], cursor: null, error: String(e), loadingMore: false };
        }
        if (generation.current !== gen) return;
        setEntries((prev) => new Map(prev).set(userId, next));
      }
    }, PLACE_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      // Fechar a seção / trocar de aba tem que parar o laço por conta já em
      // andamento: só limpar o timer deixava o `for` seguir chamando
      // `get_private_servers` conta após conta. Avançar a geração faz a
      // próxima volta do laço (e um `loadMore` em voo) desistir.
      generation.current++;
    };
    // `userKey` resume a seleção; a lista em si muda de identidade a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, placeId, userKey, reloadNonce]);

  async function loadMore(userId: number) {
    const entry = entries.get(userId);
    if (!entry?.cursor || entry.loadingMore) return;
    const gen = generation.current;
    setEntries((prev) => new Map(prev).set(userId, { ...entry, loadingMore: true }));
    try {
      const page = await tauriInvoke<PrivateServersPage>("get_private_servers", { userId, placeId, cursor: entry.cursor });
      if (generation.current !== gen) return;
      setEntries((prev) => {
        const current = prev.get(userId) ?? entry;
        return new Map(prev).set(userId, {
          ...current,
          servers: [...current.servers, ...(page?.data ?? [])],
          cursor: page?.nextPageCursor || null,
          loadingMore: false,
        });
      });
    } catch (e) {
      if (generation.current !== gen) return;
      setEntries((prev) => {
        const current = prev.get(userId) ?? entry;
        return new Map(prev).set(userId, { ...current, loadingMore: false, error: String(e) });
      });
    }
  }

  function toggle() {
    setOpen((was) => {
      writeOpen(!was);
      return !was;
    });
  }

  async function handleJoin(server: PrivateServer, holders: number[]) {
    const key = privateServerKey(server);
    setJoining(key);
    try {
      await onJoin(server, holders);
    } finally {
      setJoining(null);
    }
  }

  /** O dono: se for uma das contas do usuário, com a máscara de nomes; senão o nome dele. */
  function ownerName(owner: PrivateServer["owner"]): string | null {
    if (!owner) return null;
    return accountName?.(owner.id) ?? (owner.displayName || owner.name || String(owner.id));
  }

  const groups = groupPrivateServers(entries, userIds);
  const nameOf = (userId: number) => accountName?.(userId) ?? String(userId);
  const loadingCount = userIds.filter((id) => {
    const entry = entries.get(id);
    return !entry || entry.status === "loading";
  }).length;
  const withoutServers = userIds.filter((id) => {
    const entry = entries.get(id);
    return entry?.status === "done" && entry.servers.length === 0 && !entry.error;
  });
  const failed = userIds.filter((id) => entries.get(id)?.error);
  const withMore = userIds.filter((id) => {
    const entry = entries.get(id);
    return entry?.status === "done" && entry.cursor;
  });
  const loadingMore = userIds.some((id) => entries.get(id)?.loadingMore);

  async function loadMoreAll() {
    for (const id of withMore) await loadMore(id);
  }

  function joinTitle(server: PrivateServer, holders: number[]): string {
    return !server.accessCode
      ? t("Roblox did not send a join code for this server")
      : t("Joins with the {{count}} selected account(s) that can access this server", { count: holders.length });
  }

  function holdersLine(holders: number[]) {
    // Uma conta só: "quem pode entrar" seria ela mesma.
    if (userIds.length < 2) return null;
    return (
      <HolderFaces
        holders={holders}
        names={holders.map(nameOf)}
        text={
          holders.length === userIds.length
            ? t("All {{count}} accounts can join", { count: holders.length })
            : t("{{count}} of your {{total}} accounts can join", { count: holders.length, total: userIds.length })
        }
      />
    );
  }

  return (
    <section
      data-testid="private-servers"
      className={`prv ${className}`}
      data-open={open || undefined}
      data-variant={variant}
    >
      <div className="prv-head">
        <button type="button" onClick={toggle} aria-expanded={open} className="prv-toggle">
          <ChevronRight size={14} strokeWidth={2} aria-hidden="true" className="prv-chevron" />
          <Lock size={13} strokeWidth={1.8} aria-hidden="true" className="prv-lock" />
          {t("Private servers")}
          {open && groups.length > 0 && <span className="prv-count">({groups.length})</span>}
        </button>
        {!open && (
          <span className="prv-hint">{t("The private servers each selected account can access in this game.")}</span>
        )}
        {open && placeId > 0 && (
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            onClick={() => setReloadNonce((n) => n + 1)}
            aria-label={t("Reload private servers")}
            title={t("Reload private servers")}
            className="ms-auto"
          >
            <RefreshCw size={14} strokeWidth={1.8} />
          </Button>
        )}
      </div>

      {open && (
        <div className="prv-body">
          {!(placeId > 0) && <p className="prv-note">{t("Enter a Place ID to see private servers.")}</p>}
          {placeId > 0 && loadingCount > 0 && (
            <p className="prv-note prv-checking" role="status">
              <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              {t("Checking accounts... ({{done}} of {{total}})", {
                done: userIds.length - loadingCount,
                total: userIds.length,
              })}
            </p>
          )}
          {placeId > 0 && groups.length > 0 && variant === "cards" && (
            <ServerCardGrid label={t("Private servers")}>
              {groups.map(({ key, server, holders }) => {
                const owner = ownerName(server.owner);
                const partial = holders.length < userIds.length;
                return (
                  <ServerCard
                    key={key}
                    kind="private"
                    testId="private-server-card"
                    heading={
                      <>
                        <span className="srv-card-title">
                          <Lock size={12} strokeWidth={2} aria-hidden="true" className="prv-lock" />
                          <span className="truncate">{server.name || t("Private server")}</span>
                        </span>
                        {owner && <span className="srv-card-sub">{t("by {{owner}}", { owner })}</span>}
                      </>
                    }
                    faces={<FaceStack faces={[]} playing={server.playing} />}
                    occupancy={
                      server.maxPlayers > 0
                        ? {
                            playing: server.playing,
                            maxPlayers: server.maxPlayers,
                            incoming: holders.length,
                            fits: server.playing + Math.max(holders.length, 1) <= server.maxPlayers,
                          }
                        : null
                    }
                    meta={holdersLine(holders)}
                    action={
                      <CardJoinButton
                        onClick={() => void handleJoin(server, holders)}
                        disabled={!server.accessCode || joining !== null || holders.length === 0}
                        busy={joining === key}
                        title={joinTitle(server, holders)}
                        label={partial ? t("Join with {{count}}", { count: holders.length }) : undefined}
                      />
                    }
                  />
                );
              })}
            </ServerCardGrid>
          )}
          {placeId > 0 && groups.length > 0 && variant === "rows" && (
            <ul className="prv-list">
              {groups.map(({ key, server, holders }) => {
                const owner = ownerName(server.owner);
                const partial = holders.length < userIds.length;
                return (
                  <li key={key} className="prv-row">
                    <div className="min-w-0 flex-1">
                      <div className="prv-row-name">{server.name || t("Private server")}</div>
                      {owner && <div className="prv-row-owner">{t("by {{owner}}", { owner })}</div>}
                    </div>
                    {holdersLine(holders)}
                    <span className="prv-row-count">
                      {server.playing}/{server.maxPlayers}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleJoin(server, holders)}
                      disabled={!server.accessCode || joining !== null || holders.length === 0}
                      title={joinTitle(server, holders)}
                      className="ui-btn ui-btn-sm gl-join"
                    >
                      {joining === key
                        ? t("Joining...")
                        : partial
                          ? t("Join with {{count}}", { count: holders.length })
                          : t("Join")}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {placeId > 0 && withMore.length > 0 && (
            <button type="button" onClick={() => void loadMoreAll()} disabled={loadingMore} className="gl-text-btn">
              {loadingMore ? t("Loading...") : t("Load more")}
            </button>
          )}
          {placeId > 0 && withoutServers.length > 0 && (
            <p className="prv-note" data-testid="private-servers-none">
              {t("No private servers in this game: {{names}}", { names: withoutServers.map(nameOf).join(", ") })}
            </p>
          )}
          {placeId > 0 &&
            failed.map((id) => (
              <p key={id} className="prv-error" data-testid={`private-servers-error-${id}`}>
                {nameOf(id)}: {entries.get(id)?.error}
              </p>
            ))}
        </div>
      )}
    </section>
  );
}
