// Grade do preview ao vivo da Sessão (06/12/2026, frente A): Detalhada (telas
// dos jogos) e Compacta (telas pequenas para caber mais). Grátis. Ver
// docs/features/session-preview.md.
//
// Classes próprias (`sp-*`): nada de classe de cartão compartilhada que sobe no
// hover, para nenhuma regra genérica transformar a área da janela (o DWM não
// acompanha transformação CSS).
import { useCallback, useMemo, useRef } from "react";
import { useStore } from "../../../store";
import { useTr } from "../../../i18n/text";
import { useCurrentSessions } from "../../../hooks/useCurrentSessions";
import { isWindowsPlatform } from "../../../utils/platform";
import { PreviewCell } from "./PreviewCell";
import { useSessionPreview } from "./useSessionPreview";
import { LIVE_MINIMIZED_SETTING, type Rect } from "./previewLayout";

/** O contêiner que rola (o corpo do PageShell); sem ele, a janela inteira. */
function scrollViewport(from: HTMLElement | null): Rect | null {
  if (!from) return null;
  const win: Rect = {
    x: 0,
    y: 0,
    width: window.innerWidth,
    height: window.innerHeight,
  };
  let el: HTMLElement | null = from.parentElement;
  while (el && el !== document.body) {
    const overflow = getComputedStyle(el).overflowY;
    if (overflow === "auto" || overflow === "scroll") {
      const r = el.getBoundingClientRect();
      const x = Math.max(r.left, 0);
      const y = Math.max(r.top, 0);
      return {
        x,
        y,
        width: Math.max(0, Math.min(r.right, win.width) - x),
        height: Math.max(0, Math.min(r.bottom, win.height) - y),
      };
    }
    el = el.parentElement;
  }
  return win;
}

export function SessionPreviewGrid({ view }: { view: "detailed" | "compact" }) {
  const t = useTr();
  const store = useStore();
  const isWindows = isWindowsPlatform(store.platformCapabilities);
  const gridRef = useRef<HTMLUListElement>(null);

  const open = useMemo(
    () => store.accounts.filter((a) => store.launchedByProgram.has(a.UserID)),
    [store.accounts, store.launchedByProgram],
  );
  const idsKey = open.map((a) => a.UserID).join(",");
  const sessions = useCurrentSessions(isWindows, idsKey);

  // Um Map novo quando muda quem está na grade: o hook remede e observa de novo.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const cells = useMemo(() => new Map<number, HTMLElement>(), [idsKey]);
  const frameRef = useCallback(
    (userId: number) => (el: HTMLButtonElement | null) => {
      if (el) cells.set(userId, el);
      else cells.delete(userId);
    },
    [cells],
  );
  const preview = useSessionPreview({
    enabled: isWindows && open.length > 0,
    cells,
    viewport: () => scrollViewport(gridRef.current),
    liveMinimized: store.settings?.[LIVE_MINIMIZED_SETTING.section]?.[LIVE_MINIMIZED_SETTING.key] === "true",
  });

  if (open.length === 0) {
    return (
      <p
        data-tour="session-in-game"
        className="px-1 py-6 text-[12.5px] text-[var(--panel-muted)]"
      >
        {t("No Roblox client is running. Accounts you launch show up here.")}
      </p>
    );
  }

  // O envoltório leva o alvo do tour da grade; o `<ul>` guarda o `session-in-game` dos tours antigos.
  return (
    <div data-tour="session-preview-grid">
      <ul
        ref={gridRef}
        data-testid="session-preview-grid"
        data-tour="session-in-game"
        data-view={view}
        className={`sp-grid ${view === "compact" ? "sp-grid-compact" : "sp-grid-detailed"}`}
      >
        {open.map((account) => (
          <PreviewCell
            key={account.UserID}
            account={account}
            view={view}
            state={preview.get(account.UserID)}
            session={sessions.get(account.UserID)}
            frameRef={frameRef(account.UserID)}
          />
        ))}
      </ul>
    </div>
  );
}
