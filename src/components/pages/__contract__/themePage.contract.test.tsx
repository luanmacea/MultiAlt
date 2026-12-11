import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../../hooks/usePrompt", async () => (await import("../../../test-utils/promptMocks")).promptModuleMock());

// Os dois editores PRO (gradiente e imagem) vêm de imports preguiçosos independentes.
// A imagem demora de propósito: com a máquina cheia ela já chegou depois do gradiente
// e o teste de ordem lia a lista cedo demais (falha de 09/12/2026).
vi.mock("../../../pro/background/BackgroundThemeSection", async (importOriginal) => {
  await new Promise((resolve) => setTimeout(resolve, 300));
  return await importOriginal();
});

import { ThemePage } from "../ThemePage";
import { setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";
import { confirmMock, promptAnswers, promptMock, resetPromptMocks } from "../../../test-utils/promptMocks";
import { DEFAULT_FONT_MONO, DEFAULT_FONT_SANS, DEFAULT_THEME, SYSTEM_FONT_SANS, THEME_PRESETS, normalizeTheme } from "../../../theme";
import { MONO_GOOGLE_PRESETS, SANS_GOOGLE_PRESETS, googlePresetToSpec } from "../../../fontPresets";
import type { ThemeData } from "../../../types";

/**
 * B13 contract: the Theme page (docs/gpl-rewrite/specs/B13-settings-theme.md,
 * "Página Theme"). Drives the real page with the store and Tauri doubles; the
 * existing ThemePage.test.tsx keeps covering the file pickers, discard/save,
 * the gallery highlight and the tutorial.
 */

interface Preset {
  id: string;
  name: string;
  theme: ThemeData;
}

let customPresets: Preset[];

function lastPreview(store: ReturnType<typeof setStore>): ThemeData {
  const calls = vi.mocked(store.applyThemePreview).mock.calls;
  return calls[calls.length - 1][0];
}

function section(name: string): HTMLElement {
  return screen.getByRole("heading", { level: 2, name }).closest("section") as HTMLElement;
}

function renderPage(theme: ThemeData | null = null) {
  const store = setStore({ theme });
  const onLeave = vi.fn();
  const view = render(<ThemePage active onLeave={onLeave} />);
  return { store, onLeave, view };
}

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  customPresets = [];
  setInvokeHandler((cmd, args) => {
    switch (cmd) {
      case "get_theme_presets":
        return customPresets;
      case "save_theme_preset": {
        const a = args as { name: string; theme: ThemeData };
        return { id: `${a.name.toLowerCase()}-1`, name: a.name, theme: a.theme };
      }
      case "delete_theme_preset":
        return undefined;
      case "export_theme_preset_file":
        return "C:/data/Exported.ram-theme.json";
      default:
        return undefined;
    }
  });
});

afterEach(cleanup);

