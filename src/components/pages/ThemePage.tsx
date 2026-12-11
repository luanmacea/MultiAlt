import { Suspense, lazy, useEffect, useMemo, useRef, useState, type CSSProperties, type ChangeEvent, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, FileDown, FileUp, Gamepad2, Palette, Play, Plus, RotateCcw, Save, Trash2, Users } from "lucide-react";
import { useStore as useAppStore } from "../../store";
import { tr, useTr as useText } from "../../i18n/text";
import { useConfirm, usePrompt as usePromptDialog } from "../../hooks/usePrompt.tsx";
import {
  DEFAULT_FONT_MONO,
  DEFAULT_FONT_SANS,
  DEFAULT_THEME,
  SYSTEM_FONT_MONO,
  SYSTEM_FONT_SANS,
  THEME_PRESETS,
  normalizeTheme,
} from "../../theme";
import { MONO_GOOGLE_PRESETS, SANS_GOOGLE_PRESETS, googlePresetToSpec, type FontKind } from "../../fontPresets";
import type { ThemeData, ThemeFontSpec } from "../../types";
import { IS_PRO_BUILD } from "../../pro/edition";
import { GradientLockedRow } from "../../pro/gradient/GradientLockedRow";
import { BackgroundLockedRow } from "../../pro/background/BackgroundLockedRow";
import { Button } from "../ui/Button";
import { ColorRow } from "../ui/ColorRow";
import { Select } from "../ui/Select";
import { ToggleRow } from "../ui/ToggleRow";
import { PageShell } from "./PageShell";
import { MotionSection } from "./theme/MotionSection";

/*
 * Theme page: every color, the accent, the fonts and the gallery at once, with
 * a live preview of the app. Edits paint the whole app immediately
 * (`applyThemePreview`); only Save writes RAMTheme.ini, and leaving the page
 * unsaved puts the saved theme back.
 */

// PRO build only: the gradient editor. In the free build the constant is false
// at compile time and the import disappears from the bundle.
const ProGradientSection = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.GradientThemeSection })))
  : null;

const ProBackgroundSection = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.BackgroundThemeSection })))
  : null;

interface CustomPreset {
  id: string;
  name: string;
  theme: ThemeData;
}

/** A gallery tile is either a built-in look or one of the user's presets. */
type Pick = { kind: "builtin"; id: string } | { kind: "custom"; id: string } | null;

const ACCENT_SWATCHES = [
  "#8F95FF",
  "#5865F2",
  "#A78BFA",
  "#38BDF8",
  "#2DD4BF",
  "#4ADE80",
  "#FBBF24",
  "#FB923C",
  "#F472B6",
  "#F87171",
];

const NEXT_BUTTON_STYLE: Record<string, string> = { Flat: "Popup", Popup: "Standard", Standard: "Flat" };
const CUSTOM_SUFFIX = " (Custom)";

const fingerprint = (theme: ThemeData | null | undefined) => JSON.stringify(normalizeTheme(theme));
const sameTheme = (a: ThemeData | null | undefined, b: ThemeData | null | undefined) => fingerprint(a) === fingerprint(b);
const shownName = (name: string) => (name.endsWith(CUSTOM_SUFFIX) ? name.slice(0, -CUSTOM_SUFFIX.length) : name);
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function fileBytes(file: File): Promise<number[]> {
  return Array.from(new Uint8Array(await file.arrayBuffer()));
}

function cloneFont(spec: ThemeFontSpec): ThemeFontSpec {
  return JSON.parse(JSON.stringify(spec)) as ThemeFontSpec;
}

type FontOption = { value: string; label: string };

// As opções fixas levam `label:` para o extrator achar a chave; o `<Select>`
// traduz o rótulo (B13 D8).
const FONT_SLOTS: Record<FontKind, { key: "font_sans" | "font_mono"; base: ThemeFontSpec; system: ThemeFontSpec; label: string; defaultOption: FontOption; systemOption: FontOption }> = {
  sans: {
    key: "font_sans",
    base: DEFAULT_FONT_SANS,
    system: SYSTEM_FONT_SANS,
    label: "Sans",
    defaultOption: { value: "default", label: "Default (Figtree)" },
    systemOption: { value: "system", label: "System UI" },
  },
  mono: {
    key: "font_mono",
    base: DEFAULT_FONT_MONO,
    system: SYSTEM_FONT_MONO,
    label: "Mono",
    defaultOption: { value: "default", label: "Default (JetBrains Mono)" },
    systemOption: { value: "system", label: "System Mono" },
  },
};

