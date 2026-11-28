// Em release o executável é de janela: nenhum console aparece junto do app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// Tudo mora na biblioteca (`lib.rs`); aqui só se dá a partida.
fn main() {
    roblox_account_manager_lib::run()
}
