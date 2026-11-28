// Tema do app: `ThemeData` (o JSON do IPC, dos presets e dos arquivos
// exportados) e o RAMTheme.ini (`ThemeStore`). O degradê PRO mora no mesmo
// arquivo, fora do `ThemeData`. Spec B13, §5.

const THEME_SECTION: &str = CURRENT_SECTION_NAME;
const THEME_UNREADABLE: &str =
    "Theme file could not be read; refusing to overwrite it. Fix or restore the theme file and restart.";
const GRADIENT_MAX_BYTES: usize = 4096;

/// As 15 cores, na ordem dos campos do `ThemeData` e das chaves do INI.
const COLOR_KEYS: [&str; 15] = [
    "AccountsBG", "AccountsFG", "ButtonsBG", "ButtonsFG", "ButtonsBC", "ToggleOnBG", "ToggleOffBG", "ToggleKnobBG",
    "FormsBG", "FormsFG", "TextBoxesBG", "TextBoxesFG", "TextBoxesBC", "LabelsBC", "LabelsFC",
];

/// O visual atual (o "mundo" do redesign): pretos frios e destaque blurple.
const CURRENT_LOOK: [&str; 15] = [
    "#16171B", "#F2F3F5", "#25262C", "#E6E8EC", "#2E3036", "#5865F2", "#3A3C44", "#FFFFFF",
    "#111214", "#F2F3F5", "#0E0F11", "#E6E8EC", "#2A2C32", "#111214", "#9BA0AB",
];

