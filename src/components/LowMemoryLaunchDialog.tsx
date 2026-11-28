import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { Loader2, MemoryStick } from "lucide-react";
import { useStore } from "../store";
import { useTr } from "../i18n/text";
import { formatMemoryMb } from "../utils/memoryLimit";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";

/** O que o backend manda em `launch-low-memory` (commands/launch_memory.rs). */
export interface LaunchLowMemoryView {
  userId: number;
  /** `asking`: a pergunta está aberta. `waiting`: a fila espera memória. */
  phase: "asking" | "waiting" | string;
  freeMb: number;
  totalMb: number;
  sinceMs: number;
  /** `false` no Auto Rejoin: ninguém responde, só o aviso. */
  attended: boolean;
}

/** O estado do portão de memória, ao vivo (evento + leitura ao montar). */
export function useLaunchLowMemory(): LaunchLowMemoryView | null {
  const [view, setView] = useState<LaunchLowMemoryView | null>(null);
  useEffect(() => {
    let alive = true;
    invoke<LaunchLowMemoryView | null>("get_launch_low_memory")
      .then((v) => {
        if (alive && v && typeof v === "object") setView(v);
      })
      .catch(() => {});
    const unlisten = listen<LaunchLowMemoryView | null>("launch-low-memory", (event) => {
      if (alive) setView(event.payload ?? null);
    });
    return () => {
      alive = false;
      void unlisten.then((fn) => fn());
    };
  }, []);
  return view;
}

function answer(choice: "wait" | "openAnyway") {
  void invoke("answer_launch_low_memory", { choice }).catch(() => {});
}

/**
 * "Windows is low on memory" (ideia 34). Antes de abrir um cliente com o
 * Windows quase sem memória, o launch pergunta em vez de esperar sozinho:
 * esperar a memória liberar ou abrir assim mesmo. Um lote pergunta uma vez.
 * A pergunta some sozinha se a memória liberar antes da resposta.
 */
export function LowMemoryLaunchDialog() {
  const t = useTr();
  const store = useStore();
  const language = useTranslation().i18n.language;
  const view = useLaunchLowMemory();
  // Escolheu: some na hora (o backend troca a fase logo depois).
  const [answeredSince, setAnsweredSince] = useState<number | null>(null);

  if (!view || view.phase !== "asking" || !view.attended || answeredSince === view.sinceMs) return null;

  const choose = (choice: "wait" | "openAnyway") => {
    setAnsweredSince(view.sinceMs);
    answer(choice);
  };

  return (
    <Dialog
      title={t("Windows is low on memory")}
      icon={<MemoryStick size={16} aria-hidden="true" />}
      role="alertdialog"
      layer="prompt"
      size="sm"
      testId="launch-low-memory-dialog"
      footerStart={
        <Button variant="ghost" onClick={() => void store.stopLaunchQueue().catch(() => {})}>
          {t("Cancel")}
        </Button>
      }
      footer={
        <>
          <Button variant="secondary" onClick={() => choose("openAnyway")}>
            {t("Open anyway")}
          </Button>
          <Button variant="brand" onClick={() => choose("wait")}>
            {t("Wait for free memory")}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13px] text-[var(--panel-fg)]">
        <p>
          {t(
            "Only {{free}} of {{total}} is free. Opening another Roblox window now can slow down or close the ones already open.",
            { free: formatMemoryMb(view.freeMb, language), total: formatMemoryMb(view.totalMb, language) }
          )}
        </p>
        <p className="theme-muted">
          {t("Wait for free memory: the account opens by itself as soon as Windows has room. This answer counts for the whole queue.")}
        </p>
        <p className="theme-muted">{t("The links below also choose to wait.")}</p>
        <div>
          <p className="font-medium">{t("To make room:")}</p>
          <ul className="mt-1 list-disc space-y-1 ps-5">
            <li>{t("Close programs you are not using.")}</li>
            <li>
              {t("Set a memory limit for each Roblox window:")}{" "}
              <button
                type="button"
                className="underline text-[var(--accent-color)]"
                onClick={() => {
                  // Foi arrumar espaço: a fila espera a memória enquanto isso.
                  choose("wait");
                  store.openSettingsSection("optimization");
                }}
              >
                {t("Memory limit per client")}
              </button>
            </li>
            <li>
              {t("Lower graphics and FPS:")}{" "}
              <button
                type="button"
                className="underline text-[var(--accent-color)]"
                onClick={() => {
                  choose("wait");
                  store.setActivePage("easySetup");
                }}
              >
                {t("Easy setup")}
              </button>
            </li>
          </ul>
        </div>
      </div>
    </Dialog>
  );
}

/**
 * A faixa da fila enquanto ela espera memória livre (Session › Joining).
 * Com alguém para responder: "Open anyway" e "Cancel" (tira da fila quem
 * ainda espera). No Auto Rejoin só informa: ele abre sozinho depois do teto.
 */
export function LowMemoryWaitBanner() {
  const t = useTr();
  const store = useStore();
  const language = useTranslation().i18n.language;
  const view = useLaunchLowMemory();
  if (!view || view.phase !== "waiting") return null;
  return (
    <div
      role="status"
      data-testid="launch-low-memory-wait"
      className="flex items-center gap-2 rounded-lg border theme-border bg-[var(--panel-soft)] px-3 py-2 text-[12px] text-[var(--panel-fg)]"
    >
      <Loader2 size={13} className="shrink-0 animate-spin text-[var(--accent-color)]" aria-hidden="true" />
      <span className="flex-1 min-w-0">
        {view.attended
          ? t("Waiting for free memory: {{free}} of {{total}} free", {
              free: formatMemoryMb(view.freeMb, language),
              total: formatMemoryMb(view.totalMb, language),
            })
          : t("Waiting for free memory before Auto Rejoin opens the account: {{free}} of {{total}} free", {
              free: formatMemoryMb(view.freeMb, language),
              total: formatMemoryMb(view.totalMb, language),
            })}
      </span>
      {view.attended && (
        <>
          <Button size="sm" variant="secondary" onClick={() => answer("openAnyway")}>
            {t("Open anyway")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void store.stopLaunchQueue().catch(() => {})}>
            {t("Cancel")}
          </Button>
        </>
      )}
    </div>
  );
}
