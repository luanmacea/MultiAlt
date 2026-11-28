// Código específico de cada sistema. O resto do backend chama `platform::windows`
// ou `platform::macos`; nada aqui é compartilhado entre os dois.

#[cfg(windows)]
pub mod windows;

// Under `cargo test` the macOS backend also compiles on the other OSes, so the
// B05 contract tests run on any machine.
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports))]
pub mod macos;
