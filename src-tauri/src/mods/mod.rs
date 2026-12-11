//! Mods de aparência (docs/features/mods.md): pacotes de conteúdo (texturas,
//! sons, fontes, cursores, malhas) no formato que a comunidade já usa, aplicados
//! na pasta de versão do Roblox e desfeitos com "Remove mods", que devolve os
//! arquivos originais.
//!
//! - `pack`: o que um pacote pode ter; lê o zip (ou a pasta) inteiro ou recusa
//!   inteiro. Pacote é entrada não confiável.
//! - `library`: os pacotes importados, na pasta de dados (`Mods/`).
//! - `target`: as pastas onde mods podem ir (só a oficial do Roblox e as do
//!   catálogo do app) e "em uso" (cliente aberto daquela pasta).
//! - `apply`: troca no lugar com cópia dos originais e diário; remover devolve
//!   os originais conferindo hash.
//!
//! Nada aqui fica no caminho do launch, fecha cliente, mexe no canal do Roblox
//! ou roda o instalador (regra nº 1 e regras do canal no CLAUDE.md).

pub mod apply;
pub mod library;
pub mod pack;
pub mod target;