describe("Theme page — layout", () => {
  it("has the page frame, the actions and the tour anchors", () => {
    const { view } = renderPage();
    expect(screen.getByRole("heading", { name: "Theme" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Colors and fonts apply to the whole app while you edit. Save to keep them; leaving the page without saving puts the saved theme back."
      )
    ).toBeInTheDocument();
    for (const name of ["Back to defaults", "Discard changes", "Save"]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
    for (const tour of ["theme-page", "theme-presets", "theme-colors", "theme-save"]) {
      expect(view.container.querySelector(`[data-tour="${tour}"]`) ?? document.querySelector(`[data-tour="${tour}"]`)).not.toBeNull();
    }
  });

  it("shows the sections in order: presets, accent, gradient, the six categories, and the preview", async () => {
    renderPage();
    // The gradient and image sections (PRO editors or the locked rows) are lazy and
    // independent: wait for both, or the list is read before the slower one lands.
    await screen.findByRole("heading", { level: 2, name: "Background gradient" });
    await screen.findByRole("heading", { level: 2, name: "Background image" });
    const headings = screen
      .getAllByRole("heading", { level: 2 })
      .map((h) => h.textContent)
      .filter((h) => h !== "Theme");
    expect(headings).toEqual([
      "Presets",
      "Accent",
      "Background gradient",
      "Background image",
      "Animations and effects",
      "Accounts",
      "Buttons",
      "Forms",
      "Text Boxes",
      "Labels",
      "Fonts",
      "Preview",
    ]);
  });

  it("puts the documented controls in each category", () => {
    renderPage();
    const colors = (name: string) =>
      within(section(name))
        .queryAllByRole("textbox")
        .map((el) => el.getAttribute("aria-label"));
    expect(colors("Accounts")).toEqual(["Background (hex)", "Foreground (hex)"]);
    expect(colors("Buttons")).toEqual([
      "Background (hex)",
      "Foreground (hex)",
      "Border (hex)",
      "Toggle On (hex)",
      "Toggle Off (hex)",
      "Toggle Knob (hex)",
    ]);
    expect(colors("Forms")).toEqual(["Background (hex)", "Foreground (hex)"]);
    expect(colors("Text Boxes")).toEqual(["Background (hex)", "Foreground (hex)", "Border (hex)"]);
    expect(colors("Labels")).toEqual(["Background (hex)", "Foreground (hex)"]);
    expect(within(section("Accounts")).getByRole("button", { name: "Light Avatars" })).toBeInTheDocument();
    expect(within(section("Accounts")).getByRole("button", { name: "Show Headers" })).toBeInTheDocument();
    expect(within(section("Forms")).getByRole("button", { name: "Dark title bar" })).toBeInTheDocument();
    expect(within(section("Labels")).getByRole("button", { name: "Transparent BG" })).toBeInTheDocument();
    expect(within(section("Buttons")).getByText("Button Style")).toBeInTheDocument();
    expect(within(section("Accent")).getByRole("textbox", { name: "Custom color (hex)" })).toBeInTheDocument();
  });

  it("lists every built-in preset as a tile, then the custom ones", async () => {
    customPresets = [
      { id: "zeta-1", name: "Zeta", theme: { ...DEFAULT_THEME, accounts_background: "#010203" } },
      { id: "alpha-1", name: "Alpha", theme: { ...DEFAULT_THEME, accounts_background: "#040506" } },
    ];
    renderPage();
    const builtIn = within(screen.getByRole("group", { name: "Built-in" })).getAllByRole("button");
    expect(builtIn.map((b) => b.textContent)).toEqual(THEME_PRESETS.map((p) => p.label));
    const custom = within(await screen.findByRole("group", { name: "Custom" })).getAllByRole("button");
    // Sorted by name; the " (Custom)" suffix never shows on the tile.
    expect(custom.map((b) => b.textContent)).toEqual(["Alpha", "Zeta"]);
  });

  it("says when there is no custom preset", async () => {
    renderPage();
    expect(await screen.findByText("You have no presets of your own yet")).toBeInTheDocument();
  });

  it("lights the custom preset that is the saved theme", async () => {
    const mine = { ...DEFAULT_THEME, accounts_background: "#010203" };
    customPresets = [{ id: "mine-1", name: "Mine", theme: mine }];
    renderPage(mine);
    const tile = await within(await screen.findByRole("group", { name: "Custom" })).findByRole("button", { name: "Mine" });
    await waitFor(() => expect(tile).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByRole("button", { name: "MultiAlt (Default)" })).toHaveAttribute("aria-pressed", "false");
  });

  it("previews the app surfaces without taking focus", () => {
    renderPage();
    const preview = screen.getByRole("complementary", { name: "Preview" });
    const mock = preview.querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(mock).not.toBeNull();
    for (const text of ["MultiAlt", "Accounts", "Session", "Theme", "Default", "Builderman_01", "NightOwl", "Pixelmancer", "Place ID", "Join", "Online", "Choose Game"]) {
      expect(within(mock).getAllByText(text).length).toBeGreaterThan(0);
    }
    expect(preview.querySelectorAll("button, input, a, [tabindex]").length).toBe(0);
  });
});

describe("Theme page — editing", () => {
  it("applies every edit to the whole app at once", async () => {
    const { store } = renderPage();
    const field = within(section("Buttons")).getByRole("textbox", { name: "Border (hex)" });
    await userEvent.clear(field);
    await userEvent.type(field, "#123456");
    expect(lastPreview(store).buttons_border).toBe("#123456");

    await userEvent.click(within(section("Labels")).getByRole("button", { name: "Transparent BG" }));
    expect(lastPreview(store).label_transparent).toBe(!DEFAULT_THEME.label_transparent);
  });

  it("cycles the button style Flat → Popup → Standard → Flat", async () => {
    const { store } = renderPage();
    const buttons = section("Buttons");
    await userEvent.click(within(buttons).getByRole("button", { name: "Flat" }));
    expect(lastPreview(store).button_style).toBe("Popup");
    await userEvent.click(within(buttons).getByRole("button", { name: "Popup" }));
    expect(lastPreview(store).button_style).toBe("Standard");
    await userEvent.click(within(buttons).getByRole("button", { name: "Standard" }));
    expect(lastPreview(store).button_style).toBe("Flat");
  });

  it("offers Default, System and the Google presets for each font slot", async () => {
    const { store } = renderPage();
    const fonts = section("Fonts");
    const [sansSelect, monoSelect] = within(fonts)
      .getAllByRole("button")
      .filter((b) => b.hasAttribute("aria-expanded"));
    expect(sansSelect).toHaveTextContent("Default (Figtree)");
    expect(monoSelect).toHaveTextContent("Default (JetBrains Mono)");

    await userEvent.click(sansSelect);
    const options = within(fonts)
      .getAllByRole("button")
      .filter((b) => b.className.includes("ui-menu-item"))
      .map((b) => b.textContent);
    expect(options).toEqual(["Default (Figtree)", "System UI", ...SANS_GOOGLE_PRESETS.map((p) => p.label)]);
    await userEvent.click(within(fonts).getByRole("button", { name: "Inter" }));
    expect(lastPreview(store).font_sans).toEqual(googlePresetToSpec(SANS_GOOGLE_PRESETS.find((p) => p.family === "Inter")!));

    await userEvent.click(sansSelect);
    await userEvent.click(within(fonts).getByRole("button", { name: "System UI" }));
    expect(lastPreview(store).font_sans).toEqual(SYSTEM_FONT_SANS);

    await userEvent.click(monoSelect);
    await userEvent.click(within(fonts).getByRole("button", { name: MONO_GOOGLE_PRESETS[1].label }));
    expect(lastPreview(store).font_mono).toEqual(googlePresetToSpec(MONO_GOOGLE_PRESETS[1]));

    await userEvent.click(monoSelect);
    await userEvent.click(within(fonts).getByRole("button", { name: "Default (JetBrains Mono)" }));
    expect(lastPreview(store).font_mono).toEqual(DEFAULT_FONT_MONO);
    expect(within(fonts).getAllByRole("button", { name: "Import Local" })).toHaveLength(2);
    expect(
      within(fonts).getByText(
        "Tip: exporting uses .ram-theme.json unless you use local font files; local fonts export as a .ram-theme.zip bundle."
      )
    ).toBeInTheDocument();
  });

  it("shows a saved local font as its own option", () => {
    const local = {
      ...DEFAULT_THEME,
      font_sans: { source: "local" as const, family: "Mine", fallbacks: DEFAULT_FONT_SANS.fallbacks, local: { file: "aa.woff2", weight: 400, style: "normal" as const } },
    };
    renderPage(local);
    const [sansSelect] = within(section("Fonts"))
      .getAllByRole("button")
      .filter((b) => b.hasAttribute("aria-expanded"));
    expect(sansSelect).toHaveTextContent("Local: Mine");
  });

  it("Reset to Defaults puts the default theme on screen without saving", async () => {
    const { store } = renderPage(normalizeTheme(THEME_PRESETS.find((p) => p.id === "ocean")!.theme));
    await userEvent.click(screen.getByRole("button", { name: "Back to defaults" }));
    expect(lastPreview(store)).toEqual(normalizeTheme(DEFAULT_THEME));
    expect(store.saveTheme).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Discard changes" })).toBeEnabled();
  });

  it("saves the normalized theme", async () => {
    const { store } = renderPage();
    const field = within(section("Accounts")).getByRole("textbox", { name: "Background (hex)" });
    await userEvent.clear(field);
    await userEvent.type(field, "not a color");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(store.saveTheme).toHaveBeenCalledTimes(1));
    expect(vi.mocked(store.saveTheme).mock.calls[0][0].accounts_background).toBe(DEFAULT_THEME.accounts_background);
    expect(store.addToast).toHaveBeenCalledWith("Theme saved");
  });
});

describe("Theme page — presets", () => {
  it("saves the current theme as a named preset", async () => {
    promptAnswers.prompt = "  Night  ";
    const { store } = renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Save Preset" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("save_theme_preset", expect.anything()));
    expect(promptMock).toHaveBeenCalledWith("Preset name:", "MultiAlt (Default)");
    const args = invokeMock.mock.calls.find(([c]) => c === "save_theme_preset")![1] as { name: string; theme: ThemeData };
    expect(args.name).toBe("Night");
    expect(args.theme).toEqual(normalizeTheme(DEFAULT_THEME));
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Saved the Night preset"));
    const tile = within(screen.getByRole("group", { name: "Custom" })).getByRole("button", { name: "Night" });
    expect(tile).toHaveAttribute("aria-pressed", "true");
  });

  it("does nothing when the preset name prompt is cancelled or blank", async () => {
    renderPage();
    promptAnswers.prompt = "   ";
    await userEvent.click(screen.getByRole("button", { name: "Save Preset" }));
    promptAnswers.prompt = null;
    await userEvent.click(screen.getByRole("button", { name: "Save Preset" }));
    expect(invokeMock.mock.calls.some(([c]) => c === "save_theme_preset")).toBe(false);
  });

  it("deletes only a custom preset, after confirming", async () => {
    customPresets = [{ id: "mine-1", name: "Mine", theme: { ...DEFAULT_THEME, accounts_background: "#010203" } }];
    const { store } = renderPage();
    const del = screen.getByRole("button", { name: "Delete Preset" });
    expect(del).toBeDisabled();
    await userEvent.click(await screen.findByRole("button", { name: "Mine" }));
    expect(del).toBeEnabled();

    promptAnswers.confirm = false;
    await userEvent.click(del);
    expect(confirmMock).toHaveBeenCalledWith('Delete the "Mine" preset?', true);
    expect(invokeMock.mock.calls.some(([c]) => c === "delete_theme_preset")).toBe(false);

    promptAnswers.confirm = true;
    await userEvent.click(del);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_theme_preset", { presetId: "mine-1" }));
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Preset Mine deleted"));
    expect(screen.getByText("You have no presets of your own yet")).toBeInTheDocument();
  });

  it("exports the theme on screen under the chosen name", async () => {
    const { store } = renderPage();
    promptAnswers.prompt = "";
    await userEvent.click(screen.getByRole("button", { name: "Export File" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("export_theme_preset_file", {
        name: "MultiAlt (Default)",
        theme: normalizeTheme(DEFAULT_THEME),
      })
    );
    expect(promptMock).toHaveBeenCalledWith("Name for the exported file (no extension):", "MultiAlt (Default)");
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Preset written to C:/data/Exported.ram-theme.json"));

    invokeMock.mockClear();
    promptAnswers.prompt = null;
    await userEvent.click(screen.getByRole("button", { name: "Export File" }));
    expect(invokeMock.mock.calls.some(([c]) => c === "export_theme_preset_file")).toBe(false);
  });

  it("reports a backend error as a toast", async () => {
    setInvokeHandler((cmd) => {
      if (cmd === "get_theme_presets") return [];
      if (cmd === "save_theme_preset") throw "Preset file could not be read";
      return undefined;
    });
    promptAnswers.prompt = "X";
    const { store } = renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Save Preset" }));
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Error: Preset file could not be read"));
  });

  it("offers the ten accent swatches, MultiAlt's first", () => {
    renderPage();
    const swatches = within(section("Accent"))
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"));
    expect(swatches).toEqual(
      ["#8F95FF", "#5865F2", "#A78BFA", "#38BDF8", "#2DD4BF", "#4ADE80", "#FBBF24", "#FB923C", "#F472B6", "#F87171"].map(
        (c) => `Accent ${c}`
      )
    );
    expect(screen.getByRole("button", { name: "Accent #8F95FF" })).toHaveAttribute("aria-pressed", "true");
  });
});
