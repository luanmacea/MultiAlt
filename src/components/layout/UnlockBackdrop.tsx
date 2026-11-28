import { useEffect, useRef, useState } from "react";
import { IS_PRO_BUILD } from "../../pro/edition";
type shaderCanvasSize = any; const shaderCanvasSize: any = undefined; type shaderFrameDue = any; const shaderFrameDue: any = undefined;
/**
 * O fundo da tela de senha (PasswordScreen).
 *
 * Por baixo de tudo, o chão e a luz da marca vêm de tokens (`--unlock-wash`,
 * `--unlock-vignette` no index.css): na build grátis eles viram `none`, e o
 * estilo "flat" leva só `--unlock-free-wash` — um degradê linear simples de dois
 * tons, a única exceção ao "grátis sem degradê" (pedido do dono, 12/11/2026;
 * ver editionGradients.test.ts).
 * Por cima, só no PRO, a arte do estilo que a pessoa escolheu em Settings ›
 * Privacy & security (`General.RestrictedBackgroundStyle`):
 *
 * - `warp` (padrão): uma aurora da marca em shader WebGL, fluindo devagar;
 * - `warpLegacy`: a mesma aurora, mais calma (menos dobra, mais lenta);
 * - `waves`: fios de contorno na cor da marca, à deriva (CSS + SVG);
 * - `bubbles`: três luzes grandes e lentas (CSS, por token).
 *
 * O shader custa pouco de propósito (ver shaderFrame.ts): 30 quadros por
 * segundo, metade da resolução, e parado enquanto a janela está minimizada ou
 * sem foco. Sem WebGL (ou com "reduzir movimento"), fica a luz dos tokens.
 */
export type UnlockBackdropStyle = "warp" | "warpLegacy" | "waves" | "bubbles";

export function normalizeUnlockBackdropStyle(value: string | undefined): UnlockBackdropStyle {
  return value === "warp" || value === "warpLegacy" || value === "waves" || value === "bubbles" ? value : "warp";
}

export function UnlockBackdrop({ style }: { style: UnlockBackdropStyle }) {
  const art = IS_PRO_BUILD ? style : "flat";
  return (
    <div className="unlock-art" aria-hidden="true" data-style={art}>
      {art === "warp" || art === "warpLegacy" ? <AuroraCanvas calm={art === "warpLegacy"} /> : null}
      {art === "waves" ? <ContourLines /> : null}
      {art === "bubbles" ? (
        <>
          <span className="unlock-orb unlock-orb-a" />
          <span className="unlock-orb unlock-orb-b" />
          <span className="unlock-orb unlock-orb-c" />
        </>
      ) : null}
    </div>
  );
}

/* ---- Waves & Lines ---- */

/** Uma família de ondas suaves, do alto para o meio da tela. */
function wavePath(index: number, phase: number): string {
  const y = 150 + index * 62;
  const amp = 46 + (index % 3) * 14;
  const shift = phase + index * 37;
  return [
    `M-100 ${y}`,
    `C ${200 + shift} ${y - amp}, ${460 + shift} ${y + amp}, ${780} ${y}`,
    `S ${1240 - shift} ${y - amp * 0.8}, ${1700} ${y + amp * 0.3}`,
  ].join(" ");
}

const FRONT_LINES = Array.from({ length: 8 }, (_, i) => ({
  d: wavePath(i, 0),
  tone: i % 2 === 0 ? "unlock-line-blurple" : "unlock-line-violet",
  opacity: 0.5 - i * 0.05,
}));

const BACK_LINES = Array.from({ length: 6 }, (_, i) => ({
  d: wavePath(i, 120),
  tone: i % 2 === 0 ? "unlock-line-violet" : "unlock-line-blurple",
  opacity: 0.34 - i * 0.04,
}));

function ContourLines() {
  return (
    <>
      <svg className="unlock-lines unlock-lines-back" viewBox="0 0 1600 760" preserveAspectRatio="xMidYMid slice">
        {BACK_LINES.map((line, i) => (
          <path key={i} d={line.d} className={line.tone} strokeOpacity={line.opacity} />
        ))}
      </svg>
      <svg className="unlock-lines" viewBox="0 0 1600 760" preserveAspectRatio="xMidYMid slice">
        {FRONT_LINES.map((line, i) => (
          <path key={i} d={line.d} className={line.tone} strokeOpacity={line.opacity} />
        ))}
      </svg>
    </>
  );
}

/* ---- Aurora (WebGL) ---- */

const VERTEX = `attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }`;

/**
 * Três luzes da marca (blurple, violeta e um fio de azul) e uma cortina de
 * aurora, todas no alto da tela, com as posições dobradas por um ruído lento
 * (fbm) — é o que dá o movimento de fluido. O meio, onde fica o cartão, fica
 * no chão: luz atrás do título, calma atrás do campo.
 */
