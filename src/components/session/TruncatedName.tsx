import { useRef, useState } from "react";

/**
 * Texto de uma linha só que corta com reticências quando falta espaço, e só
 * então mostra o texto inteiro na dica (mouse ou foco). A dica sempre ligada
 * repetia o que já estava na tela.
 */
export function TruncatedName({ text, className = "" }: { text: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);
  function measure() {
    const el = ref.current;
    if (el) setTruncated(el.scrollWidth > el.clientWidth);
  }
  return (
    <span
      ref={ref}
      title={truncated ? text : undefined}
      onMouseEnter={measure}
      onFocus={measure}
      className={`truncate ${className}`}
    >
      {text}
    </span>
  );
}
