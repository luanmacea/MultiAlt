import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { setActivity } from "../layout/activeNow";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { FileArchive, Info, RotateCcw, Sparkles, Undo2 } from "lucide-react";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import { useConfirm } from "../../hooks/usePrompt";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import { PageShell } from "./PageShell";
import { PackRow } from "../mods/PackRow";
import {
  defaultTarget,
  formatBytes,
  movePack,
  refusalText,
  statusText,
  type ApplyReport,
  type ModsView,
  type PackPreview,
  type RestoreReport,
} from "../mods/modsView";

/**
 * Página Mods (docs/features/mods.md): importa pacotes de aparência (texturas,
 * sons, fontes, cursores), aplica na pasta de versão do Roblox e desfaz com
 * "Remove mods", que devolve os arquivos originais. Grátis, igual nas duas
 * builds. O arquivo é escolhido na janela do Windows pelo backend: a tela nunca
 * manda caminho de arquivo, só o código da prévia.
 */
export function ModsPage({ active, onLeave }: { active: boolean; onLeave: () => void }) {
  const t = useTr();
  const store = useStore();
  const confirm = useConfirm();

  const [view, setView] = useState<ModsView | null>(null);
  const [targetDir, setTargetDir] = useState("");
  const [preview, setPreview] = useState<PackPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await invoke<ModsView>("mods_list");
      setView(next);
      setTargetDir((dir) => (next.targets.some((x) => x.dir === dir) ? dir : defaultTarget(next.targets)?.dir ?? ""));
    } catch (e) {
      setError(refusalText(String(e), t));
    }
    // `t` muda a cada render; a lista não depende do idioma.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!active) return;
    void load();
    let unlisten: (() => void) | undefined;
    let gone = false;
    void listen("mods-changed", () => void load()).then((fn) => {
      if (gone) fn();
      else unlisten = fn;
    });
    return () => {
      gone = true;
      unlisten?.();
    };
  }, [active, load]);

  /** Roda um comando com a página ocupada; erro vira frase na faixa. */
  const run = useCallback(
    async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T | undefined> => {
      setBusy(true);
      setError(null);
      try {
        return await invoke<T>(cmd, args);
      } catch (e) {
        setError(refusalText(String(e), t));
        return undefined;
      } finally {
        setBusy(false);
        void load();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [load],
  );

  const target = useMemo(() => view?.targets.find((x) => x.dir === targetDir), [view, targetDir]);
  const ids = useMemo(() => (view?.packs ?? []).map((p) => p.id), [view]);
  const enabledCount = (view?.packs ?? []).filter((p) => p.enabled).length;

  // `busy` só desliga o botão no próximo desenho; dois cliques no mesmo
  // tique abriam duas caixas "Abrir". A trava síncrona fica aqui.
  const picking = useRef(false);
  const pickPack = async () => {
    if (picking.current) return;
    picking.current = true;
    setBusy(true);
    setError(null);
    try {
      const got = await invoke<PackPreview | null>("mods_inspect");
      if (got) setPreview(got);
    } catch (e) {
      setPreview(null);
      setError(refusalText(String(e), t));
    } finally {
      picking.current = false;
      setBusy(false);
    }
  };

  const addPack = async () => {
    if (!preview) return;
    const token = preview.token;
    setPreview(null);
    const item = await run("mods_import", { token });
    if (item) store.addToast(t("Pack added."), "success");
  };

  const apply = async (dir: string) => {
    setActivity("mods", true);
    const report = await run<ApplyReport>("mods_apply", { targetDir: dir }).finally(() => setActivity("mods", false));
    if (report) store.addToast(t("Mods applied ({{count}} files).", { count: report.files }), "success");
  };

  const restore = async (dir: string) => {
    if (!(await confirm(t("Put back the original Roblox files?")))) return;
    const report = await run<RestoreReport>("mods_restore", { targetDir: dir });
    if (!report) return;
    if (report.tampered.length > 0) {
      setError(refusalText(`tampered:${report.tampered[0]}`, t));
    } else if (report.skipped.length > 0) {
      store.addToast(
        t("Original files are back. Roblox had already replaced {{count}} of them, so those were left as they are.", {
          count: report.skipped.length,
        }),
        "info",
      );
    } else {
      store.addToast(t("Original files are back."), "success");
    }
  };

  const removePack = async (id: string, name: string) => {
    if (!(await confirm(t("Delete the pack \"{{name}}\" from the list?", { name }), true))) return;
    await run("mods_remove_pack", { id });
  };

  if (!active) return null;

  const actions = (
    <Button variant="brand" size="sm" disabled={busy || view?.supported === false} onClick={() => void pickPack()}>
      <FileArchive size={14} /> {t("Import pack")}
    </Button>
  );

  return (
    <PageShell
      title={t("Mods")}
      description={t("Change how Roblox looks and sounds with packs made by the community. Remove mods puts the original files back.")}
      actions={actions}
      onLeave={onLeave}
    >
      <div className="flex w-full flex-col gap-4 p-4">
        <p className="flex items-center gap-2 text-xs text-zinc-400">
          <Info size={13} className="shrink-0" />
          {t("Only looks change: textures, sounds, fonts and cursors.")}
        </p>

        {view?.supported === false ? <p className="text-sm text-zinc-400">{t("Mods work on Windows only.")}</p> : null}

        {error ? (
          <div role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">
            {error}
          </div>
        ) : null}

        {preview ? (
          <section className="animate-[fadeIn_160ms_ease-out] rounded-md border border-zinc-700 bg-zinc-900/60 p-3">
            <div className="text-sm font-medium text-zinc-100">{preview.meta.name || preview.fileName}</div>
            <div className="mt-0.5 text-xs text-zinc-400">
              {[
                preview.meta.author ? t("by {{author}}", { author: preview.meta.author }) : "",
                t("{{count}} files", { count: preview.files }),
                formatBytes(preview.bytes),
                preview.ignored > 0 ? t("{{count}} ignored", { count: preview.ignored }) : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </div>
            {preview.meta.description ? <p className="mt-1 text-xs text-zinc-500">{preview.meta.description}</p> : null}
            <div className="mt-3 flex gap-2">
              <Button variant="brand" size="sm" disabled={busy} onClick={() => void addPack()}>
                {t("Add pack")}
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPreview(null)}>
                {t("Cancel")}
              </Button>
            </div>
          </section>
        ) : null}

        <section>
          <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-zinc-500">{t("Packs")}</h3>
          {view && view.packs.length > 0 ? (
            <ul className="rounded-md border border-zinc-800">
              {view.packs.map((pack, i) => (
                <PackRow
                  key={pack.id}
                  pack={pack}
                  first={i === 0}
                  last={i === view.packs.length - 1}
                  busy={busy}
                  onToggle={(enabled) => void run("mods_set_enabled", { id: pack.id, enabled })}
                  onMove={(delta) => void run("mods_reorder", { ids: movePack(ids, pack.id, delta) })}
                  onRemove={() => void removePack(pack.id, pack.meta.name || t("Unnamed pack"))}
                />
              ))}
            </ul>
          ) : (
            <p className="rounded-md border border-dashed border-zinc-800 px-3 py-6 text-center text-sm text-zinc-500">
              {view ? t("No packs yet. Import a .zip pack to start.") : t("Loading...")}
            </p>
          )}
          {view && view.packs.length > 1 ? (
            <p className="mt-1 text-xs text-zinc-500">{t("When two packs change the same file, the lower one wins.")}</p>
          ) : null}
        </section>

        {view && view.targets.length > 0 ? (
          <section className="flex flex-col gap-2">
            <h3 className="text-xs font-medium uppercase tracking-wide text-zinc-500">{t("Roblox version")}</h3>
            {view.robloxUpdated && target?.current && target.status !== "applied" ? (
              <div className="flex items-center justify-between gap-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                <span className="text-sm text-amber-100">{t("New Roblox version: mods are not on it yet")}</span>
                <Button size="sm" variant="tinted" disabled={busy || target.inUse || enabledCount === 0} onClick={() => void apply(target.dir)}>
                  <RotateCcw size={14} /> {t("Apply again")}
                </Button>
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={targetDir}
                ariaLabel={t("Roblox version")}
                onChange={setTargetDir}
                options={view.targets.map((x) => ({
                  value: x.dir,
                  label: x.current ? t("{{label}} (current)", { label: x.label }) : x.label,
                }))}
                className="min-w-56"
              />
              {target ? <span className="text-xs text-zinc-400">{statusText(target, t)}</span> : null}
            </div>
            <p className="text-xs text-zinc-500">{t("Mods in this Roblox version also show when you play from the website.")}</p>
            {target?.inUse ? <p className="text-xs text-amber-300">{t("Close the Roblox windows that use this version first.")}</p> : null}
            {target ? (
              <div className="flex gap-2">
                <Button
                  variant="brand"
                  size="sm"
                  disabled={busy || target.inUse || enabledCount === 0}
                  onClick={() => void apply(target.dir)}
                >
                  <Sparkles size={14} /> {t("Apply")}
                </Button>
                {target.status !== "notApplied" ? (
                  <Button variant="secondary" size="sm" disabled={busy || target.inUse} onClick={() => void restore(target.dir)}>
                    <Undo2 size={14} /> {t("Remove mods")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : view?.supported ? (
          <p className="text-sm text-zinc-500">{t("No Roblox version found on this PC yet. Play once and come back.")}</p>
        ) : null}
      </div>
    </PageShell>
  );
}
