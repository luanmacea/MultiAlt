/**
 * Uma "foto" de jogo falsa para o `window_snapshot` do harness: céu, sol,
 * nuvens, morros, árvores e uns botões, desenhados num canvas e devolvidos em
 * PNG como o backend devolve. Só serve para ver a pré-visualização montada;
 * o harness nunca fala com o Roblox. Cada conta ganha um tom de céu diferente,
 * para trocar de conta dar para ver que a foto mudou.
 */
export interface HarnessShot {
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  pngBase64: string;
}

const SKIES = ["#8fd3ff", "#ffc59e", "#b7a8ff", "#9ff0d0", "#ffd56b"];

export function harnessGameShot(userId: number, maxWidth: number): HarnessShot {
  const sourceWidth = 1280;
  const sourceHeight = 720;
  const width = Math.min(sourceWidth, Math.max(160, Math.round(maxWidth)));
  const height = Math.round((sourceHeight * width) / sourceWidth);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return { width, height, sourceWidth, sourceHeight, pngBase64: "" };
  const s = width / 640;

  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, SKIES[Math.abs(userId) % SKIES.length]);
  sky.addColorStop(1, "#e8f6ff");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = "#ffe066";
  ctx.beginPath();
  ctx.arc(520 * s, 70 * s, 28 * s, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "rgba(255,255,255,0.9)";
  for (const [x, y, w] of [
    [60, 50, 90],
    [300, 90, 110],
    [420, 40, 70],
  ]) {
    ctx.beginPath();
    ctx.roundRect(x * s, y * s, w * s, 18 * s, 9 * s);
    ctx.fill();
  }

  ctx.fillStyle = "#5bbf5b";
  ctx.beginPath();
  ctx.moveTo(0, 230 * s);
  ctx.quadraticCurveTo(160 * s, 170 * s, 330 * s, 220 * s);
  ctx.quadraticCurveTo(500 * s, 260 * s, 640 * s, 200 * s);
  ctx.lineTo(640 * s, 360 * s);
  ctx.lineTo(0, 360 * s);
  ctx.fill();
  ctx.fillStyle = "#3f9b45";
  ctx.fillRect(0, 300 * s, width, 60 * s);

  for (const x of [50, 120, 380, 470, 560]) {
    ctx.fillStyle = "#7a4a2a";
    ctx.fillRect((x + 10) * s, 220 * s, 8 * s, 26 * s);
    ctx.fillStyle = "#2f7d3a";
    ctx.fillRect(x * s, 196 * s, 28 * s, 28 * s);
  }

  ctx.fillStyle = "#d9b57a";
  ctx.fillRect(250 * s, 240 * s, 130 * s, 90 * s);
  ctx.fillStyle = "#3a6ea5";
  ctx.fillRect(220 * s, 270 * s, 16 * s, 30 * s);
  ctx.fillStyle = "#f2c79b";
  ctx.fillRect(222 * s, 256 * s, 12 * s, 14 * s);

  // A barra de itens embaixo e os botões do canto.
  for (let i = 0; i < 5; i++) {
    ctx.fillStyle = "rgba(20,30,40,0.75)";
    ctx.beginPath();
    ctx.roundRect((230 + i * 36) * s, 322 * s, 30 * s, 26 * s, 4 * s);
    ctx.fill();
  }
  ctx.fillStyle = "#1db954";
  ctx.beginPath();
  ctx.roundRect(570 * s, 120 * s, 56 * s, 20 * s, 4 * s);
  ctx.fill();
  ctx.fillStyle = "#ff4f9a";
  ctx.beginPath();
  ctx.roundRect(570 * s, 146 * s, 56 * s, 20 * s, 4 * s);
  ctx.fill();
  ctx.fillStyle = "rgba(20,30,40,0.75)";
  ctx.beginPath();
  ctx.roundRect(10 * s, 10 * s, 78 * s, 20 * s, 6 * s);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.font = `${Math.round(11 * s)}px sans-serif`;
  ctx.fillText("● 12,480", 18 * s, 24 * s);
  ctx.fillText("Daily", 584 * s, 134 * s);
  ctx.fillText("Shop", 586 * s, 160 * s);

  const url = canvas.toDataURL("image/png");
  return { width, height, sourceWidth, sourceHeight, pngBase64: url.slice(url.indexOf(",") + 1) };
}
