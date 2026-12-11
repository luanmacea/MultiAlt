import { useEffect, useState } from "react";
import { useTr } from "../../i18n/text";
import { useStore, type AfkStatus } from "../../store";
import { AfkModeView } from "../afk-mode/AfkModeView";
import { useAfkQuietReporter } from "../afk-mode/useAfkQuietReporter";
import { PageShell } from "./PageShell";

/**
 * Quando sai o toque inicial do Modo AFK (item 16), ou `null`. O campo vem do
 * backend (`initialPressAt` do `afk-status`); o tipo do store ganha o campo
 * pelo D3-1, por isso a leitura aqui não depende dele.
 */
function initialPressAtOf(status: AfkStatus | null | undefined): number | null {
  if (!status?.active) return null;
  const at = (status as AfkStatus & { initialPressAt?: number | null }).initialPressAt;
  return typeof at === "number" ? at : null;
}

/** "First press … in m:ss": a contagem do toque inicial, enquanto pendente. */
function AfkInitialPressNotice({ at }: { at: number }) {
  const t = useTr();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const left = Math.max(0, Math.ceil((at - now) / 1000));
  const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  return (
    <p className="set-heading-hint px-4 pt-2" role="status" data-testid="afk-initial-press">
      {t("First press on all accounts in {{time}}, once you stop using MultiAlt", { time })}
    </p>
  );
}

/**
 * Página AFK Mode: Auto Rejoin e cliques/teclas AFK juntos, no `AfkModeView`
 * (variante `page`). O cabeçalho é da página; o corpo é todo do view.
 */
export function AfkPage({ active, onLeave }: { active: boolean; onLeave: () => void }) {
  const t = useTr();
  const store = useStore();
  const initialPressAt = initialPressAtOf(store.afkStatus);
  // Antes do `return null`: a página fica montada sempre (App.tsx), e o aviso
  // de uso da janela vale com o modo ligado de qualquer lugar (overlay também).
  useAfkQuietReporter(initialPressAt);
  if (!active) return null;
  return (
    <PageShell
      title={t("AFK Mode")}
      description={t(
        "Keep accounts in game: Auto Rejoin relaunches your alts in a place on a timer, and AFK presses a key or clicks in each window so the account keeps its spot without a rejoin."
      )}
      onLeave={onLeave}
      dataTour="afk-page"
      tour="afk"
      // O view rola as abas por dentro e prende Iniciar/Parar fora da rolagem.
      bodyClassName="flex flex-col"
      // As abas ficam entre a descrição e a linha (direção B).
      flushHeader
    >
      {initialPressAt !== null ? <AfkInitialPressNotice at={initialPressAt} /> : null}
      <AfkModeView variant="page" />
    </PageShell>
  );
}
