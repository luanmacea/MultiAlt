// Configurações do app em disco: RAMSettings.ini, RAMTheme.ini, os presets de
// tema e a pasta de dados. Um módulo só (`data::settings`): as partes abaixo são
// `include!`-adas, então enxergam os itens privados umas das outras e o resto do
// crate importa tudo daqui.
//
//   paths.rs    pasta de dados, nomes dos arquivos e a migração da pasta do exe
//   ini.rs      leitor/gravador de INI (formato dos arquivos que os usuários já têm)
//   store.rs    `SettingsStore` + padrões (default_keys.json) e migrações únicas
//   reset.rs    "Reset to default" da página Settings (reset_keys.json)
//   theme.rs    `ThemeData`, `ThemeStore` (RAMTheme.ini) e o degradê PRO
//   presets.rs  RAMThemePresets.json, exportar/importar `.ram-theme.*`
//   commands.rs comandos Tauri e os arquivos de fonte (RAMThemeFonts)
//   share_code.rs código de configurações (Settings › Home, share_keys.json)
//
// Comportamento: docs/gpl-rewrite/specs/B13-settings-theme.md.

use serde::{Serialize, Deserialize};
use std::collections::hash_map::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use zip::write::FileOptions;
use zip::{ZipArchive, ZipWriter};

include!("settings/paths.rs");
include!("settings/ini.rs");
include!("settings/store.rs");
include!("settings/reset.rs");
include!("settings/theme.rs");
include!("settings/presets.rs");
include!("settings/commands.rs");
include!("settings/share_code.rs");

#[cfg(test)]
#[path = "settings/__contract__/settings_contract_tests.rs"]
mod settings_contract_tests;