const FRAGMENT = `precision highp float;
uniform float u_time;
uniform vec2 u_res;
uniform float u_bend;
uniform float u_speed;
uniform vec3 u_ground;
uniform vec3 u_blurple;
uniform vec3 u_violet;
uniform vec3 u_sky;

float hash(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  mat2 turn = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 4; i++) {
    sum += amp * noise(p);
    p = turn * p;
    amp *= 0.5;
  }
  return sum;
}

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y;
  float t = u_time * u_speed;
  vec2 w = vec2(fbm(p * 0.9 + vec2(t, 0.0)), fbm(p * 0.9 + vec2(3.7, -t))) - 0.5;
  vec2 q = p + w * u_bend * 0.55;
  vec2 c1 = vec2(-0.7 + 0.14 * sin(t * 2.1), 0.52 + 0.06 * cos(t * 1.7));
  vec2 c2 = vec2(0.74 + 0.12 * cos(t * 1.9), 0.44 + 0.08 * sin(t * 2.3));
  vec2 c3 = vec2(0.04 + 0.2 * sin(t * 1.3), 0.82);
  float l1 = exp(-3.4 * dot(q - c1, q - c1));
  float l2 = exp(-3.6 * dot(q - c2, q - c2));
  float l3 = exp(-5.0 * dot(q - c3, q - c3));
  float wave = q.y - 0.16 - 0.1 * sin(q.x * 2.4 + t * 3.0);
  float curtain = exp(-wave * wave * 22.0) * smoothstep(1.2, 0.0, abs(q.x));
  vec3 col = u_ground;
  col += u_blurple * l1 * 0.36;
  col += u_violet * l2 * 0.34;
  col += u_sky * l3 * 0.16;
  col += mix(u_blurple, u_violet, 0.5 + 0.5 * sin(q.x * 1.8 + t * 2.0)) * curtain * 0.15;
  gl_FragColor = vec4(min(col, vec3(1.0)), 1.0);
}`;

/** Cor de um token do tema em RGB 0–1 (o canvas 2D entende qualquer cor CSS). */
function tokenColor(name: string, fallback: [number, number, number]): [number, number, number] {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!raw) return fallback;
  const probe = document.createElement("canvas");
  probe.width = probe.height = 1;
  const ctx = probe.getContext("2d");
  if (!ctx) return fallback;
  ctx.fillStyle = "#000";
  ctx.fillStyle = raw;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return [r / 255, g / 255, b / 255];
}

function AuroraCanvas({ calm }: { calm: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl", { antialias: false, alpha: false, powerPreference: "low-power" });
    if (!gl) return;

    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
    };
    const vs = compile(gl.VERTEX_SHADER, VERTEX);
    const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT);
    const program = gl.createProgram();
    if (!vs || !fs || !program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(program);

    const uniform = (name: string) => gl.getUniformLocation(program, name);
    const timeAt = uniform("u_time");
    const resAt = uniform("u_res");
    gl.uniform1f(uniform("u_bend"), calm ? 1.3 : 2.4);
    gl.uniform1f(uniform("u_speed"), calm ? 0.026 : 0.045);
    gl.uniform3fv(uniform("u_ground"), tokenColor("--surface-ground", [0.067, 0.071, 0.078]));
    gl.uniform3fv(uniform("u_blurple"), tokenColor("--brand-blurple", [0.345, 0.396, 0.949]));
    gl.uniform3fv(uniform("u_violet"), tokenColor("--brand-violet", [0.545, 0.361, 0.965]));
    gl.uniform3fv(uniform("u_sky"), tokenColor("--status-online", [0.29, 0.639, 1]));

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // O relógio só anda enquanto a animação roda: ao voltar de uma pausa o
    // fundo continua de onde parou, sem salto.
    let elapsed = 0;
    let lastTick = 0;
    let lastDrawn = -Infinity;
    const draw = () => {
      gl.uniform1f(timeAt, elapsed / 1000);
      gl.uniform2f(resAt, canvas.width, canvas.height);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    const fit = () => {
      const rect = canvas.getBoundingClientRect();
      const size = shaderCanvasSize(rect.width, rect.height);
      canvas.width = size.width;
      canvas.height = size.height;
      gl.viewport(0, 0, size.width, size.height);
      // Mudar o tamanho apaga o canvas: redesenha já, mesmo com a animação parada.
      draw();
    };
    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : null;
    resizeObserver?.observe(canvas);
    fit();
    setReady(true);
    let raf = 0;
    const tick = (now: number) => {
      elapsed += Math.min(now - lastTick, 100);
      lastTick = now;
      if (shaderFrameDue(now, lastDrawn)) {
        lastDrawn = now;
        draw();
      }
      raf = requestAnimationFrame(tick);
    };
    // Parado com a janela minimizada ou sem foco: o último quadro fica na tela
    // e a GPU não trabalha por um fundo que ninguém está olhando.
    const shouldRun = () => !reducedMotion && !document.hidden && document.hasFocus();
    const start = () => {
      if (raf || !shouldRun()) return;
      lastTick = performance.now();
      raf = requestAnimationFrame(tick);
    };
    const stop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };
    const sync = () => (shouldRun() ? start() : stop());
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("blur", sync);
    start();
    return () => {
      stop();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", sync);
      resizeObserver?.disconnect();
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.deleteBuffer(buffer);
    };
  }, [calm]);

  return <canvas ref={ref} className="unlock-canvas" data-ready={ready} />;
}
