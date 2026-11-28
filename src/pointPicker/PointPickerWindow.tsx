import { useEffect, useRef, useState } from "react";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import i18n, { normalizeLanguage } from "../i18n";
import { useTr } from "../i18n/text.ts";

/**
 * O seletor de ponto do Marcar (`?view=point-picker`, nas duas edições): a
 * janela transparente que o backend abre sobre todos os monitores
 * (commands/afk_point_picker.rs). O próximo clique **nesta página** é o ponto —
 * evento comum da própria janela, nunca leitura global de entrada. Esc, botão
 * direito (ou 30 s, no backend) cancelam. Ver docs/features/afk-mode.md.
 */

/** Avisa o backend uma vez só: o clique (px CSS + escala) ou o cancelamento. */
function useFinish() {
  const done = useRef(false);
  return (point: { x: number; y: number } | null) => {
    if (done.current) return;
    done.current = true;
    const args = point
      ? { x: point.x, y: point.y, scale: window.devicePixelRatio || 1 }
      : { x: null, y: null, scale: null };
    void tauriInvoke("afk_point_picker_done", args).catch(() => {});
  };
}

/** A dica ao lado do ponteiro; perto da borda direita ou de baixo, vira para o outro lado. */
function hintBesidePointer(pointer: { x: number; y: number }) {
  const flipX = pointer.x > window.innerWidth - 380;
  const flipY = pointer.y > window.innerHeight - 60;
  return {
    left: pointer.x + (flipX ? -18 : 18),
    top: pointer.y + (flipY ? -18 : 18),
    transform: `translate(${flipX ? "-100%" : "0"}, ${flipY ? "-100%" : "0"})`,
  };
}

/** `hx`/`hy` da URL (px físicos a partir do canto da camada) em px CSS. */
function hintStart(): { x: number; y: number } | null {
  const q = new URLSearchParams(window.location.search);
  const hx = Number(q.get("hx"));
  const hy = Number(q.get("hy"));
  if (!q.has("hx") || !q.has("hy") || !Number.isFinite(hx) || !Number.isFinite(hy)) return null;
  const scale = window.devicePixelRatio || 1;
  return { x: hx / scale, y: hy / scale };
}

export function PointPickerWindow() {
  const t = useTr();
  const finish = useFinish();
  /** Onde a dica fica: perto do ponteiro, depois que ele se mexe. */
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  /** Antes disso, no centro do monitor do app (o backend manda em px físicos). */
  const start = hintStart();

  useEffect(() => {
    // O idioma vem na URL: a janela tem raiz própria e não lê as opções.
    const lang = new URLSearchParams(window.location.search).get("lang");
    if (lang) void i18n.changeLanguage(normalizeLanguage(lang));
    // Janela transparente: a página e o corpo não pintam nada por baixo.
    const html = document.documentElement;
    const body = document.body;
    const before = [html.style.background, body.style.background];
    html.style.background = "transparent";
    body.style.background = "transparent";
    return () => {
      html.style.background = before[0];
      body.style.background = before[1];
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(null);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  return (
    <div
      data-testid="point-picker"
      className="fixed inset-0 select-none"
      // Um véu quase invisível: a pessoa vê o jogo, e o clique cai nesta janela.
      style={{ cursor: "crosshair", background: "rgba(0, 0, 0, 0.08)" }}
      onPointerMove={(e) => setPointer({ x: e.clientX, y: e.clientY })}
      onPointerDown={(e) => {
        e.preventDefault();
        if (e.button === 0) finish({ x: e.clientX, y: e.clientY });
        else finish(null);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        finish(null);
      }}
    >
      <div
        role="status"
        className="pointer-events-none fixed whitespace-nowrap rounded-full px-3 py-1.5 text-[13px] font-semibold"
        style={{
          background: "var(--surface, #1f2430)",
          color: "var(--ink, #fff)",
          boxShadow: "0 4px 18px rgba(0, 0, 0, 0.35)",
          ...(pointer
            ? hintBesidePointer(pointer)
            : start
              ? { left: start.x, top: start.y, transform: "translate(-50%, -50%)" }
              : { left: "50%", top: "50%", transform: "translate(-50%, -50%)" }),
        }}
      >
        {t("Click where the click should land · Esc to cancel")}
      </div>
    </div>
  );
}
