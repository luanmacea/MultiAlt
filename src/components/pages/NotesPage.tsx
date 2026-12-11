import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FileDown, FileUp, KeyRound, ListChecks, Lock, LockOpen, Pencil, Plus, Trash2 } from "lucide-react";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import { useConfirm, usePrompt } from "../../hooks/usePrompt";
import { Button } from "../ui/Button";
import { PageShell } from "./PageShell";
import {
  MAX_TABS,
  MAX_TEXT_CHARS,
  addTab,
  applyTradeTemplate,
  removeTab,
  renameTab,
  updateTabText,
  type NoteTab,
  type NotesView,
} from "../../notes/notes";

/** Quanto esperar depois da última tecla para gravar. */
const SAVE_DELAY_MS = 600;

/**
 * Página Notes: bloco de notas com abas, para lista de trade, lembretes e o que
 * mais a pessoa quiser guardar (docs/features/notes.md). Grava sozinha no
 * `RAMNotes.json` pelo backend; salvar e abrir `.txt` também passam pelo backend
 * (janela nativa do Windows), nunca pelo frontend.
 *
 * O PIN é uma **trava de tela**: tranca a página e o backend deixa de entregar o
 * texto, mas o arquivo não é criptografado. A tela diz isso com todas as letras.
 */
export function NotesPage({ active, onLeave }: { active: boolean; onLeave: () => void }) {
  const t = useTr();
  const store = useStore();
  const prompt = usePrompt();
  const confirm = useConfirm();

  const [loaded, setLoaded] = useState(false);
  const [tabs, setTabs] = useState<NoteTab[]>([]);
  const [activeId, setActiveId] = useState("");
  const [pinSet, setPinSet] = useState(false);
  const [locked, setLocked] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "error">("saved");
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const dirtyRef = useRef(false);
  const latestRef = useRef({ tabs, activeId });
  latestRef.current = { tabs, activeId };
  const toastRef = useRef(store.addToast);
  toastRef.current = store.addToast;

  const load = useCallback(async () => {
    try {
      const view = await invoke<NotesView>("notes_get");
      setTabs(view.tabs);
      setActiveId(view.active);
      setPinSet(view.pinSet);
      setLocked(view.locked);
      setLoadError(null);
      dirtyRef.current = false;
      setLoaded(true);
    } catch (e) {
      setLoadError(String(e));
    }
  }, []);

  // Cada vez que a página abre, lê do backend: ele é a fonte (backup restaurado, trava).
  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  const flush = useCallback(async () => {
    if (!dirtyRef.current) return;
    const { tabs: toSave, activeId: current } = latestRef.current;
    dirtyRef.current = false;
    setSaveState("saving");
    try {
      await invoke("notes_save", { tabs: toSave, active: current });
      if (!dirtyRef.current) setSaveState("saved");
    } catch (e) {
      dirtyRef.current = true;
      setSaveState("error");
      toastRef.current(String(e), "error");
    }
  }, []);

  // Gravação adiada: junta as teclas e grava uma vez.
  useEffect(() => {
    if (!dirtyRef.current || locked) return;
    const timer = window.setTimeout(() => void flush(), SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [tabs, activeId, locked, flush]);

  // Saiu da página (ou fechou): grava o que faltava.
  useEffect(() => {
    if (!active) void flush();
  }, [active, flush]);
  useEffect(() => () => void flush(), [flush]);

  function change(next: { tabs: NoteTab[]; activeId: string }) {
    dirtyRef.current = true;
    setSaveState("saving");
    setTabs(next.tabs);
    setActiveId(next.activeId);
  }

  const current = tabs.find((x) => x.id === activeId) ?? tabs[0];

  function onNewTab() {
    const next = addTab(tabs, activeId, t("New note"));
    if (!next) {
      store.addToast(t("Notes are limited to {{count}} tabs", { count: MAX_TABS }), "error");
      return;
    }
    change(next);
  }

  async function onRename() {
    if (!current) return;
    const name = await prompt(t("Tab name"), current.title, { maxLength: 40 });
    if (name === null) return;
    change({ tabs: renameTab(tabs, current.id, name), activeId });
  }

  async function onClose() {
    if (!current) return;
    if (current.text.trim() !== "") {
      const ok = await confirm(t("Delete the note “{{name}}”? Its text is removed from this PC.", { name: current.title }), true);
      if (!ok) return;
    }
    change(removeTab(tabs, activeId, current.id));
  }

  function onTemplate() {
    if (!current) return;
    change({ tabs: updateTabText(tabs, current.id, applyTradeTemplate(current.text)), activeId });
  }

  async function onExport() {
    if (!current) return;
    await flush();
    try {
      const path = await invoke<string | null>("notes_export_txt", { tabId: current.id });
      if (path) store.addToast(t("Saved to {{path}}", { path }), "success");
    } catch (e) {
      store.addToast(String(e), "error");
    }
  }

  async function onImport() {
    try {
      const file = await invoke<{ name: string; text: string } | null>("notes_import_txt");
      if (!file) return;
      const next = addTab(tabs, activeId, file.name || t("New note"), file.text);
      if (!next) {
        store.addToast(t("Notes are limited to {{count}} tabs", { count: MAX_TABS }), "error");
        return;
      }
      change(next);
    } catch (e) {
      store.addToast(String(e), "error");
    }
  }

  async function onUnlock(event: FormEvent) {
    event.preventDefault();
    if (busy || pinInput === "") return;
    setBusy(true);
    try {
      const ok = await invoke<boolean>("notes_unlock", { pin: pinInput });
      if (!ok) {
        setPinError(t("Wrong PIN"));
        return;
      }
      setPinInput("");
      setPinError(null);
      await load();
    } catch (e) {
      // O backend responde com a chave do catálogo ("Wrong PIN", espera por erros seguidos).
      setPinError(t(String(e)));
    } finally {
      setBusy(false);
    }
  }

  async function onLockNow() {
    await flush();
    await invoke("notes_lock");
    await load();
  }

  async function askPin(message: string): Promise<string | null> {
    return prompt(message, "", { masked: true, maxLength: 32 });
  }

  async function onSetPin() {
    let currentPin: string | null = null;
    if (pinSet) {
      currentPin = await askPin(t("Current PIN"));
      if (currentPin === null) return;
    }
    const pin = await askPin(t("New PIN (4 to 32 characters)"));
    if (pin === null) return;
    const again = await askPin(t("Type the new PIN again"));
    if (again === null) return;
    if (pin !== again) {
      store.addToast(t("The two PINs do not match"), "error");
      return;
    }
    try {
      await invoke("notes_set_pin", { pin, current: currentPin });
      setPinSet(true);
      store.addToast(t("PIN set. The notes lock when you press Lock or reopen the app."), "success");
    } catch (e) {
      store.addToast(t(String(e)), "error");
    }
  }

  async function onRemovePin() {
    const currentPin = await askPin(t("Current PIN"));
    if (currentPin === null) return;
    try {
      await invoke("notes_clear_pin", { current: currentPin });
      setPinSet(false);
      store.addToast(t("PIN removed"), "success");
    } catch (e) {
      store.addToast(t(String(e)), "error");
    }
  }

  if (!active) return null;

  const tabStrip = (
    <div role="tablist" aria-label={t("Notes")} className="flex min-w-0 items-center gap-1 -mb-px overflow-x-auto">
      {tabs.map((tab) => {
        const selected = tab.id === current?.id;
        return (
          <button
            key={tab.id}
            role="tab"
            aria-selected={selected}
            disabled={locked}
            onClick={() => change({ tabs, activeId: tab.id })}
            className={`shrink-0 max-w-[14rem] truncate px-3 py-2.5 text-[12.5px] font-medium border-b-2 transition-colors outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--input-focus)] ${
              selected
                ? "border-[var(--accent-color)] text-[var(--panel-fg)]"
                : "border-transparent text-[var(--panel-muted)] hover:text-[var(--panel-fg)]"
            }`}
          >
            {tab.title}
          </button>
        );
      })}
      {!locked ? (
        <Button iconOnly size="sm" variant="ghost" aria-label={t("New note")} onClick={onNewTab}>
          <Plus size={15} aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );

  const header = (
    <>
      {pinSet && !locked ? (
        <Button size="sm" onClick={() => void onLockNow()}>
          <Lock size={14} aria-hidden="true" />
          {t("Lock now")}
        </Button>
      ) : null}
    </>
  );

  return (
    <PageShell
      title={t("Notes")}
      description={t("Quick notes and trade lists, saved on this PC")}
      onLeave={onLeave}
      dataTour="notes-page"
      toolbar={loaded ? tabStrip : undefined}
      actions={header}
      bodyClassName="flex min-h-0 flex-1 flex-col px-6 py-4"
    >
      {loadError ? (
        <p role="alert" className="text-[13px] text-[var(--status-invalid-ink,#ff6b6e)]">
          {loadError}
        </p>
      ) : !loaded ? null : locked ? (
        <form onSubmit={(e) => void onUnlock(e)} className="mx-auto mt-10 flex w-full max-w-sm flex-col gap-3">
          <div className="flex items-center gap-2 text-[15px] font-semibold">
            <Lock size={16} aria-hidden="true" />
            {t("Notes are locked")}
          </div>
          <input
            type="password"
            autoFocus
            aria-label={t("PIN")}
            value={pinInput}
            maxLength={32}
            onChange={(e) => {
              setPinInput(e.target.value);
              setPinError(null);
            }}
            className="ui-field w-full"
          />
          {pinError ? (
            <p role="alert" className="text-[12.5px] text-[var(--status-invalid-ink,#ff6b6e)]">
              {pinError}
            </p>
          ) : null}
          <div>
            <Button type="submit" variant="tinted" disabled={busy || pinInput === ""}>
              <LockOpen size={14} aria-hidden="true" />
              {t("Unlock")}
            </Button>
          </div>
          <p className="text-[12px] text-[var(--panel-muted)]">
            {t("The PIN only locks this screen. It is not encryption: the notes stay readable in the data folder and in backups.")}
            {" "}
            <strong className="font-semibold text-[var(--panel-fg)]">{t("Don't store passwords here.")}</strong>
          </p>
        </form>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1.5 pb-3">
            <Button size="sm" onClick={onTemplate}>
              <ListChecks size={14} aria-hidden="true" />
              {t("Trade list template")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void onImport()}>
              <FileUp size={14} aria-hidden="true" />
              {t("Open .txt")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void onExport()}>
              <FileDown size={14} aria-hidden="true" />
              {t("Save as .txt")}
            </Button>
            <span className="mx-1 h-4 w-px bg-[var(--panel-border,#ffffff1a)]" aria-hidden="true" />
            <Button size="sm" variant="ghost" onClick={() => void onRename()}>
              <Pencil size={14} aria-hidden="true" />
              {t("Rename")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void onClose()}>
              <Trash2 size={14} aria-hidden="true" />
              {t("Delete note")}
            </Button>
          </div>
          <textarea
            aria-label={t("Note text")}
            value={current?.text ?? ""}
            maxLength={MAX_TEXT_CHARS}
            spellCheck={false}
            onChange={(e) => current && change({ tabs: updateTabText(tabs, current.id, e.target.value), activeId })}
            className="ui-field min-h-0 w-full flex-1 resize-none font-mono text-[13px] leading-relaxed"
          />
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pt-3 text-[12px] text-[var(--panel-muted)]">
            <span aria-live="polite">
              {saveState === "saving" ? t("Saving…") : saveState === "error" ? t("Save failed") : t("Saved")}
            </span>
            <span className="flex flex-wrap items-center gap-1.5">
              <KeyRound size={13} aria-hidden="true" />
              {pinSet ? t("PIN lock is on.") : t("PIN lock is off.")}
              <Button size="sm" variant="ghost" onClick={() => void onSetPin()}>
                {pinSet ? t("Change PIN") : t("Set a PIN")}
              </Button>
              {pinSet ? (
                <Button size="sm" variant="ghost" onClick={() => void onRemovePin()}>
                  {t("Remove PIN")}
                </Button>
              ) : null}
            </span>
          </div>
          <p className="pt-1 text-[12px] text-[var(--panel-muted)]">
            {t("The PIN only locks this screen. It is not encryption: the notes stay readable in the data folder and in backups.")}
            {" "}
            <strong className="font-semibold text-[var(--panel-fg)]">{t("Don't store passwords here.")}</strong>
          </p>
        </>
      )}
    </PageShell>
  );
}
