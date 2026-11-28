import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { SessionCache } from "../../utils/sessionCache";

/**
 * Os rostos dos jogadores dos cards de servidor (página do jogo, PRO), pelo
 * `playerToken` de cada um — como o roblox.com faz em "Other Servers".
 *
 * Custo: só os cards **à vista** pedem (até cinco rostos cada), num pedido só
 * por leva (o backend junta em lotes de 100 e guarda por token). Token que já
 * voltou não é pedido de novo nesta sessão, nem o que voltou sem imagem.
 * Rosto é enfeite: falhou, o card mostra a silhueta e segue.
 */

interface TokenHeadshot {
  token: string;
  imageUrl: string;
}

/** token -> imagem; `""` = pedido e sem imagem (não pede de novo). */
const faceCache = new SessionCache<string>(5000);

/** Espera os cards da leva chegarem antes de pedir (a lista chega aos poucos). */
const FACES_DELAY_MS = 150;

/**
 * Devolve como achar o rosto de um token: a imagem, `null` sem imagem, ou
 * `undefined` ainda carregando.
 */
export function usePlayerFaces(tokens: string[]): (token: string) => string | null | undefined {
  const [, setVersion] = useState(0);
  const inFlight = useRef(new Set<string>());
  const key = tokens.join(",");

  useEffect(() => {
    const missing = [...new Set(tokens)].filter(
      (token) => token && !faceCache.has(token) && !inFlight.current.has(token)
    );
    if (missing.length === 0) return;
    let alive = true;
    const timer = setTimeout(() => {
      missing.forEach((token) => inFlight.current.add(token));
      invoke<TokenHeadshot[]>("get_server_player_faces", { tokens: missing })
        .then((faces) => {
          const found = new Map((faces || []).map((face) => [face.token, face.imageUrl]));
          for (const token of missing) faceCache.set(token, found.get(token) ?? "");
        })
        .catch(() => {
          for (const token of missing) faceCache.set(token, "");
        })
        .finally(() => {
          missing.forEach((token) => inFlight.current.delete(token));
          if (alive) setVersion((v) => v + 1);
        });
    }, FACES_DELAY_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // `key` resume a lista; o array muda de identidade a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return (token: string) => {
    const hit = faceCache.get(token);
    if (hit === undefined) return undefined;
    return hit || null;
  };
}
