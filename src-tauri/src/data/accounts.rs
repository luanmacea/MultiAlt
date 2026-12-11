// Contas: o modelo (`Account`), o cofre `AccountData.json` (`AccountStore`),
// o "lembrar de mim", a importação de senhas por CSV e os comandos Tauri.
// Os submódulos entram por `include!` (não são módulos): compartilham estes
// `use` e os nomes privados uns dos outros.

use crate::data::crypto;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

include!("accounts/model.rs");
include!("accounts/store.rs");
include!("accounts/save_safety.rs");
include!("accounts/remember.rs");
include!("accounts/password_import.rs");
include!("accounts/rescue.rs");
include!("accounts/start_over.rs");
include!("accounts/commands.rs");
include!("accounts/group_defaults.rs");

// Contrato do lote B01 (docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md).
#[cfg(test)]
#[path = "accounts/__contract__/b01_account_model_contract_tests.rs"]
mod b01_account_model_contract_tests;
#[cfg(test)]
#[path = "accounts/__contract__/b01_account_store_contract_tests.rs"]
mod b01_account_store_contract_tests;
#[cfg(test)]
#[path = "accounts/__contract__/b01_account_commands_contract_tests.rs"]
mod b01_account_commands_contract_tests;
