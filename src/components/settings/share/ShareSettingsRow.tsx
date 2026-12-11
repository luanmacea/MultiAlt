import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { useTr } from "../../../i18n/text";
import { useStore } from "../../../store";
import { useConfirmChanges } from "../../dialogs/ConfirmChangesDialog";
import { Button } from "../../ui/Button";
import { SettingRow } from "../settingsLayout";
import { SHARE_CODE_MAX_CHARS, SHARE_CODE_PREFIX, toPreviewChanges, type ShareChange, type SharePreview, type ShareSkip } from "./shareCode";

/**
 * Settings › Home › "Share settings" (item 13 do lote de referência,
 * 06/12/2026): copiar o código das minhas configurações e usar o de outra
 * pessoa. O código é entrada não confiável: só o backend o lê
 * (data/settings/share_code.rs, lista fixa em share_keys.json); aqui ele passa
 * pela prévia "Review the changes" e só grava com o "Apply". O "Undo" do toast
 * volta os valores de antes das chaves que mudaram.
 */

/** O começo de um código, como exemplo na caixa (não é texto para traduzir). */
const CODE_HINT = `${SHARE_CODE_PREFIX}…`;

const SKIP_REASON: Record<ShareSkip["reason"], string> = {
  unknown: "not allowed",
  invalid: "invalid value",
  pro: "PRO only",
  same: "already the same",
  protected: "kept, because it could close your Roblox windows",
};

export function ShareSettingsRow({ onApplied }: { onApplied?: () => void }) {
  const t = useTr();
  const store = useStore();
  const { ask, dialog } = useConfirmChanges();
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const copyMine = async () => {
    try {
      const code = await invoke<string>("export_settings_code");
      await navigator.clipboard.writeText(code);
      store.addToast(t("Settings code copied"), "success");
    } catch (e) {
      store.addToast(t(String(e)), "error");
    }
  };

  const undo = async (changes: ShareChange[]) => {
    for (const change of changes) {
      await store.updateSetting(change.section, change.key, change.before);
    }
    await store.reloadSettings();
    onApplied?.();
    store.addToast(t("Settings restored"), "success");
  };

  const check = async () => {
    const code = pasted.trim();
    setError("");
    // O teto vale aqui também: um texto enorme nem vai para o backend.
    if (code.length > SHARE_CODE_MAX_CHARS) {
      setError(t("This code is too long."));
      return;
    }
    setBusy(true);
    try {
      let preview: SharePreview;
      try {
        preview = await invoke<SharePreview>("preview_settings_code", { code });
      } catch (e) {
        // As mensagens do backend são fixas (nunca repetem o texto colado).
        setError(t(String(e)));
        return;
      }
      const left = preview.skipped.filter((s) => s.reason !== "same");
      const intro = (
        <>
          {t("A settings code only carries launch, window, FPS, FastFlags, Anti-AFK, reconnect and memory options. Never accounts, cookies, passwords, folders or webhooks.")}
          {left.length > 0 ? (
            <span className="mt-2 block" data-testid="share-skipped">
              {t("Left out:")}{" "}
              {left.map((s, i) => (
                <span key={`${s.key}:${i}`}>
                  {i > 0 ? ", " : ""}
                  <code>{s.key}</code> ({t(SKIP_REASON[s.reason] ?? "invalid value")})
                </span>
              ))}
            </span>
          ) : null}
        </>
      );
      const ok = await ask({
        title: t("Review the settings code"),
        intro,
        changes: toPreviewChanges(preview),
        confirmLabel: t("Apply"),
      });
      if (!ok) return;
      let changed: string[];
      try {
        changed = await invoke<string[]>("apply_settings_code", { code });
      } catch (e) {
        setError(t(String(e)));
        return;
      }
      await store.reloadSettings();
      onApplied?.();
      setPasted("");
      setPasting(false);
      const applied = new Set(changed);
      const undoable = preview.changes.filter((c) => applied.has(`${c.section}.${c.key}`));
      store.addToast(
        t("Settings code applied"),
        "success",
        undoable.length > 0 ? { action: { label: t("Undo"), run: () => void undo(undoable) }, durationMs: 10_000 } : undefined
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SettingRow
        label={t("Copy my settings code")}
        description={t("Launch spacing, Multi Roblox, the window grid, FPS, graphics, FastFlags, Anti-AFK timing, reconnect and the memory limit. Never your accounts, cookies, passwords or folders.")}
        control={
          <Button variant="secondary" size="sm" onClick={() => void copyMine()}>
            {t("Copy code")}
          </Button>
        }
      />
      <SettingRow
        label={t("Use a settings code")}
        description={t("You see every change before anything is saved, and can undo it right after.")}
        control={
          pasting ? null : (
            <Button variant="secondary" size="sm" onClick={() => setPasting(true)}>
              {t("Paste a code")}
            </Button>
          )
        }
        below={
          pasting ? (
            <div className="flex flex-col gap-2">
              <textarea
                value={pasted}
                onChange={(e) => {
                  setPasted(e.target.value);
                  setError("");
                }}
                maxLength={SHARE_CODE_MAX_CHARS}
                aria-label={t("Settings code to use")}
                aria-invalid={error ? true : undefined}
                placeholder={CODE_HINT}
                spellCheck={false}
                rows={3}
                className="ui-field dlg-mono w-full"
              />
              {error ? (
                <div role="alert" className="set-callout set-callout-danger my-0">
                  {error}
                </div>
              ) : null}
              <div className="flex gap-2">
                <Button variant="tinted" size="sm" onClick={() => void check()} disabled={busy || pasted.trim() === ""}>
                  {t("Check code")}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setPasting(false);
                    setPasted("");
                    setError("");
                  }}
                >
                  {t("Cancel")}
                </Button>
              </div>
            </div>
          ) : null
        }
      />
      {dialog}
    </>
  );
}
