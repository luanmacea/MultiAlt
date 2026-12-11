/**
 * A tela enquanto a store inicializa (onda 8 do lote RAM+): só CSS, sem timer
 * e sem tempo mínimo — some no instante em que o app está pronto. O texto
 * "Loading..." continua (leitores de tela e testes); o anel é enfeite.
 * As chaves ainda não foram lidas aqui, então só o `prefers-reduced-motion` vale.
 */
export function LoadingScreen({ label }: { label: string }) {
  return (
    <div className="app-loading flex flex-1 flex-col items-center justify-center gap-3 text-[13px] theme-muted">
      <span className="app-loading-ring" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}