function sameFont(a: ThemeFontSpec, b: ThemeFontSpec): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The list value that stands for the font in `slot`. */
function fontValue(spec: ThemeFontSpec, slot: FontKind): string {
  const { base, system } = FONT_SLOTS[slot];
  if (sameFont(spec, base)) return "default";
  if (sameFont(spec, system)) return "system";
  if (spec.source === "local" && spec.local?.file) return `local:${spec.local.file}`;
  return `${spec.source}:${spec.family}`;
}

function fontOptions(spec: ThemeFontSpec, slot: FontKind): FontOption[] {
  const meta = FONT_SLOTS[slot];
  const google = slot === "sans" ? SANS_GOOGLE_PRESETS : MONO_GOOGLE_PRESETS;
  const options = [
    meta.defaultOption,
    meta.systemOption,
    ...google.map((p) => ({ value: `google:${p.family}`, label: p.label })),
  ];
  if (spec.source === "local" && spec.local?.file) {
    options.push({ value: `local:${spec.local.file}`, label: tr("Local: {{name}}", { name: spec.family || spec.local.file }) });
  }
  const current = fontValue(spec, slot);
  if (!options.some((o) => o.value === current)) options.unshift({ value: current, label: current });
  return options;
}

/** Colors of a tile's thumbnail. */
function swatchStyle(theme: ThemeData): CSSProperties {
  return {
    ["--sw-ground" as string]: theme.forms_background,
    ["--sw-side" as string]: theme.accounts_background,
    ["--sw-card" as string]: theme.buttons_background,
    ["--sw-line" as string]: theme.buttons_border,
    ["--sw-ink" as string]: theme.accounts_foreground,
    ["--sw-muted" as string]: theme.label_foreground,
    ["--sw-accent" as string]: theme.accent_color || theme.toggle_on_background || "#5865F2",
  };
}

function PresetTile({ label, theme, pressed, onPick }: { label: string; theme: ThemeData; pressed: boolean; onPick: () => void }) {
  return (
    <button type="button" className="th-preset" aria-pressed={pressed} onClick={onPick}>
      <span className="th-swatch" aria-hidden="true" style={swatchStyle(theme)}>
        <span className="th-swatch-side">
          <span className="th-swatch-nav" data-on="true" />
          <span className="th-swatch-nav" />
          <span className="th-swatch-nav" />
        </span>
        <span className="th-swatch-main">
          <span className="th-swatch-bar" />
          <span className="th-swatch-cards">
            <span className="th-swatch-card" />
            <span className="th-swatch-card" />
            <span className="th-swatch-card" />
          </span>
          <span className="th-swatch-cta" />
        </span>
      </span>
      <span className="th-preset-name">
        <span className="min-w-0 truncate">{label}</span>
        {pressed ? <Check size={14} strokeWidth={2.4} className="th-preset-check" aria-hidden="true" /> : null}
      </span>
    </button>
  );
}

