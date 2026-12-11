import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

/** No máximo um aviso ao backend a cada 2 s, por mais que a pessoa mexa. */
export const AFK_ACTIVITY_THROTTLE_MS = 2_000;

const EVENTS = ["pointerdown", "keydown", "wheel"] as const;

/**
 * Item 16 da referência: com intervalo acima de 10 min, o Modo AFK dá um toque em
 * todas as contas ~30 s depois de ligar (`initial_press_at_ms` em
 * `commands/afk.rs`). Enquanto a pessoa ainda usa o MultiAlt, o toque espera:
 * o ciclo traz cada janela do Roblox para frente e tiraria o foco dela.
 *
 * "Uso" é só nesta janela do app, pelos eventos do DOM. O app nunca lê
 * teclado nem mouse do sistema (trava `afk_input_safety_tests`), e este hook
 * só olha **que** houve um evento: nunca qual tecla, nem onde.
 *
 * Fica montado o tempo todo (pelo `AfkPage`, que o `App` sempre monta) e só
 * escuta enquanto há toque pendente (`initialPressAt !== null`).
 */
export function useAfkQuietReporter(initialPressAt: number | null | undefined): void {
  const pending = initialPressAt !== null && initialPressAt !== undefined;
  useEffect(() => {
    if (!pending) return;
    let lastSent = -Infinity;
    const onActivity = () => {
      const now = Date.now();
      if (now - lastSent < AFK_ACTIVITY_THROTTLE_MS) return;
      lastSent = now;
      void invoke("afk_note_app_activity").catch(() => {
        // Aviso perdido só adianta o toque: nada a mostrar.
      });
    };
    const options = { passive: true, capture: true } as const;
    for (const type of EVENTS) window.addEventListener(type, onActivity, options);
    return () => {
      for (const type of EVENTS) window.removeEventListener(type, onActivity, options);
    };
  }, [pending]);
}
