import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTr } from "../../i18n/text";
import { Button } from "./Button";

/**
 * Fileira lateral de cards, como o "Continue →" e o "Friends" do app do
 * Roblox: um título em cima e os itens lado a lado, rolando para o lado.
 *
 * Pedido do dono (14/10/2026): as listas em linha cheia da Escolher jogo
 * deixavam a tela larga quase vazia (nome à esquerda, botões na outra ponta).
 * Em fileira, cada seção ocupa uma faixa só e o ícone/nome ficam maiores.
 *
 * As setas só aparecem quando há o que rolar para aquele lado. A roda do mouse
 * continua rolando a página na vertical (a fileira não a sequestra); com a
 * roda na horizontal (ou Shift+roda) o navegador já rola a fileira. O desenho
 * mora nas classes `gl-rail*` do index.css.
 */
export interface CardRailProps {
  title: ReactNode;
  /** Ao lado do título (contagem, indicador de carregando). */
  meta?: ReactNode;
  /** No canto direito do cabeçalho, antes das setas. */
  actions?: ReactNode;
  /** Ícone/foto antes do título (a conta, na aba Amigos). */
  leading?: ReactNode;
  children: ReactNode;
  testId?: string;
  className?: string;
  ariaBusy?: boolean;
  /** Elemento da seção (`section` por padrão; os testes contam as seções). */
  as?: "section" | "div";
}

function isRtl(el: Element): boolean {
  return getComputedStyle(el).direction === "rtl";
}

export function CardRail({
  title,
  meta,
  actions,
  leading,
  children,
  testId,
  className = "",
  ariaBusy,
  as: Tag = "section",
}: CardRailProps) {
  const t = useTr();
  const scroller = useRef<HTMLDivElement | null>(null);
  // "Para trás" é o começo da fileira e "para a frente" o fim: no árabe (tela
  // espelhada) o começo fica à direita, e os botões trocam de lado com ele.
  const [canBack, setCanBack] = useState(false);
  const [canForward, setCanForward] = useState(false);
  const [rtl, setRtl] = useState(false);

  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const mirrored = isRtl(el);
    setRtl(mirrored);
    // No RTL o `scrollLeft` vai de 0 (começo, à direita) a negativo.
    const fromStart = mirrored ? -el.scrollLeft : el.scrollLeft;
    setCanBack(fromStart > 2);
    setCanForward(fromStart + el.clientWidth < el.scrollWidth - 2);
  }, []);

  useEffect(() => {
    measure();
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    // Os cards chegam aos poucos (conta por conta): a largura total muda.
    for (const child of Array.from(el.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [measure, children]);

  /** `1` = para a frente (rumo ao fim da fileira), `-1` = para trás. */
  const page = (direction: 1 | -1) => {
    const el = scroller.current;
    if (!el) return;
    const physical = isRtl(el) ? -direction : direction;
    el.scrollBy({ left: physical * Math.max(160, el.clientWidth * 0.8), behavior: "smooth" });
  };

  return (
    <Tag data-testid={testId} aria-busy={ariaBusy || undefined} className={`gl-rail ${className}`}>
      <header className="gl-rail-head">
        {leading}
        <h4 className="gl-rail-title">{title}</h4>
        {meta ? <span className="gl-rail-meta">{meta}</span> : null}
        <div className="gl-rail-tools">
          {actions}
          {canBack || canForward ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                aria-label={rtl ? t("Scroll right") : t("Scroll left")}
                disabled={!canBack}
                onClick={() => page(-1)}
              >
                <ChevronLeft size={16} strokeWidth={2} />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                aria-label={rtl ? t("Scroll left") : t("Scroll right")}
                disabled={!canForward}
                onClick={() => page(1)}
              >
                <ChevronRight size={16} strokeWidth={2} />
              </Button>
            </>
          ) : null}
        </div>
      </header>
      <div ref={scroller} onScroll={measure} className="gl-rail-track">
        {children}
      </div>
    </Tag>
  );
}