/// A paleta de antes do redesign. É a do preset "Legacy v4" do front; serve
/// para reconhecer quem nunca mexeu no tema.
const LEGACY_LOOK: [&str; 15] = [
    "#09090B", "#E4E4E7", "#27272A", "#A1A1AA", "#3F3F46", "#0EA5E9", "#3F3F46", "#FFFFFF",
    "#09090B", "#E4E4E7", "#18181B", "#D4D4D8", "#27272A", "#09090B", "#71717A",
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ThemeFontGoogleSpec {
    pub weights: Vec<i32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ThemeFontLocalSpec {
    pub file: String,
    pub weight: i32,
    pub style: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ThemeFontSpec {
    pub source: String,
    pub family: String,
    #[serde(default)]
    pub fallbacks: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub google: Option<ThemeFontGoogleSpec>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub local: Option<ThemeFontLocalSpec>,
}

fn words(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

impl ThemeFontSpec {
    fn system(family: &str, fallbacks: &[&str]) -> Self {
        ThemeFontSpec { source: "system".into(), family: family.into(), fallbacks: words(fallbacks), google: None, local: None }
    }

    fn google(family: &str, fallbacks: &[&str], weights: &[i32]) -> Self {
        ThemeFontSpec {
            source: "google".into(),
            family: family.into(),
            fallbacks: words(fallbacks),
            google: Some(ThemeFontGoogleSpec { weights: weights.to_vec() }),
            local: None,
        }
    }

    /// Figtree, que vai embutida no app.
    fn default_sans() -> Self {
        Self::system("Figtree Variable", &["Figtree", "system-ui", "-apple-system", "Segoe UI", "sans-serif"])
    }

    fn default_mono() -> Self {
        Self::google("JetBrains Mono", &["Cascadia Code", "Consolas", "monospace"], &[400, 500])
    }

    /// A fonte do visual antigo (Outfit do Google).
    fn legacy_sans() -> Self {
        Self::google("Outfit", &["system-ui", "-apple-system", "Segoe UI", "sans-serif"], &[300, 400, 500, 600, 700])
    }

    /// O arquivo local que esta fonte usa, se usa um.
    fn local_file(&self) -> Option<&str> {
        let file = self.local.as_ref()?.file.as_str();
        (self.source == "local" && !file.is_empty()).then_some(file)
    }
}

fn default_toggle_on() -> String {
    "#5865F2".into()
}
fn default_toggle_off() -> String {
    "#3A3C44".into()
}
fn default_toggle_knob() -> String {
    "#FFFFFF".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemeData {
    pub accounts_background: String,
    pub accounts_foreground: String,
    pub buttons_background: String,
    pub buttons_foreground: String,
    pub buttons_border: String,
    #[serde(default = "default_toggle_on")]
    pub toggle_on_background: String,
    #[serde(default = "default_toggle_off")]
    pub toggle_off_background: String,
    #[serde(default = "default_toggle_knob")]
    pub toggle_knob_background: String,
    pub forms_background: String,
    pub forms_foreground: String,
    pub textboxes_background: String,
    pub textboxes_foreground: String,
    pub textboxes_border: String,
    pub label_background: String,
    pub label_foreground: String,
    pub label_transparent: bool,
    pub dark_top_bar: bool,
    pub show_headers: bool,
    pub light_images: bool,
    pub button_style: String,
    #[serde(default)]
    pub accent_color: String,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub font_sans: Option<ThemeFontSpec>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub font_mono: Option<ThemeFontSpec>,
}

impl ThemeData {
    fn colors(&self) -> [&String; 15] {
        [
            &self.accounts_background, &self.accounts_foreground, &self.buttons_background, &self.buttons_foreground,
            &self.buttons_border, &self.toggle_on_background, &self.toggle_off_background, &self.toggle_knob_background,
            &self.forms_background, &self.forms_foreground, &self.textboxes_background, &self.textboxes_foreground,
            &self.textboxes_border, &self.label_background, &self.label_foreground,
        ]
    }

    fn colors_mut(&mut self) -> [&mut String; 15] {
        [
            &mut self.accounts_background, &mut self.accounts_foreground, &mut self.buttons_background,
            &mut self.buttons_foreground, &mut self.buttons_border, &mut self.toggle_on_background,
            &mut self.toggle_off_background, &mut self.toggle_knob_background, &mut self.forms_background,
            &mut self.forms_foreground, &mut self.textboxes_background, &mut self.textboxes_foreground,
            &mut self.textboxes_border, &mut self.label_background, &mut self.label_foreground,
        ]
    }

    fn switches(&self) -> [bool; 4] {
        [self.label_transparent, self.dark_top_bar, self.show_headers, self.light_images]
    }

    fn set_switches(&mut self, [a, b, c, d]: [bool; 4]) {
        self.label_transparent = a;
        self.dark_top_bar = b;
        self.show_headers = c;
        self.light_images = d;
    }
}

impl Default for ThemeData {
    fn default() -> Self {
        let mut theme = ThemeData {
            accounts_background: String::new(),
            accounts_foreground: String::new(),
            buttons_background: String::new(),
            buttons_foreground: String::new(),
            buttons_border: String::new(),
            toggle_on_background: String::new(),
            toggle_off_background: String::new(),
            toggle_knob_background: String::new(),
            forms_background: String::new(),
            forms_foreground: String::new(),
            textboxes_background: String::new(),
            textboxes_foreground: String::new(),
            textboxes_border: String::new(),
            label_background: String::new(),
            label_foreground: String::new(),
            label_transparent: true,
            dark_top_bar: true,
            show_headers: true,
            light_images: false,
            button_style: "Flat".into(),
            accent_color: "#8F95FF".into(),
            font_sans: Some(ThemeFontSpec::default_sans()),
            font_mono: Some(ThemeFontSpec::default_mono()),
        };
        for (slot, color) in theme.colors_mut().into_iter().zip(CURRENT_LOOK) {
            *slot = color.to_string();
        }
        theme
    }
}

/// O degradê só é guardado se for um objeto JSON de uma linha e até 4096 bytes.
pub fn custom_gradient_is_storable(raw: &str) -> bool {
    let text = raw.trim();
    !text.is_empty()
        && text.len() <= GRADIENT_MAX_BYTES
        && !text.contains(['\n', '\r'])
        && serde_json::from_str::<serde_json::Value>(text).is_ok_and(|v| v.is_object())
}

/// O que o RAMTheme.ini guarda: o tema e, à parte, o degradê PRO.
struct StoredTheme {
    theme: ThemeData,
    gradient: Option<String>,
}

pub struct ThemeStore {
    file_path: PathBuf,
    state: Mutex<StoredTheme>,
    load_failed: AtomicBool,
}

impl ThemeStore {
    pub fn new(file_path: PathBuf) -> Self {
        let (stored, unreadable) = if !file_path.exists() {
            (StoredTheme { theme: ThemeData::default(), gradient: None }, false)
        } else {
            match fs::read_to_string(&file_path) {
                Ok(text) => (theme_from_ini_text(&text), false),
                Err(_) => (StoredTheme { theme: ThemeData::default(), gradient: None }, true),
            }
        };
        ThemeStore { file_path, state: Mutex::new(stored), load_failed: AtomicBool::new(unreadable) }
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, StoredTheme>, String> {
        self.state.lock().map_err(|e| e.to_string())
    }

    fn write(&self, stored: &StoredTheme) -> Result<(), String> {
        if self.load_failed.load(Ordering::SeqCst) {
            return Err(THEME_UNREADABLE.to_string());
        }
        theme_to_ini(stored).save(&self.file_path)
    }

    pub fn get(&self) -> Result<ThemeData, String> {
        Ok(self.lock()?.theme.clone())
    }

    pub fn save(&self) -> Result<(), String> {
        let stored = self.lock()?;
        self.write(&stored)
    }

    pub fn update(&self, theme: ThemeData) -> Result<(), String> {
        let mut stored = self.lock()?;
        if self.load_failed.load(Ordering::SeqCst) {
            return Err(THEME_UNREADABLE.to_string());
        }
        stored.theme = theme;
        self.write(&stored)
    }

    pub fn custom_gradient(&self) -> Option<String> {
        self.lock().ok()?.gradient.clone()
    }

    pub fn set_custom_gradient(&self, raw: &str) -> Result<(), String> {
        crate::license::require_pro(crate::license::ProFeature::CustomGradient)?;
        if !custom_gradient_is_storable(raw) {
            return Err("invalid_gradient".to_string());
        }
        let mut stored = self.lock()?;
        let previous = stored.gradient.replace(raw.trim().to_string());
        let written = self.write(&stored);
        if written.is_err() {
            stored.gradient = previous;
        }
        written
    }
}

fn ini_true(value: &str) -> bool {
    value.eq_ignore_ascii_case("true")
}

fn same_color(a: &str, b: &str) -> bool {
    a.trim().eq_ignore_ascii_case(b.trim())
}

/// Lê o tema da seção do RAMTheme.ini; ver §5.3 para a migração do padrão antigo.
fn theme_from_ini_text(text: &str) -> StoredTheme {
    let mut ini = IniFile::new();
    ini.parse(text);
    let Some(section) = ini.get_section(THEME_SECTION) else {
        return StoredTheme { theme: ThemeData::default(), gradient: None };
    };
    let read = |key: &str| section.get(key);

    let mut theme = ThemeData { accent_color: String::new(), ..ThemeData::default() };
    for (slot, key) in theme.colors_mut().into_iter().zip(COLOR_KEYS) {
        if let Some(v) = read(key) {
            *slot = v.to_string();
        }
    }
    let mut switches = theme.switches();
    for (slot, key) in switches.iter_mut().zip(["LabelsTransparent", "DarkTopBar", "ShowHeaders", "LightImages"]) {
        if let Some(v) = read(key) {
            *slot = ini_true(v);
        }
    }
    theme.set_switches(switches);
    if let Some(style) = read("ButtonStyle") {
        theme.button_style = style.to_string();
    }
    if let Some(accent) = read("AccentColor") {
        theme.accent_color = if accent.eq_ignore_ascii_case("auto") { String::new() } else { accent.to_string() };
    }
    let font = |key: &str| read(key).and_then(|v| serde_json::from_str::<ThemeFontSpec>(v).ok());
    let (sans, mono) = (font("FontSans"), font("FontMono"));
    if sans.is_some() {
        theme.font_sans = sans.clone();
    }
    if mono.is_some() {
        theme.font_mono = mono.clone();
    }

    let untouched_legacy = read("AccentColor").is_none()
        && COLOR_KEYS
            .iter()
            .zip(LEGACY_LOOK)
            .all(|(key, old)| read(key).is_none_or(|v| same_color(v, old)))
        && read("ButtonStyle").is_none_or(|s| s.eq_ignore_ascii_case("Flat"))
        && sans.is_none_or(|f| f == ThemeFontSpec::legacy_sans())
        && mono.is_none_or(|f| f == ThemeFontSpec::default_mono());
    if untouched_legacy {
        let kept = theme.switches();
        theme = ThemeData::default();
        theme.set_switches(kept);
    }

    StoredTheme { theme, gradient: read("CustomGradient").map(str::to_string) }
}

fn theme_to_ini(stored: &StoredTheme) -> IniFile {
    let theme = &stored.theme;
    let mut ini = IniFile::new();
    let section = ini.section(THEME_SECTION);
    for (key, value) in COLOR_KEYS.iter().zip(theme.colors()) {
        section.set(key, value, None);
    }
    for (key, on) in ["LabelsTransparent", "DarkTopBar", "ShowHeaders", "LightImages"].iter().zip(theme.switches()) {
        section.set(key, if on { "true" } else { "false" }, None);
    }
    section.set("ButtonStyle", &theme.button_style, None);
    let accent = if theme.accent_color.trim().is_empty() { "auto" } else { theme.accent_color.as_str() };
    section.set("AccentColor", accent, None);
    for (key, font) in [("FontSans", &theme.font_sans), ("FontMono", &theme.font_mono)] {
        if let Some(json) = font.as_ref().and_then(|f| serde_json::to_string(f).ok()) {
            section.set(key, &json, None);
        }
    }
    if let Some(gradient) = &stored.gradient {
        section.set("CustomGradient", gradient, None);
    }
    ini
}

#[cfg(test)]
mod theme_store_tests {
    use super::*;

    #[test]
    fn the_legacy_palette_is_recognised_whatever_the_case_and_spacing() {
        let text = "[Roblox Account Manager]\nAccountsBG= #09090b \nButtonStyle=flat\n";
        let stored = theme_from_ini_text(text);
        assert_eq!(stored.theme.accounts_background, "#16171B");
        assert_eq!(stored.theme.accent_color, "#8F95FF");
    }

    #[test]
    fn one_changed_color_keeps_the_old_palette_with_a_derived_accent() {
        let stored = theme_from_ini_text("[Roblox Account Manager]\nAccountsBG=#000001\n");
        assert_eq!(stored.theme.accounts_background, "#000001");
        assert_eq!(stored.theme.forms_background, "#111214", "absent colors start from the new default");
        assert_eq!(stored.theme.accent_color, "");
    }

    #[test]
    fn an_empty_accent_is_written_as_auto_and_reads_back_empty() {
        let theme = ThemeData { accent_color: String::new(), ..ThemeData::default() };
        let mut out = String::new();
        theme_to_ini(&StoredTheme { theme, gradient: None }).get_section(THEME_SECTION).unwrap().render_into(&mut out);
        assert!(out.contains("\nAccentColor=auto\n"));
        assert_eq!(theme_from_ini_text(&out).theme.accent_color, "");
    }

    #[test]
    fn a_file_without_any_section_is_the_default() {
        let stored = theme_from_ini_text("; nothing here\n");
        assert_eq!(stored.theme.button_style, "Flat");
        assert_eq!(stored.theme.font_mono, Some(ThemeFontSpec::default_mono()));
        assert!(stored.gradient.is_none());
    }
}
