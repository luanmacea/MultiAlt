import { invoke } from "@tauri-apps/api/core";
import { useState, useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { Download } from "lucide-react";
import { useTr } from "../i18n/text";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";

interface HeldInstaller {
  pid: number;
  name: string;
  /** Quantos clientes do Roblox estão abertos (todos fechariam). */
  clients: number;
}

/**
 * "Roblox wants to install an update" (ideia 61, pedido do dono). O
 * instalador/atualizador do Roblox fecha **todos** os clientes abertos. Com
 * contas abertas, o app o segura (suspenso) e pergunta: "Install now" deixa
 * ele seguir (e fechar as janelas); "Not now" encerra o instalador e as contas
 * continuam jogando. Ver docs/features/installer-guard.md.
 */
export function RobloxInstallerConfirm() {
  const t = useTr();
  const [held, setHeld] = useState<HeldInstaller[]>([]);

  useEffect(() => {
    let alive = true;
    invoke<HeldInstaller[]>("get_held_roblox_installers")
      .then((list) => {
        if (alive && Array.isArray(list)) setHeld(list);
      })
      .catch(() => {});
    const onHeld = listen<HeldInstaller>("roblox-installer-held", (event) => {
      if (!alive) return;
      const next = event.payload;
      setHeld((prev) => [...prev.filter((h) => h.pid !== next.pid), next]);
    });
    const onReleased = listen<{ pid: number }>("roblox-installer-released", (event) => {
      if (!alive) return;
      setHeld((prev) => prev.filter((h) => h.pid !== event.payload.pid));
    });
    return () => {
      alive = false;
      void onHeld.then((fn) => fn());
      void onReleased.then((fn) => fn());
    };
  }, []);

  const current = held[0];
  if (!current) return null;

  const answer = (install: boolean) => {
    setHeld((prev) => prev.filter((h) => h.pid !== current.pid));
    void invoke("answer_roblox_installer", { pid: current.pid, install }).catch(() => {});
  };

  return (
    <Dialog
      title={t("Roblox wants to install an update")}
      icon={<Download size={16} aria-hidden="true" />}
      role="alertdialog"
      layer="prompt"
      size="sm"
      testId="roblox-installer-confirm"
      footer={
        <>
          <Button variant="secondary" onClick={() => answer(false)}>
            {t("Not now")}
          </Button>
          <Button variant="danger" onClick={() => answer(true)}>
            {t("Install now")}
          </Button>
        </>
      }
    >
      <div className="space-y-2 text-[13px] text-[var(--panel-fg)]">
        <p>
          {t("Installing closes {{count}} open accounts. MultiAlt paused the installer until you choose.", {
            count: current.clients,
          })}
        </p>
        <p className="theme-muted">
          {t("Not now stops the installer and every account keeps playing. Roblox updates the next time it opens with no account in game.")}
        </p>
      </div>
    </Dialog>
  );
}
