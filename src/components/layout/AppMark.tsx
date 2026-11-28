import { useId } from "react";

/*
 * O logotipo do app é o desenho do src-tauri/icons/app-icon.svg (o ícone do exe): o degradê azul
 * #38bdf8 → #4f46e5 e as pessoas do ícone "users" da Lucide em contorno branco, deslocadas 0,5 unidade para a
 * direita. Até 20/11/2026 eram silhuetas cheias sobre o --brand-gradient roxo; o dono pediu que tudo usasse o
 * ícone atual. scripts/appIcon.test.ts compara o degradê e o desenho daqui com o arquivo.
 *
 * O viewBox enquadra o quadrado arredondado do arquivo (x 32, y 32, 960 × 960), para o logotipo ocupar a caixa
 * inteira como antes.
 */
const ICON_BOX = { x: 32, y: 32, side: 960 };
const GLYPH_TRANSFORM = "translate(253.25,242) scale(22.5)";
const GLYPH_SCALE = 22.5;
const GLYPH_STROKE = 1.8;
/**
 * Traço mínimo na tela, em px. O 1,8 do arquivo dá ~1,27 px no 32x32.png do exe, mas só ~0,84 px no logotipo de
 * 20 px da barra de título, onde o contorno some. Abaixo de ~26 px o traço engrossa até 1,2 px.
 */
const MIN_STROKE_PX = 1.2;

function glyphStroke(size: number): number {
  const pxPerUnit = (GLYPH_SCALE * size) / ICON_BOX.side;
  const needed = MIN_STROKE_PX / pxPerUnit;
  return needed > GLYPH_STROKE ? Math.round(needed * 100) / 100 : GLYPH_STROKE;
}

/** O ícone do app (o mesmo do exe). Só decoração. */
export function AppMark({ size = 22, radius }: { size?: number; radius?: number }) {
  const corner = radius ?? Math.round(size * 0.3);
  const gradientId = `app-mark-g-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const rx = (corner / size) * ICON_BOX.side;
  return (
    <span
      aria-hidden="true"
      data-testid="app-mark"
      className="inline-block shrink-0 shadow-sm"
      style={{ width: size, height: size, borderRadius: corner }}
    >
      <svg
        width={size}
        height={size}
        viewBox={`${ICON_BOX.x} ${ICON_BOX.y} ${ICON_BOX.side} ${ICON_BOX.side}`}
        className="block"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#38bdf8" />
            <stop offset="1" stopColor="#4f46e5" />
          </linearGradient>
        </defs>
        <rect
          x={ICON_BOX.x}
          y={ICON_BOX.y}
          width={ICON_BOX.side}
          height={ICON_BOX.side}
          rx={rx}
          fill={`url(#${gradientId})`}
        />
        <g
          data-testid="app-mark-glyph"
          transform={GLYPH_TRANSFORM}
          fill="none"
          stroke="#ffffff"
          strokeWidth={glyphStroke(size)}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <path d="M16 3.128a4 4 0 0 1 0 7.744" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
          <circle cx="9" cy="7" r="4" />
        </g>
      </svg>
    </span>
  );
}
