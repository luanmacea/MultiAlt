import { useEffect, useState, type RefObject } from "react";

/**
 * `true` a partir da primeira vez que o elemento chega perto da tela (e fica
 * `true`). É o que deixa as fileiras do Descobrir pedirem conteúdo e ícones só
 * quando aparecem. Sem `IntersectionObserver` (ambiente antigo), conta como
 * visível: melhor pedir do que deixar a fileira vazia para sempre.
 */
export function useInView(
  ref: RefObject<Element | null>,
  rootMargin = "240px",
): boolean {
  const [seen, setSeen] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  useEffect(() => {
    if (seen) return;
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { rootMargin },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, rootMargin, seen]);
  return seen;
}

/**
 * Como `useInView`, mas avisa a cada vez que o elemento volta a aparecer — o
 * marcador do fim da lista, que pede a próxima página de fileiras.
 */
export function useOnVisible(
  ref: RefObject<Element | null>,
  onVisible: () => void,
  enabled: boolean,
  rootMargin = "320px",
) {
  useEffect(() => {
    if (!enabled) return;
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      onVisible();
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onVisible();
      },
      { rootMargin },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, onVisible, enabled, rootMargin]);
}