/** The app in miniature, painted by the theme being edited. Look only: nothing in it is reachable. */
function ThemePreview() {
  const t = useText();
  const accounts = [
    { name: "Builderman_01", state: "ingame", selected: true },
    { name: "NightOwl", state: "online", selected: false },
    { name: "Pixelmancer", state: "offline", selected: false },
  ];
  return (
    <aside className="th-preview" aria-label={t("Preview")}>
      <h2 className="th-heading">{t("Preview")}</h2>
      <div className="th-mock" aria-hidden="true">
        <div className="th-mock-titlebar theme-titlebar">
          <span className="th-mock-brand">MultiAlt</span>
          <span className="th-mock-window">
            <span />
            <span />
          </span>
        </div>
        <div className="th-mock-body">
          <div className="th-mock-side">
            <span className="th-mock-nav nav-item-active">
              <Users size={12} />
              {t("Accounts")}
            </span>
            <span className="th-mock-nav">
              <Gamepad2 size={12} />
              {t("Session")}
            </span>
            <span className="th-mock-nav">
              <Palette size={12} />
              {t("Theme")}
            </span>
          </div>
          <div className="th-mock-main theme-panel">
            <div className="th-mock-group theme-group-header">
              <strong>{t("Default")}</strong>
              <span>3</span>
            </div>
            <div className="th-mock-cards">
              {accounts.map((a) => (
                <div key={a.name} className="th-mock-card" data-selected={a.selected ? "" : undefined}>
                  <span className="th-mock-avatar theme-avatar" data-state={a.state}>
                    {a.name.charAt(0)}
                  </span>
                  <span className="th-mock-name">{a.name}</span>
                </div>
              ))}
            </div>
            <div className="th-mock-field">
              <span className="theme-label theme-label-bg">{t("Place ID")}</span>
              <span className="th-mock-input ui-field ui-field-sm">606849621</span>
            </div>
            <div className="th-mock-actions">
              <span className="ui-btn ui-btn-secondary ui-btn-sm">{t("Join")}</span>
              <span className="ui-switch" data-on="false" />
              <span className="ui-switch" data-on="true" />
              <span className="th-mock-link">{t("Online")}</span>
            </div>
            <span className="th-mock-cta ui-btn ui-btn-brand ui-btn-sm">
              <Play size={12} strokeWidth={2.4} fill="currentColor" />
              {t("Choose Game")}
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
}

function LockedBackgroundSection() {
  const t = useText();
  return (
    <section className="th-section" aria-labelledby="theme-background-heading" data-testid="theme-background-section">
      <div className="th-section-head">
        <h2 id="theme-background-heading" className="th-heading">
          {t("Background image")}
        </h2>
      </div>
      <BackgroundLockedRow />
    </section>
  );
}

function LockedGradientSection() {
  const t = useText();
  return (
    <section className="th-section" aria-labelledby="theme-gradient-heading" data-testid="theme-gradient-section">
      <div className="th-section-head">
        <h2 id="theme-gradient-heading" className="th-heading">
          {t("Background gradient")}
        </h2>
      </div>
      <GradientLockedRow />
    </section>
  );
}

function Category({ title, wide, children }: { title: string; wide?: boolean; children: ReactNode }) {
  const t = useText();
  return (
    <section className={wide ? "th-section th-group-wide" : "th-section"}>
      <h2 className="th-heading">{t(title)}</h2>
      <div className="th-rows">{children}</div>
    </section>
  );
}

export function ThemePage({ active, onLeave }: { active: boolean; onLeave: () => void }) {
  const t = useText();
  const store = useAppStore();
  const prompt = usePromptDialog();
  const confirm = useConfirm();

  const [draft, setDraft] = useState<ThemeData>(() => normalizeTheme(store.theme ?? DEFAULT_THEME));
  const [saved, setSaved] = useState<ThemeData>(draft);
  const [customs, setCustoms] = useState<CustomPreset[]>([]);
  const [picked, setPicked] = useState<Pick>(null);

  const fontSlot = useRef<FontKind>("sans");
  const fontInput = useRef<HTMLInputElement>(null);
  const presetInput = useRef<HTMLInputElement>(null);
  const wasActive = useRef(false);
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const storeRef = useRef(store);
  storeRef.current = store;

  useEffect(() => {
    if (!active) {
      if (wasActive.current) storeRef.current.applyThemePreview(savedRef.current);
      wasActive.current = false;
      return;
    }
    wasActive.current = true;
    const opened = normalizeTheme(storeRef.current.theme ?? DEFAULT_THEME);
    setDraft(opened);
    setSaved(opened);
    storeRef.current.applyThemePreview(opened);
    const builtin = THEME_PRESETS.find((p) => sameTheme(p.theme, opened));
    setPicked(builtin ? { kind: "builtin", id: builtin.id } : null);

    let cancelled = false;
    invoke<CustomPreset[]>("get_theme_presets")
      .then((list) => (Array.isArray(list) ? list : []))
      .catch(() => [] as CustomPreset[])
      .then((list) => {
        if (cancelled) return;
        setCustoms(list);
        if (!builtin) {
          const mine = list.find((p) => sameTheme(p.theme, opened));
          if (mine) setPicked({ kind: "custom", id: mine.id });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [active]);

  const sortedCustoms = useMemo(
    () => [...customs].sort((a, b) => shownName(a.name).localeCompare(shownName(b.name))),
    [customs]
  );

  if (!active) return null;

  const report = (e: unknown) => store.addToast(t("Error: {{error}}", { error: errorText(e) }));
  const dirty = fingerprint(draft) !== fingerprint(saved);

  function show(next: ThemeData) {
    setDraft(next);
    store.applyThemePreview(next);
  }

  function edit(change: Partial<ThemeData>) {
    show({ ...draft, ...change });
  }

  function pickedPreset(): { name: string; theme: ThemeData } | null {
    if (!picked) return null;
    if (picked.kind === "builtin") {
      const p = THEME_PRESETS.find((x) => x.id === picked.id);
      return p ? { name: p.label, theme: p.theme } : null;
    }
    const c = customs.find((x) => x.id === picked.id);
    return c ? { name: shownName(c.name), theme: c.theme } : null;
  }

  const isLit = (kind: "builtin" | "custom", id: string, theme: ThemeData) =>
    picked?.kind === kind && picked.id === id && sameTheme(theme, draft);

  function rememberCustom(preset: CustomPreset) {
    setCustoms((list) => [...list.filter((p) => p.id !== preset.id), preset]);
    setPicked({ kind: "custom", id: preset.id });
  }

  async function save() {
    const normalized = normalizeTheme(draft);
    try {
      await store.saveTheme(normalized);
      setSaved(normalized);
      store.addToast(t("Theme saved"));
    } catch (e) {
      report(e);
    }
  }

  async function savePreset() {
    const suggestion = pickedPreset()?.name ?? t("My Preset");
    const answer = await prompt(t("Preset name:"), suggestion);
    const name = answer?.trim();
    if (!name) return;
    try {
      const preset = await invoke<CustomPreset>("save_theme_preset", { name, theme: normalizeTheme(draft) });
      rememberCustom(preset);
      store.addToast(t("Saved the {{name}} preset", { name: shownName(preset.name) }));
    } catch (e) {
      report(e);
    }
  }

  async function exportPreset() {
    const suggestion = pickedPreset()?.name ?? t("theme-preset");
    const answer = await prompt(t("Name for the exported file (no extension):"), suggestion);
    if (answer === null || answer === undefined) return;
    const name = answer.trim() || suggestion;
    try {
      const path = await invoke<string>("export_theme_preset_file", { name, theme: normalizeTheme(draft) });
      store.addToast(t("Preset written to {{path}}", { path }));
    } catch (e) {
      report(e);
    }
  }

  async function deletePreset() {
    if (picked?.kind !== "custom") return;
    const target = customs.find((p) => p.id === picked.id);
    if (!target) return;
    const name = shownName(target.name);
    if (!(await confirm(t('Delete the "{{name}}" preset?', { name }), true))) return;
    try {
      await invoke("delete_theme_preset", { presetId: target.id });
      setCustoms((list) => list.filter((p) => p.id !== target.id));
      setPicked({ kind: "builtin", id: THEME_PRESETS[0].id });
      store.addToast(t("Preset {{name}} deleted", { name }));
    } catch (e) {
      report(e);
    }
  }

  function takePickedFile(event: ChangeEvent<HTMLInputElement>): File | undefined {
    const input = event.target;
    const picked = input.files?.item(0) ?? undefined;
    input.value = "";
    return picked;
  }

  async function onPresetFile(event: ChangeEvent<HTMLInputElement>) {
    const file = takePickedFile(event);
    if (!file) return;
    try {
      const preset = await invoke<CustomPreset>("import_theme_preset_bytes", {
        fileName: file.name,
        fileData: await fileBytes(file),
      });
      rememberCustom(preset);
      show(normalizeTheme(preset.theme));
      store.addToast(t("Preset {{name}} imported", { name: shownName(preset.name) }));
    } catch (e) {
      report(e);
    }
  }

  async function onFontFile(event: ChangeEvent<HTMLInputElement>) {
    const file = takePickedFile(event);
    if (!file) return;
    const slot = FONT_SLOTS[fontSlot.current];
    try {
      const asset = await invoke<{ file: string; suggested_family: string }>("import_theme_font_bytes", {
        fileName: file.name,
        fileData: await fileBytes(file),
      });
      const family = asset.suggested_family || "Custom Font";
      edit({
        [slot.key]: {
          source: "local",
          family,
          fallbacks: [...slot.base.fallbacks],
          local: { file: asset.file, weight: 400, style: "normal" },
        },
      });
      store.addToast(t("Imported font: {{name}}", { name: family }));
    } catch (e) {
      report(e);
    }
  }

  function chooseFont(kind: FontKind, value: string) {
    const slot = FONT_SLOTS[kind];
    let next: ThemeFontSpec | null = null;
    if (value === "default") next = cloneFont(slot.base);
    else if (value === "system") next = cloneFont(slot.system);
    else if (value.startsWith("google:")) {
      const family = value.slice("google:".length);
      const preset = (kind === "sans" ? SANS_GOOGLE_PRESETS : MONO_GOOGLE_PRESETS).find((p) => p.family === family);
      if (preset) next = googlePresetToSpec(preset);
    }
    if (next) edit({ [slot.key]: next });
  }

  const normalized = normalizeTheme(draft);
  const accent = (draft.accent_color ?? "").toLowerCase();
  const style = draft.button_style in NEXT_BUTTON_STYLE ? draft.button_style : "Flat";

  const fontRow = (kind: FontKind) => {
    const meta = FONT_SLOTS[kind];
    const spec = normalized[meta.key]!;
    return (
      <div className="th-font-row" key={kind}>
        <span className="th-font-label ui-label">{meta.label}</span>
        <Select
          className="th-font-select"
          value={fontValue(spec, kind)}
          options={fontOptions(spec, kind)}
          onChange={(v) => chooseFont(kind, v)}
        />
        <Button
          size="sm"
          onClick={() => {
            fontSlot.current = kind;
            fontInput.current?.click();
          }}
        >
          {t("Import Local")}
        </Button>
      </div>
    );
  };

  return (
    <PageShell
      title={t("Theme")}
      description={t(
        "Colors and fonts apply to the whole app while you edit. Save to keep them; leaving the page without saving puts the saved theme back."
      )}
      onLeave={onLeave}
      dataTour="theme-page"
      tour="theme"
      bodyClassName="th-page overflow-y-auto"
      actions={
        <>
          <Button variant="ghost" onClick={() => show(normalizeTheme(DEFAULT_THEME))}>
            <RotateCcw size={14} aria-hidden="true" />
            {t("Back to defaults")}
          </Button>
          <Button disabled={!dirty} onClick={() => show(saved)}>
            {t("Discard changes")}
          </Button>
          <Button variant="tinted" data-tour="theme-save" onClick={() => void save()}>
            <Save size={14} aria-hidden="true" />
            {t("Save")}
          </Button>
        </>
      }
    >
      <input
        ref={fontInput}
        type="file"
        hidden
        accept=".ttf,.otf,.woff,.woff2"
        data-testid="import-font-file-input"
        onChange={(e) => void onFontFile(e)}
      />
      <input
        ref={presetInput}
        type="file"
        hidden
        accept=".json,.ram-theme.json,.zip,.ram-theme.zip"
        data-testid="import-preset-file-input"
        onChange={(e) => void onPresetFile(e)}
      />
      <div className="th-layout">
        <div className="th-editor">
          <section className="th-section" data-tour="theme-presets">
            <div className="th-section-head">
              <h2 className="th-heading">{t("Presets")}</h2>
              <div className="th-section-tools">
                <Button size="sm" onClick={() => void savePreset()}>
                  <Plus size={14} aria-hidden="true" />
                  {t("Save Preset")}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => presetInput.current?.click()}>
                  <FileUp size={14} aria-hidden="true" />
                  {t("Import File")}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => void exportPreset()}>
                  <FileDown size={14} aria-hidden="true" />
                  {t("Export File")}
                </Button>
                <Button variant="ghost" size="sm" disabled={picked?.kind !== "custom"} onClick={() => void deletePreset()}>
                  <Trash2 size={14} aria-hidden="true" />
                  {t("Delete Preset")}
                </Button>
              </div>
            </div>
            <div className="th-presets" role="group" aria-label={t("Built-in")}>
              {THEME_PRESETS.map((p) => (
                <PresetTile
                  key={p.id}
                  label={t(p.label)}
                  theme={p.theme}
                  pressed={isLit("builtin", p.id, p.theme)}
                  onPick={() => {
                    setPicked({ kind: "builtin", id: p.id });
                    show(normalizeTheme(p.theme));
                  }}
                />
              ))}
            </div>
            <h3 className="th-subheading">{t("Custom")}</h3>
            {sortedCustoms.length === 0 ? <p className="th-note">{t("You have no presets of your own yet")}</p> : null}
            <div className="th-presets" role="group" aria-label={t("Custom")}>
              {sortedCustoms.map((p) => (
                <PresetTile
                  key={p.id}
                  label={shownName(p.name)}
                  theme={p.theme}
                  pressed={isLit("custom", p.id, p.theme)}
                  onPick={() => {
                    setPicked({ kind: "custom", id: p.id });
                    show(normalizeTheme(p.theme));
                  }}
                />
              ))}
            </div>
          </section>

          <section className="th-section">
            <h2 className="th-heading">{t("Accent")}</h2>
            <div className="th-accents">
              {ACCENT_SWATCHES.map((color) => {
                const name = t("Accent {{color}}", { color });
                return (
                  <button
                    key={color}
                    type="button"
                    className="th-accent"
                    aria-label={name}
                    title={name}
                    aria-pressed={accent === color.toLowerCase()}
                    style={{ ["--swatch" as string]: color }}
                    onClick={() => edit({ accent_color: color })}
                  />
                );
              })}
            </div>
            <ColorRow label="Custom color" value={draft.accent_color ?? ""} onChange={(v) => edit({ accent_color: v })} />
          </section>

          {ProGradientSection ? (
            <Suspense fallback={null}>
              <ProGradientSection />
            </Suspense>
          ) : (
            <LockedGradientSection />
          )}

          {ProBackgroundSection ? (
            <Suspense fallback={null}>
              <ProBackgroundSection theme={draft} onMatchAccent={(color: any) => edit({ accent_color: color })} />
            </Suspense>
          ) : (
            <LockedBackgroundSection />
          )}

          <MotionSection />

          <div className="th-groups" data-tour="theme-colors">
            <Category title="Accounts">
              <ColorRow label="Background" value={draft.accounts_background} onChange={(v) => edit({ accounts_background: v })} />
              <ColorRow label="Foreground" value={draft.accounts_foreground} onChange={(v) => edit({ accounts_foreground: v })} />
              <ToggleRow label="Light Avatars" checked={!!draft.light_images} onChange={(v) => edit({ light_images: v })} />
              <ToggleRow label="Show Headers" checked={!!draft.show_headers} onChange={(v) => edit({ show_headers: v })} />
            </Category>
            <Category title="Buttons">
              <ColorRow label="Background" value={draft.buttons_background} onChange={(v) => edit({ buttons_background: v })} />
              <ColorRow label="Foreground" value={draft.buttons_foreground} onChange={(v) => edit({ buttons_foreground: v })} />
              <ColorRow label="Border" value={draft.buttons_border} onChange={(v) => edit({ buttons_border: v })} />
              <ColorRow
                label="Toggle On"
                value={draft.toggle_on_background || DEFAULT_THEME.toggle_on_background!}
                onChange={(v) => edit({ toggle_on_background: v })}
              />
              <ColorRow
                label="Toggle Off"
                value={draft.toggle_off_background || DEFAULT_THEME.toggle_off_background!}
                onChange={(v) => edit({ toggle_off_background: v })}
              />
              <ColorRow
                label="Toggle Knob"
                value={draft.toggle_knob_background || "#FFFFFF"}
                onChange={(v) => edit({ toggle_knob_background: v })}
              />
              <div className="flex items-center justify-between gap-3 py-1">
                <span className="ui-label">{t("Button Style")}</span>
                <Button size="sm" onClick={() => edit({ button_style: NEXT_BUTTON_STYLE[style] })}>
                  {t(style)}
                </Button>
              </div>
            </Category>
            <Category title="Forms">
              <ColorRow label="Background" value={draft.forms_background} onChange={(v) => edit({ forms_background: v })} />
              <ColorRow label="Foreground" value={draft.forms_foreground} onChange={(v) => edit({ forms_foreground: v })} />
              <ToggleRow label="Dark title bar" checked={!!draft.dark_top_bar} onChange={(v) => edit({ dark_top_bar: v })} />
            </Category>
            <Category title="Text Boxes">
              <ColorRow label="Background" value={draft.textboxes_background} onChange={(v) => edit({ textboxes_background: v })} />
              <ColorRow label="Foreground" value={draft.textboxes_foreground} onChange={(v) => edit({ textboxes_foreground: v })} />
              <ColorRow label="Border" value={draft.textboxes_border} onChange={(v) => edit({ textboxes_border: v })} />
            </Category>
            <Category title="Labels">
              <ColorRow label="Background" value={draft.label_background} onChange={(v) => edit({ label_background: v })} />
              <ColorRow label="Foreground" value={draft.label_foreground} onChange={(v) => edit({ label_foreground: v })} />
              <ToggleRow
                label="Transparent BG"
                checked={!!draft.label_transparent}
                onChange={(v) => edit({ label_transparent: v })}
              />
            </Category>
            <Category title="Fonts" wide>
              {fontRow("sans")}
              {fontRow("mono")}
              <p className="th-note th-font-tip">
                {t(
                  "Tip: exporting uses .ram-theme.json unless you use local font files; local fonts export as a .ram-theme.zip bundle."
                )}
              </p>
            </Category>
          </div>
        </div>
        <ThemePreview />
      </div>
    </PageShell>
  );
}
