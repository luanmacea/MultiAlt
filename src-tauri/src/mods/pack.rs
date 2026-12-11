//! O que um pacote de mods pode ter (docs/features/mods.md).
//!
//! Formato da comunidade (o mesmo da referência e das "Modifications" do Bloxstrap):
//! um `.zip` cujas pastas de topo são `content/`, `PlatformContent/` ou
//! `ExtraContent/`, com no máximo uma pasta embrulhando tudo e um `mod.json`
//! opcional. Só arquivos de conteúdo, conferidos pelo nome **e** pelos
//! primeiros bytes. Diferente da referência, um arquivo fora da lista recusa o
//! pacote **inteiro** (a referência pulava o arquivo); só o lixo inerte da lista
//! fechada (`is_inert_junk`) é ignorado, e nunca é escrito.

use std::collections::HashSet;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// As pastas que um pacote pode mudar, na grafia do Roblox.
pub const TOPS: [&str; 3] = ["content", "PlatformContent", "ExtraContent"];
/// Zip no disco e soma descomprimida (valores da referência, `pack.rs:18-22`).
pub const MAX_PACK_BYTES: u64 = 1 << 30;
pub const MAX_FILES: usize = 20_000;
pub const MAX_FILE_BYTES: u64 = 256 << 20;
pub const MAX_META_BYTES: u64 = 16 << 10;
pub const MAX_FAMILY_BYTES: u64 = 64 << 10;
/// Teto do diretório central (20 000 entradas com nome e extras folgados):
/// conferido no registro final, antes de o crate `zip` alocar o diretório.
pub const MAX_CENTRAL_DIR_BYTES: u64 = 16 << 20;
/// O `mod.json` opcional na raiz do pacote.
pub const META_FILE: &str = "mod.json";

/// Os limites de uma leitura (os testes usam menores para não gerar 256 MB).
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub pack_bytes: u64,
    pub files: usize,
    pub file_bytes: u64,
}

impl Limits {
    pub const DEFAULT: Limits = Limits { pack_bytes: MAX_PACK_BYTES, files: MAX_FILES, file_bytes: MAX_FILE_BYTES };
}

/// O que o `mod.json` diz do pacote (cortado, sem caracteres de controle).
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(default)]
pub struct Meta {
    pub name: String,
    pub author: String,
    pub version: String,
    pub description: String,
}

impl Meta {
    pub fn clean(self) -> Self {
        Meta {
            name: clip(&self.name, 60),
            author: clip(&self.author, 40),
            version: clip(&self.version, 20),
            description: clip(&self.description, 300),
        }
    }
}

fn clip(s: &str, max: usize) -> String {
    s.chars().filter(|c| !c.is_control()).take(max).collect::<String>().trim().to_owned()
}

/// O que um pacote tem: os arquivos (caminho conferido, bytes), a soma e
/// quantos itens de lixo inerte foram ignorados.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PackListing {
    pub meta: Meta,
    pub files: Vec<(String, u64)>,
    pub total_bytes: u64,
    pub ignored: u32,
}

/// Por que o pacote inteiro não entra.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PackError {
    Refused { file: String, why: Refused },
    NotZip,
    Damaged,
    Encrypted,
    TooBig,
    Empty,
    /// Falha de disco ao gravar a cópia (não é culpa do pacote).
    Io(String),
}

impl PackError {
    /// Código para a tela (`modsView.ts` monta a frase).
    pub fn code(&self) -> String {
        match self {
            PackError::Refused { file, why } => format!("refused:{}:{}", shown_name(file), why.code()),
            PackError::NotZip => "not_zip".into(),
            PackError::Damaged => "damaged".into(),
            PackError::Encrypted => "encrypted".into(),
            PackError::TooBig => "too_big".into(),
            PackError::Empty => "empty".into(),
            PackError::Io(e) => e.clone(),
        }
    }
}

/// O nome cru de um arquivo recusado, seguro para mostrar: sem controle, curto.
fn shown_name(raw: &str) -> String {
    raw.chars().filter(|c| !c.is_control()).take(MAX_PATH_CHARS).collect()
}
/// O mais longo do próprio Roblox tem 121; pasta de dados funda + o caminho da
/// cópia precisam ficar abaixo de 260.
pub const MAX_PATH_CHARS: usize = 140;

/// Por que um arquivo não entra (e, com ele, o pacote inteiro).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    /// Fora de content/PlatformContent/ExtraContent (ou caminho absoluto).
    Outside,
    /// Nome que o Windows leria como outro arquivo, ou longo demais.
    Name,
    /// Tipo de arquivo que mods não mudam.
    Type,
    /// Os primeiros bytes não são do tipo que a extensão diz.
    Bytes,
    /// Passou de um limite de tamanho.
    TooBig,
    /// Dois arquivos com o mesmo caminho (sem diferenciar maiúscula).
    Duplicate,
    /// Atalho, link simbólico ou junção.
    Link,
}

impl Refused {
    /// Código curto que a tela transforma em frase (`modsView.ts`).
    pub fn code(&self) -> &'static str {
        match self {
            Refused::Outside => "outside",
            Refused::Name => "name",
            Refused::Type => "type",
            Refused::Bytes => "bytes",
            Refused::TooBig => "too_big",
            Refused::Duplicate => "duplicate",
            Refused::Link => "link",
        }
    }
}

/// O tipo de um arquivo de conteúdo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Image,
    Mesh,
    Sound,
    Font,
    /// `.json` de família de fontes (só em `content/fonts/families/`).
    FontFamily,
}

/// `raw` (qualquer barra) como o caminho que o arquivo tem na pasta de versão,
/// com o topo na grafia do Roblox; senão, por que não (puro).
pub fn checked_path(raw: &str) -> Result<String, Refused> {
    let parts: Vec<&str> = raw.split(['/', '\\']).collect();
    if parts.len() < 2 {
        return Err(Refused::Outside);
    }
    // Absoluto, UNC, `\?\`, letra de unidade: o primeiro pedaço não é um topo.
    let top = TOPS.iter().find(|t| t.eq_ignore_ascii_case(parts[0])).ok_or(Refused::Outside)?;
    if !parts.iter().all(|p| good_part(p)) {
        return Err(Refused::Name);
    }
    let path = std::iter::once(*top).chain(parts[1..].iter().copied()).collect::<Vec<_>>().join("/");
    if path.len() > MAX_PATH_CHARS {
        return Err(Refused::Name);
    }
    let file = parts[parts.len() - 1];
    let ext = file.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).ok_or(Refused::Type)?;
    let kind = kind_of(&ext).ok_or(Refused::Type)?;
    if kind == Kind::FontFamily && !path.to_ascii_lowercase().starts_with("content/fonts/families/") {
        return Err(Refused::Type);
    }
    Ok(path)
}

/// Um pedaço de caminho que o Windows lê de um jeito só: ASCII simples (com o
/// `@` das texturas `@2x`/`@3x` do Roblox; sem `:`,
/// então sem stream NTFS nem letra de unidade), sem nome curto 8.3
/// (`UNIVER~1`), sem nome de dispositivo (`nul.png`, `NUL .png`), sem ponto ou
/// espaço no fim, e nem `.` nem `..` (puro).
fn good_part(p: &str) -> bool {
    let plain = !p.is_empty() && p.bytes().all(|b| b.is_ascii_alphanumeric() || b" _.()-@".contains(&b));
    let short = p.as_bytes().windows(2).any(|w| w[0] == b'~' && w[1].is_ascii_digit());
    // O Windows ignora espaços antes do ponto: `nul .png` é o dispositivo NUL.
    let stem = p.split('.').next().unwrap_or("").trim_end_matches(' ').to_ascii_uppercase();
    let device = ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"].contains(&stem.as_str())
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit());
    plain && !short && !device && !p.ends_with(['.', ' ']) && p != "." && p != ".."
}

/// O tipo pela extensão (minúscula). `None` = mods não mudam esse tipo.
pub fn kind_of(ext: &str) -> Option<Kind> {
    Some(match ext {
        "png" | "jpg" | "jpeg" | "dds" | "ktx" | "tex" => Kind::Image,
        "mesh" => Kind::Mesh,
        "ogg" | "mp3" | "wav" => Kind::Sound,
        "ttf" | "otf" | "ttc" => Kind::Font,
        "json" => Kind::FontFamily,
        _ => return None,
    })
}

/// O tipo de um caminho já conferido.
pub fn kind_of_path(rel: &str) -> Option<Kind> {
    rel.rsplit_once('.').and_then(|(_, e)| kind_of(&e.to_ascii_lowercase()))
}

/// Os bytes com que um arquivo deste tipo começa (puro). `.tex` é DDS, como o
/// Roblox entrega; malha começa com `version ` (aprovado pelo dono em 06/12).
pub fn magic_ok(kind: Kind, head: &[u8]) -> bool {
    let starts = |m: &[u8]| head.starts_with(m);
    match kind {
        Kind::Image => {
            starts(b"\x89PNG\r\n\x1a\n") || starts(b"\xff\xd8\xff") || starts(b"DDS ") || starts(b"\xabKTX")
        }
        Kind::Mesh => starts(b"version "),
        Kind::Sound => {
            starts(b"OggS")
                || starts(b"ID3")
                || (head.len() > 1 && head[0] == 0xff && head[1] & 0xe0 == 0xe0)
                || (starts(b"RIFF") && head.get(8..12) == Some(b"WAVE"))
        }
        Kind::Font => starts(b"\0\x01\0\0") || starts(b"OTTO") || starts(b"ttcf") || starts(b"true"),
        Kind::FontFamily => starts(b"{") || starts(b"\xef\xbb\xbf{"),
    }
}

/// Uma família de fontes só nomeia fontes do Roblox: todo `assetId` é um
/// arquivo `rbxasset://fonts/`, sem `..` (puro).
pub fn family_ok(bytes: &[u8]) -> bool {
    fn ids_ok(v: &serde_json::Value) -> bool {
        match v {
            serde_json::Value::Object(o) => o.iter().all(|(k, v)| match (k.as_str(), v) {
                ("assetId", serde_json::Value::String(s)) => {
                    s.starts_with("rbxasset://fonts/") && !s.contains("..") && !s.contains('\\')
                }
                ("assetId", _) => false,
                _ => ids_ok(v),
            }),
            serde_json::Value::Array(a) => a.iter().all(ids_ok),
            _ => true,
        }
    }
    let text = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    serde_json::from_slice::<serde_json::Value>(text).is_ok_and(|v| ids_ok(&v))
}

/// Lixo inerte que zips de outros sistemas trazem (lista fechada aprovada pelo
/// dono em 06/12): tudo sob `__MACOSX/`, `Thumbs.db`, `desktop.ini`,
/// `.DS_Store` e textos `readme*`/`license*` (`.txt`, `.md` ou sem extensão).
/// É ignorado e **nunca** escrito; não conta no limite de arquivos (puro).
pub fn is_inert_junk(raw: &str) -> bool {
    let parts: Vec<&str> = raw.split(['/', '\\']).filter(|p| !p.is_empty()).collect();
    let Some(file) = parts.last() else { return false };
    if parts.iter().any(|p| p.eq_ignore_ascii_case("__MACOSX")) {
        return true;
    }
    let lower = file.to_ascii_lowercase();
    if ["thumbs.db", "desktop.ini", ".ds_store"].contains(&lower.as_str()) {
        return true;
    }
    let (stem, ext) = match lower.rsplit_once('.') {
        Some((s, e)) => (s, Some(e)),
        None => (lower.as_str(), None),
    };
    let texty = matches!(ext, None | Some("txt") | Some("md"));
    texty && (stem.starts_with("readme") || stem.starts_with("license") || stem.starts_with("licence"))
}

pub fn inspect_zip(path: &Path) -> Result<PackListing, PackError> {
    zip_with_limits(path, None, Limits::DEFAULT)
}

pub fn unpack_zip(path: &Path, dest_empty_dir: &Path) -> Result<PackListing, PackError> {
    unpack_zip_with(path, dest_empty_dir, Limits::DEFAULT)
}

pub fn inspect_folder(dir: &Path) -> Result<PackListing, PackError> {
    folder_with_limits(dir, None, Limits::DEFAULT)
}

pub fn unpack_folder(dir: &Path, dest_empty_dir: &Path) -> Result<PackListing, PackError> {
    unpack_folder_with(dir, dest_empty_dir, Limits::DEFAULT)
}

/// Primeiro uma passada que só lê e confere tudo; só então a que escreve, que
/// confere tudo de novo (o arquivo pode ter mudado entre as duas). Erro na
/// segunda passada apaga `dest` inteiro: nunca fica pacote pela metade.
pub(crate) fn unpack_zip_with(path: &Path, dest: &Path, limits: Limits) -> Result<PackListing, PackError> {
    zip_with_limits(path, None, limits)?;
    zip_with_limits(path, Some(dest), limits).inspect_err(|_| wipe(dest))
}

pub(crate) fn unpack_folder_with(dir: &Path, dest: &Path, limits: Limits) -> Result<PackListing, PackError> {
    folder_with_limits(dir, None, limits)?;
    folder_with_limits(dir, Some(dest), limits).inspect_err(|_| wipe(dest))
}

fn wipe(dest: &Path) {
    let _ = std::fs::remove_dir_all(dest);
}

/// Uma entrada do pacote, só pelo nome (antes de ler o conteúdo).
struct RawEntry {
    name: String,
    is_dir: bool,
    is_link: bool,
}

struct Planned {
    index: usize,
    rel: String,
    kind: Kind,
}

/// O que ler de cada entrada: o `mod.json` (se houver) e os arquivos.
struct Plan {
    meta_index: Option<usize>,
    files: Vec<Planned>,
    ignored: u32,
}

/// Decide pelo nome o que cada entrada é, ou recusa o pacote (puro).
fn plan_entries(entries: &[RawEntry], limits: Limits) -> Result<Plan, PackError> {
    let mut ignored = 0u32;
    let mut candidates: Vec<(usize, &RawEntry)> = Vec::new();
    for (i, e) in entries.iter().enumerate() {
        if e.is_dir {
            continue;
        }
        // O lixo sai **antes** de procurar a pasta que embrulha: zip do macOS
        // tem `__MACOSX/` ao lado dela.
        if is_inert_junk(&e.name) {
            ignored += 1;
            continue;
        }
        candidates.push((i, e));
    }
    let wrap = wrapper(candidates.iter().map(|(_, e)| e.name.as_str()));
    let mut plan = Plan { meta_index: None, files: Vec::new(), ignored };
    let mut seen = HashSet::new();
    for (index, e) in candidates {
        let name = strip(&e.name, wrap.as_deref());
        if name.eq_ignore_ascii_case(META_FILE) {
            if !e.is_link {
                plan.meta_index = Some(index);
            }
            continue;
        }
        if e.is_link {
            return Err(PackError::Refused { file: e.name.clone(), why: Refused::Link });
        }
        let rel = checked_path(name).map_err(|why| PackError::Refused { file: e.name.clone(), why })?;
        if !seen.insert(rel.to_ascii_lowercase()) {
            return Err(PackError::Refused { file: e.name.clone(), why: Refused::Duplicate });
        }
        let kind = kind_of_path(&rel).ok_or(PackError::Refused { file: e.name.clone(), why: Refused::Type })?;
        plan.files.push(Planned { index, rel, kind });
        if plan.files.len() > limits.files {
            return Err(PackError::TooBig);
        }
    }
    if plan.files.is_empty() {
        return Err(PackError::Empty);
    }
    Ok(plan)
}

/// A única pasta onde tudo está, quando há uma, não é um topo e é um nome
/// limpo (nada de `..` nem vazio) (puro).
fn wrapper<'a>(mut names: impl Iterator<Item = &'a str>) -> Option<String> {
    let first_name = names.next()?;
    let (first, _) = first_name.split_once(['/', '\\'])?;
    let all = names.all(|n| n.split_once(['/', '\\']).is_some_and(|(top, rest)| top == first && !rest.is_empty()));
    let ok = all
        && !first_name[first.len() + 1..].is_empty()
        && good_part(first)
        && !TOPS.iter().any(|t| t.eq_ignore_ascii_case(first));
    ok.then(|| first.to_owned())
}

fn strip<'a>(name: &'a str, wrap: Option<&str>) -> &'a str {
    match wrap {
        Some(w) => name.get(w.len() + 1..).unwrap_or(""),
        None => name,
    }
}

/// Falha ao ler um arquivo do pacote.
enum TakeError {
    Refused(Refused),
    /// Leitura do pacote quebrou (CRC errado, zip truncado).
    Read,
    /// Gravação da cópia falhou (disco).
    Write(io::Error),
}

/// Lê um arquivo do pacote, conferindo os primeiros bytes pelo tipo e contando
/// os bytes **reais** (o tamanho declarado no zip não vale nada). `cap` = o que
/// este arquivo ainda pode ter. Grava em `sink` (descarte na passada que só lê).
fn take_checked(src: &mut dyn Read, kind: Kind, cap: u64, sink: &mut dyn Write) -> Result<u64, TakeError> {
    let head_cap = if kind == Kind::FontFamily { MAX_FAMILY_BYTES + 1 } else { 16 };
    let mut head = Vec::with_capacity(16);
    src.take(head_cap).read_to_end(&mut head).map_err(|_| TakeError::Read)?;
    if kind == Kind::FontFamily {
        if head.len() as u64 > MAX_FAMILY_BYTES {
            return Err(TakeError::Refused(Refused::TooBig));
        }
        if !family_ok(&head) {
            return Err(TakeError::Refused(Refused::Bytes));
        }
    } else if !magic_ok(kind, &head) {
        return Err(TakeError::Refused(Refused::Bytes));
    }
    let mut total = head.len() as u64;
    if total > cap {
        return Err(TakeError::Refused(Refused::TooBig));
    }
    sink.write_all(&head).map_err(TakeError::Write)?;
    let mut buf = vec![0u8; 64 << 10];
    loop {
        let n = src.read(&mut buf).map_err(|_| TakeError::Read)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > cap {
            return Err(TakeError::Refused(Refused::TooBig));
        }
        sink.write_all(&buf[..n]).map_err(TakeError::Write)?;
    }
    sink.flush().map_err(TakeError::Write)?;
    Ok(total)
}

/// Lê um arquivo e soma no pacote; `dest` = gravar como arquivo **novo**
/// (`create_new`: nunca por cima de nada, nem de um hard link).
fn read_one(
    src: &mut dyn Read,
    planned: &Planned,
    file_label: &str,
    dest: Option<&Path>,
    limits: Limits,
    listing: &mut PackListing,
) -> Result<(), PackError> {
    let left = limits.pack_bytes.saturating_sub(listing.total_bytes);
    let cap = limits.file_bytes.min(left);
    let mut out: Box<dyn Write> = match dest {
        None => Box::new(io::sink()),
        Some(dir) => {
            let path = under(dir, &planned.rel);
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| PackError::Io(e.to_string()))?;
            }
            Box::new(File::create_new(&path).map_err(|e| PackError::Io(e.to_string()))?)
        }
    };
    let size = take_checked(src, planned.kind, cap, &mut out).map_err(|e| match e {
        TakeError::Refused(Refused::TooBig) => PackError::TooBig,
        TakeError::Refused(why) => PackError::Refused { file: file_label.to_owned(), why },
        TakeError::Read => PackError::Damaged,
        TakeError::Write(e) => PackError::Io(e.to_string()),
    })?;
    listing.total_bytes += size;
    listing.files.push((planned.rel.clone(), size));
    Ok(())
}

fn parse_meta(bytes: &[u8]) -> Meta {
    if bytes.len() as u64 > MAX_META_BYTES {
        return Meta::default();
    }
    let text = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    serde_json::from_slice::<Meta>(text).unwrap_or_default().clean()
}

fn le16(b: &[u8], at: usize) -> u64 {
    u16::from_le_bytes([b[at], b[at + 1]]) as u64
}
fn le32(b: &[u8], at: usize) -> u64 {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]]) as u64
}
fn le64(b: &[u8], at: usize) -> u64 {
    let mut a = [0u8; 8];
    a.copy_from_slice(&b[at..at + 8]);
    u64::from_le_bytes(a)
}

/// (entradas, bytes do diretório central), lidos do registro final do zip (e
/// do Zip64 quando o normal não basta), **antes** de o crate `zip` alocar o
/// diretório: um zip de milhões de entradas vazias não chega a ocupar memória.
fn central_directory_size(file: &mut File) -> Result<(u64, u64), PackError> {
    const EOCD: [u8; 4] = [0x50, 0x4b, 0x05, 0x06];
    let len = file.metadata().map_err(|_| PackError::NotZip)?.len();
    if len < 22 {
        return Err(PackError::NotZip);
    }
    let tail_len = len.min(22 + 0xFFFF);
    let mut tail = vec![0u8; tail_len as usize];
    file.seek(SeekFrom::Start(len - tail_len)).map_err(|_| PackError::NotZip)?;
    file.read_exact(&mut tail).map_err(|_| PackError::NotZip)?;
    let at = (0..=tail.len() - 22).rev().find(|&i| tail[i..i + 4] == EOCD).ok_or(PackError::NotZip)?;
    // O crate usa "arquivos neste disco" (posição 8); o total fica na 10.
    let (mut entries, mut cd_size) = (le16(&tail, at + 8).max(le16(&tail, at + 10)), le32(&tail, at + 12));
    let markers = entries == 0xFFFF || cd_size == 0xFFFF_FFFF || le32(&tail, at + 16) == 0xFFFF_FFFF;
    // O crate `zip` 0.6.6 segue o localizador Zip64 sempre que ele está 20
    // bytes antes do registro final, com ou sem marcadores, e reserva memória
    // pelo número do registro Zip64: conferir o mesmo número que ele vai usar.
    let locator = at.checked_sub(20).filter(|&loc| tail[loc..loc + 4] == [0x50, 0x4b, 0x06, 0x07]);
    if markers && locator.is_none() {
        return Err(PackError::Damaged);
    }
    if let Some(loc) = locator {
        let record_at = le64(&tail, loc + 8);
        let mut record = [0u8; 56];
        file.seek(SeekFrom::Start(record_at)).map_err(|_| PackError::Damaged)?;
        file.read_exact(&mut record).map_err(|_| PackError::Damaged)?;
        if record[..4] != [0x50, 0x4b, 0x06, 0x06] {
            return Err(PackError::Damaged);
        }
        entries = le64(&record, 24).max(le64(&record, 32));
        cd_size = le64(&record, 40);
    }
    file.seek(SeekFrom::Start(0)).map_err(|_| PackError::Damaged)?;
    Ok((entries, cd_size))
}

fn zip_error(e: zip::result::ZipError) -> PackError {
    match e {
        zip::result::ZipError::UnsupportedArchive(msg) if msg == zip::result::ZipError::PASSWORD_REQUIRED => {
            PackError::Encrypted
        }
        _ => PackError::Damaged,
    }
}

fn zip_with_limits(path: &Path, dest: Option<&Path>, limits: Limits) -> Result<PackListing, PackError> {
    let mut file = File::open(path).map_err(|e| PackError::Io(e.to_string()))?;
    let len = file.metadata().map_err(|e| PackError::Io(e.to_string()))?.len();
    if len > limits.pack_bytes {
        return Err(PackError::TooBig);
    }
    let (entries, cd_size) = central_directory_size(&mut file)?;
    if entries > limits.files as u64 || cd_size > MAX_CENTRAL_DIR_BYTES {
        return Err(PackError::TooBig);
    }
    let mut archive = zip::ZipArchive::new(file).map_err(|_| PackError::NotZip)?;
    let mut raw = Vec::with_capacity(archive.len());
    for i in 0..archive.len() {
        let e = archive.by_index_raw(i).map_err(zip_error)?;
        let is_link = e.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000);
        raw.push(RawEntry { name: e.name().to_owned(), is_dir: e.is_dir(), is_link });
    }
    let plan = plan_entries(&raw, limits)?;
    let mut listing = PackListing { ignored: plan.ignored, ..PackListing::default() };
    if let Some(i) = plan.meta_index {
        let entry = archive.by_index(i).map_err(zip_error)?;
        let mut text = Vec::new();
        entry.take(MAX_META_BYTES + 1).read_to_end(&mut text).map_err(|_| PackError::Damaged)?;
        listing.meta = parse_meta(&text);
    }
    for planned in &plan.files {
        let mut entry = archive.by_index(planned.index).map_err(zip_error)?;
        read_one(&mut entry, planned, &raw[planned.index].name, dest, limits, &mut listing)?;
    }
    Ok(listing)
}

/// Atalho, link simbólico ou junção (qualquer ponto de nova análise).
pub fn is_reparse(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_type().is_symlink() || meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

/// Os arquivos debaixo de `dir` (relativos, com `/`). Link ou junção em
/// qualquer lugar recusa: nada fora da pasta é lido.
pub(crate) fn walk_files(dir: &Path, max: usize) -> Result<Vec<String>, PackError> {
    fn walk(base: &Path, d: &Path, out: &mut Vec<String>, max: usize) -> Result<(), PackError> {
        for e in std::fs::read_dir(d).map_err(|e| PackError::Io(e.to_string()))? {
            let e = e.map_err(|e| PackError::Io(e.to_string()))?;
            let path = e.path();
            let meta = std::fs::symlink_metadata(&path).map_err(|e| PackError::Io(e.to_string()))?;
            let rel = path.strip_prefix(base).map_err(|e| PackError::Io(e.to_string()))?;
            let rel = rel.to_string_lossy().replace('\\', "/");
            if is_reparse(&meta) {
                return Err(PackError::Refused { file: rel, why: Refused::Link });
            }
            if meta.is_dir() {
                walk(base, &path, out, max)?;
            } else if meta.is_file() {
                out.push(rel);
                if out.len() > max {
                    return Err(PackError::TooBig);
                }
            }
        }
        Ok(())
    }
    let meta = std::fs::symlink_metadata(dir).map_err(|e| PackError::Io(e.to_string()))?;
    if is_reparse(&meta) {
        return Err(PackError::Refused { file: dir.to_string_lossy().into_owned(), why: Refused::Link });
    }
    let mut out = Vec::new();
    walk(dir, dir, &mut out, max)?;
    out.sort();
    Ok(out)
}

fn folder_with_limits(dir: &Path, dest: Option<&Path>, limits: Limits) -> Result<PackListing, PackError> {
    // Lixo não conta no limite, então a varredura tolera o dobro.
    let names = walk_files(dir, limits.files.saturating_mul(2))?;
    let raw: Vec<RawEntry> = names.into_iter().map(|name| RawEntry { name, is_dir: false, is_link: false }).collect();
    let plan = plan_entries(&raw, limits)?;
    let mut listing = PackListing { ignored: plan.ignored, ..PackListing::default() };
    if let Some(i) = plan.meta_index {
        let mut text = Vec::new();
        if let Ok(f) = File::open(under(dir, &raw[i].name)) {
            let _ = f.take(MAX_META_BYTES + 1).read_to_end(&mut text);
        }
        listing.meta = parse_meta(&text);
    }
    for planned in &plan.files {
        let name = &raw[planned.index].name;
        let path = under(dir, name);
        // Reconfere na hora de abrir: a pasta pode ter mudado desde a varredura.
        let meta = std::fs::symlink_metadata(&path).map_err(|e| PackError::Io(e.to_string()))?;
        if is_reparse(&meta) || !meta.is_file() {
            return Err(PackError::Refused { file: name.clone(), why: Refused::Link });
        }
        let mut f = File::open(&path).map_err(|e| PackError::Io(e.to_string()))?;
        read_one(&mut f, planned, name, dest, limits, &mut listing)?;
    }
    Ok(listing)
}

/// Um arquivo já importado continua sendo algo que um pacote pode ter, pelo
/// nome e pelos bytes (a pasta da biblioteca pode ser editada à mão).
pub fn still_ok(path: &Path, rel: &str) -> bool {
    if checked_path(rel).as_deref() != Ok(rel) {
        return false;
    }
    let Some(kind) = kind_of_path(rel) else { return false };
    let Ok(meta) = std::fs::symlink_metadata(path) else { return false };
    if is_reparse(&meta) || !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return false;
    }
    let Ok(f) = File::open(path) else { return false };
    let cap = if kind == Kind::FontFamily { MAX_FAMILY_BYTES + 1 } else { 16 };
    let mut head = Vec::new();
    if f.take(cap).read_to_end(&mut head).is_err() {
        return false;
    }
    if kind == Kind::FontFamily {
        head.len() as u64 <= MAX_FAMILY_BYTES && family_ok(&head)
    } else {
        magic_ok(kind, &head)
    }
}

/// `rel` (com `/`) debaixo de `dir`.
pub fn under(dir: &Path, rel: &str) -> PathBuf {
    rel.split('/').fold(dir.to_path_buf(), |p, part| p.join(part))
}

#[cfg(test)]
pub(crate) mod mods_test_support {
    use std::io::Write;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    pub const PNG: &[u8] = b"\x89PNG\r\n\x1a\n0000";
    pub const OGG: &[u8] = b"OggS\0\x02000000";

    /// Pasta temporária nova e vazia.
    pub fn temp(tag: &str) -> PathBuf {
        static N: AtomicU64 = AtomicU64::new(0);
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let d = std::env::temp_dir().join(format!(
            "multialt-mods-{tag}-{}-{nanos}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// Um zip com estas entradas (sem compressão: os testes remendam cabeçalhos).
    pub fn zip_with(path: &Path, entries: &[(&str, &[u8])]) {
        let mut w = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
        let opts = zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, bytes) in entries {
            w.start_file(*name, opts).unwrap();
            w.write_all(bytes).unwrap();
        }
        w.finish().unwrap();
    }

    /// Escreve arquivos soltos numa pasta (para importar uma pasta).
    pub fn write_tree(dir: &Path, files: &[(&str, &[u8])]) {
        for (rel, bytes) in files {
            let p = super::under(dir, rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, bytes).unwrap();
        }
    }

    /// Todos os arquivos debaixo de `dir` (relativos, com `/`), em ordem.
    pub fn files_under(dir: &Path) -> Vec<String> {
        fn walk(base: &Path, d: &Path, out: &mut Vec<String>) {
            let Ok(rd) = std::fs::read_dir(d) else { return };
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(base, &p, out);
                } else {
                    out.push(p.strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/"));
                }
            }
        }
        let mut out = Vec::new();
        walk(dir, dir, &mut out);
        out.sort();
        out
    }
}

#[cfg(test)]
mod mods_pack_zip_tests {
    use super::mods_test_support::*;
    use super::*;

    fn refused(file: &str, why: Refused) -> Result<PackListing, PackError> {
        Err(PackError::Refused { file: file.into(), why })
    }

    /// Posições de cada assinatura no arquivo.
    fn find_all(bytes: &[u8], sig: [u8; 4]) -> Vec<usize> {
        (0..bytes.len().saturating_sub(3)).filter(|&i| bytes[i..i + 4] == sig).collect()
    }

    #[test]
    fn the_limits_are_the_planned_ones() {
        assert_eq!((MAX_PACK_BYTES, MAX_FILES, MAX_FILE_BYTES), (1 << 30, 20_000, 256 << 20));
        assert_eq!((MAX_META_BYTES, MAX_FAMILY_BYTES), (16 << 10, 64 << 10));
    }

    #[test]
    fn inert_junk_is_ignored_and_never_written() {
        let d = temp("junk");
        let z = d.join("p.zip");
        zip_with(&z, &[
            ("__MACOSX/content/._a.png", b"junk"),
            ("content/Thumbs.db", b"junk"),
            ("readme.txt", b"hello"),
            ("content/a.png", PNG),
            ("content/sounds/oof.ogg", OGG),
        ]);
        let dest = d.join("out");
        std::fs::create_dir(&dest).unwrap();
        let got = unpack_zip(&z, &dest).unwrap();
        assert_eq!(got.ignored, 3);
        assert_eq!(got.files.len(), 2);
        assert_eq!(files_under(&dest), ["content/a.png", "content/sounds/oof.ogg"]);
        assert_eq!(std::fs::read(dest.join("content/a.png")).unwrap(), PNG);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_txt_that_is_not_readme_or_license_refuses_the_pack() {
        let d = temp("txt");
        let z = d.join("p.zip");
        zip_with(&z, &[("content/a.png", PNG), ("content/notes.txt", b"hi")]);
        assert_eq!(inspect_zip(&z), refused("content/notes.txt", Refused::Type));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_pack_with_one_dll_is_refused_whole() {
        let d = temp("dll");
        let z = d.join("p.zip");
        let names: Vec<String> = (0..10).map(|i| format!("content/t/{i}.png")).collect();
        let mut entries: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), PNG)).collect();
        entries.push(("content/x.dll", b"MZ\x90\0"));
        zip_with(&z, &entries);
        let dest = d.join("out");
        std::fs::create_dir(&dest).unwrap();
        assert_eq!(unpack_zip(&z, &dest), refused("content/x.dll", Refused::Type));
        assert!(files_under(&dest).is_empty());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_png_that_is_really_an_exe_is_refused() {
        let d = temp("exe");
        let z = d.join("p.zip");
        zip_with(&z, &[("content/a.png", b"MZ\x90\0\x03\0\0\0\x04\0")]);
        assert_eq!(inspect_zip(&z), refused("content/a.png", Refused::Bytes));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn one_wrapper_folder_is_accepted() {
        let d = temp("wrap");
        let z = d.join("p.zip");
        zip_with(&z, &[("Pack/content/a.png", PNG), ("Pack/mod.json", br#"{"name":"Sky"}"#)]);
        let got = inspect_zip(&z).unwrap();
        assert_eq!(got.files, vec![("content/a.png".to_string(), PNG.len() as u64)]);
        assert_eq!(got.meta.name, "Sky");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_mac_zip_with_junk_beside_the_wrapper_is_accepted() {
        // O caso mais comum de verdade: zip do macOS (`__MACOSX/` ao lado da
        // pasta) com um readme solto na raiz. O lixo não pode estragar a
        // detecção da pasta que embrulha.
        let d = temp("mac");
        let z = d.join("p.zip");
        zip_with(&z, &[
            ("Pack/", b""),
            ("Pack/content/a.png", PNG),
            ("__MACOSX/Pack/content/._a.png", b"junk"),
            ("README.md", b"read me"),
        ]);
        let got = inspect_zip(&z).unwrap();
        assert_eq!(got.files.len(), 1);
        assert_eq!(got.ignored, 2);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn two_top_folders_outside_content_are_refused() {
        let d = temp("two");
        let z = d.join("p.zip");
        zip_with(&z, &[("A/content/a.png", PNG), ("B/content/b.png", PNG)]);
        assert_eq!(inspect_zip(&z), refused("A/content/a.png", Refused::Outside));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_wrapper_named_dot_dot_is_not_stripped() {
        let d = temp("dotdot");
        let z = d.join("p.zip");
        zip_with(&z, &[("../content/a.png", PNG)]);
        assert!(matches!(inspect_zip(&z), Err(PackError::Refused { .. })));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn case_insensitive_duplicates_are_refused() {
        let d = temp("dup");
        let z = d.join("p.zip");
        zip_with(&z, &[("content/A.png", PNG), ("content/a.png", PNG)]);
        assert_eq!(inspect_zip(&z), refused("content/a.png", Refused::Duplicate));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn symlink_entries_are_refused() {
        let d = temp("link");
        let z = d.join("p.zip");
        {
            let mut w = zip::ZipWriter::new(File::create(&z).unwrap());
            w.add_symlink("content/a.png", "../../../../Windows/win.ini", zip::write::FileOptions::default()).unwrap();
            w.finish().unwrap();
        }
        assert_eq!(inspect_zip(&z), refused("content/a.png", Refused::Link));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn encrypted_entries_are_refused() {
        let d = temp("enc");
        let z = d.join("p.zip");
        zip_with(&z, &[("content/a.png", PNG)]);
        let mut bytes = std::fs::read(&z).unwrap();
        // Bit 0 das flags = cifrado, no cabeçalho local (+6) e no central (+8).
        for at in find_all(&bytes, [0x50, 0x4b, 0x03, 0x04]) {
            bytes[at + 6] |= 1;
        }
        for at in find_all(&bytes, [0x50, 0x4b, 0x01, 0x02]) {
            bytes[at + 8] |= 1;
        }
        std::fs::write(&z, bytes).unwrap();
        assert_eq!(inspect_zip(&z), Err(PackError::Encrypted));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn the_entry_count_is_checked_before_the_central_directory_is_read() {
        let d = temp("eocd");
        let z = d.join("p.zip");
        zip_with(&z, &[("content/a.png", PNG)]);
        let mut bytes = std::fs::read(&z).unwrap();
        let at = *find_all(&bytes, [0x50, 0x4b, 0x05, 0x06]).last().unwrap();
        let n = (MAX_FILES as u16 + 1).to_le_bytes();
        bytes[at + 8..at + 10].copy_from_slice(&n);
        bytes[at + 10..at + 12].copy_from_slice(&n);
        std::fs::write(&z, bytes).unwrap();
        // O crate `zip` leria o diretório (e falharia como "não é zip"):
        // TooBig prova que o registro final foi lido antes.
        assert_eq!(inspect_zip(&z), Err(PackError::TooBig));
        std::fs::remove_dir_all(&d).unwrap();
    }

    /// Revisão de segurança da frente E: o crate `zip` 0.6.6 segue o
    /// localizador Zip64 sempre que ele está antes do registro final, mesmo
    /// sem os marcadores 0xFFFF, e reserva memória pelo número de arquivos do
    /// registro Zip64. A conferência tem que ler o mesmo número que ele lê.
    #[test]
    fn a_zip64_record_without_markers_is_still_counted() {
        let d = temp("zip64nomark");
        let z = d.join("p.zip");
        zip_with(&z, &[("content/a.png", PNG)]);
        let bytes = std::fs::read(&z).unwrap();
        let at = *find_all(&bytes, [0x50, 0x4b, 0x05, 0x06]).last().unwrap();
        let (cd_size, cd_offset) = (le32(&bytes, at + 12), le32(&bytes, at + 16));
        let mut out = bytes[..at].to_vec();
        let record_at = out.len() as u64;
        out.extend_from_slice(&[0x50, 0x4b, 0x06, 0x06]);
        out.extend_from_slice(&44u64.to_le_bytes());
        out.extend_from_slice(&[45, 0, 45, 0]);
        out.extend_from_slice(&[0; 8]); // disco 0, diretório no disco 0
        out.extend_from_slice(&60_000_000u64.to_le_bytes());
        out.extend_from_slice(&60_000_000u64.to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&[0x50, 0x4b, 0x06, 0x07, 0, 0, 0, 0]);
        out.extend_from_slice(&record_at.to_le_bytes());
        out.extend_from_slice(&1u32.to_le_bytes());
        out.extend_from_slice(&bytes[at..]); // registro normal: 1 arquivo, sem marcador
        std::fs::write(&z, out).unwrap();
        assert_eq!(inspect_zip(&z), Err(PackError::TooBig));
        std::fs::remove_dir_all(&d).unwrap();
    }

    /// O crate lê "arquivos neste disco" (posição 8); a conferência lia só o
    /// total (posição 10). Vale o maior dos dois.
    #[test]
    fn the_on_this_disk_count_is_checked_too() {
        let d = temp("eocd8");
        let z = d.join("p.zip");
        zip_with(&z, &[("content/a.png", PNG)]);
        let mut bytes = std::fs::read(&z).unwrap();
        let at = *find_all(&bytes, [0x50, 0x4b, 0x05, 0x06]).last().unwrap();
        bytes[at + 8..at + 10].copy_from_slice(&(MAX_FILES as u16 + 1).to_le_bytes());
        std::fs::write(&z, bytes).unwrap();
        assert_eq!(inspect_zip(&z), Err(PackError::TooBig));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_huge_central_directory_is_refused_before_it_is_read() {
        let d = temp("cdsize");
        let z = d.join("p.zip");
        zip_with(&z, &[("content/a.png", PNG)]);
        let mut bytes = std::fs::read(&z).unwrap();
        let at = *find_all(&bytes, [0x50, 0x4b, 0x05, 0x06]).last().unwrap();
        bytes[at + 12..at + 16].copy_from_slice(&((MAX_CENTRAL_DIR_BYTES as u32) + 1).to_le_bytes());
        std::fs::write(&z, bytes).unwrap();
        assert_eq!(inspect_zip(&z), Err(PackError::TooBig));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_ratio_bomb_stops_at_the_file_cap() {
        let d = temp("bomb");
        let z = d.join("p.zip");
        {
            let mut w = zip::ZipWriter::new(File::create(&z).unwrap());
            let opts = zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            w.start_file("content/big.png", opts).unwrap();
            w.write_all(PNG).unwrap();
            w.write_all(&vec![0u8; 3 << 20]).unwrap();
            w.finish().unwrap();
        }
        assert!(std::fs::metadata(&z).unwrap().len() < 64 << 10, "deflate keeps it tiny");
        let dest = d.join("out");
        std::fs::create_dir(&dest).unwrap();
        let small = Limits { file_bytes: 1 << 20, ..Limits::DEFAULT };
        assert_eq!(unpack_zip_with(&z, &dest, small), Err(PackError::TooBig));
        assert!(files_under(&dest).is_empty());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_declared_size_that_lies_is_caught_while_reading() {
        let d = temp("lie");
        let z = d.join("p.zip");
        let body = [PNG, &[0u8; 5000][..]].concat();
        zip_with(&z, &[("content/a.png", &body)]);
        let mut bytes = std::fs::read(&z).unwrap();
        // O cabeçalho passa a dizer 10 bytes descomprimidos.
        for at in find_all(&bytes, [0x50, 0x4b, 0x03, 0x04]) {
            bytes[at + 22..at + 26].copy_from_slice(&10u32.to_le_bytes());
        }
        for at in find_all(&bytes, [0x50, 0x4b, 0x01, 0x02]) {
            bytes[at + 24..at + 28].copy_from_slice(&10u32.to_le_bytes());
        }
        std::fs::write(&z, bytes).unwrap();
        let small = Limits { file_bytes: 1000, ..Limits::DEFAULT };
        assert_eq!(zip_with_limits(&z, None, small), Err(PackError::TooBig));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn the_whole_pack_counts_toward_the_pack_cap() {
        let d = temp("total");
        let z = d.join("p.zip");
        let body = [PNG, &[0u8; 600][..]].concat();
        zip_with(&z, &[("content/a.png", &body), ("content/b.png", &body)]);
        let small = Limits { pack_bytes: 1000, ..Limits::DEFAULT };
        assert_eq!(zip_with_limits(&z, None, small), Err(PackError::TooBig));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn mod_json_is_read_only_for_its_four_texts() {
        let d = temp("meta");
        let z = d.join("p.zip");
        zip_with(&z, &[
            ("mod.json", br#"{"name":"Night\u0007 Sky","author":"me","extra":{"cmd":"x"},"version":"1.0"}"#),
            ("content/a.png", PNG),
        ]);
        let got = inspect_zip(&z).unwrap();
        assert_eq!(got.meta, Meta { name: "Night Sky".into(), author: "me".into(), version: "1.0".into(), description: String::new() });
        let long = format!(r#"{{"name":"{}"}}"#, "a".repeat(MAX_META_BYTES as usize));
        zip_with(&z, &[("mod.json", long.as_bytes()), ("content/a.png", PNG)]);
        let got = inspect_zip(&z).unwrap();
        assert_eq!(got.meta, Meta::default());
        let dest = d.join("out");
        std::fs::create_dir(&dest).unwrap();
        unpack_zip(&z, &dest).unwrap();
        assert_eq!(files_under(&dest), ["content/a.png"], "mod.json is never written");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn an_empty_pack_is_refused() {
        let d = temp("empty");
        let z = d.join("p.zip");
        zip_with(&z, &[("readme.txt", b"only junk")]);
        assert_eq!(inspect_zip(&z), Err(PackError::Empty));
        zip_with(&z, &[]);
        assert_eq!(inspect_zip(&z), Err(PackError::Empty));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_file_that_is_not_a_zip_is_refused() {
        let d = temp("notzip");
        let z = d.join("p.zip");
        std::fs::write(&z, b"MZ this is an exe").unwrap();
        assert_eq!(inspect_zip(&z), Err(PackError::NotZip));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_font_family_pointing_outside_fonts_is_refused() {
        let d = temp("family");
        let z = d.join("p.zip");
        zip_with(&z, &[("content/fonts/families/A.json", br#"{"faces":[{"assetId":"rbxasset://models/x.rbxm"}]}"#)]);
        assert_eq!(inspect_zip(&z), refused("content/fonts/families/A.json", Refused::Bytes));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn the_refusal_code_names_the_file() {
        let e = PackError::Refused { file: "content/x\u{7}.dll".into(), why: Refused::Type };
        assert_eq!(e.code(), "refused:content/x.dll:type");
        assert_eq!(PackError::TooBig.code(), "too_big");
    }

    #[test]
    fn a_folder_pack_is_read_like_a_zip() {
        let d = temp("folder");
        let src = d.join("Pack");
        write_tree(&src, &[("content/a.png", PNG), ("mod.json", br#"{"name":"F"}"#), ("Thumbs.db", b"x")]);
        let got = inspect_folder(&src).unwrap();
        assert_eq!((got.files.len(), got.ignored, got.meta.name.as_str()), (1, 1, "F"));
        let dest = d.join("out");
        std::fs::create_dir(&dest).unwrap();
        unpack_folder(&src, &dest).unwrap();
        assert_eq!(files_under(&dest), ["content/a.png"]);
        write_tree(&src, &[("content/x.dll", b"MZ")]);
        assert_eq!(inspect_folder(&src), refused("content/x.dll", Refused::Type));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_folder_with_a_junction_inside_is_refused() {
        let d = temp("junction");
        let src = d.join("Pack");
        write_tree(&src, &[("content/a.png", PNG)]);
        let outside = d.join("outside");
        write_tree(&outside, &[("b.png", PNG)]);
        let link = src.join("content").join("more");
        use std::os::windows::process::CommandExt;
        let ok = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW: nada de console na tela do dono
            .arg(&link)
            .arg(&outside)
            .output()
            .unwrap()
            .status
            .success();
        assert!(ok, "mklink /J failed");
        assert!(matches!(inspect_folder(&src), Err(PackError::Refused { why: Refused::Link, .. })));
        std::fs::remove_dir(&link).unwrap();
        std::fs::remove_dir_all(&d).unwrap();
    }
}

#[cfg(test)]
mod mods_pack_path_tests {
    use super::*;

    #[test]
    fn a_cursor_path_is_kept_as_is() {
        assert_eq!(
            checked_path("content/textures/Cursors/KeyboardMouse/ArrowCursor.png"),
            Ok("content/textures/Cursors/KeyboardMouse/ArrowCursor.png".to_string())
        );
    }

    /// 1163 dos 2852 arquivos de conteúdo de uma versão do Roblox (08/12/2026)
    /// têm `@` no nome (texturas de tela `@2x`/`@3x`); mod de interface do
    /// Bloxstrap troca justamente esses.
    #[test]
    fn a_retina_texture_with_at_in_the_name_is_kept() {
        for ok in [
            "content/textures/AvatarEditorImages/circle_blue@2x.png",
            "content/textures/AvatarEditorImages/Sliders/gr-slide-bar-fill@3x.png",
        ] {
            assert_eq!(checked_path(ok), Ok(ok.to_string()), "{ok}");
        }
    }

    #[test]
    fn the_top_folder_takes_roblox_spelling_and_slashes_are_normalized() {
        assert_eq!(checked_path("CONTENT\\sounds\\ouch.ogg"), Ok("content/sounds/ouch.ogg".to_string()));
        assert_eq!(
            checked_path("platformcontent/pc/textures/x.dds"),
            Ok("PlatformContent/pc/textures/x.dds".to_string())
        );
        assert_eq!(checked_path("extracontent/x.png"), Ok("ExtraContent/x.png".to_string()));
    }

    #[test]
    fn zip_slip_in_every_form_is_refused() {
        for bad in [
            "../x.png",
            "content/../../x.png",
            "content/./x.png",
            "content//x.png",
            "/content/a.png",
            "C:/content/a.png",
            "C:\\content\\a.png",
            "content/C:a.png",
            "\\\\server\\content\\a.png",
            "\\\\?\\C:\\content\\a.png",
            "//./content/a.png",
        ] {
            let got = checked_path(bad);
            assert!(matches!(got, Err(Refused::Name) | Err(Refused::Outside)), "{bad}: {got:?}");
        }
    }

    #[test]
    fn ntfs_streams_are_refused() {
        assert_eq!(checked_path("content/a.png:evil"), Err(Refused::Name));
        assert_eq!(checked_path("content/a.png::$DATA"), Err(Refused::Name));
    }

    #[test]
    fn windows_device_short_and_trailing_names_are_refused() {
        for bad in [
            "content/nul.png",
            "content/NUL .png",
            "content/com1.ogg",
            "content/LPT1  .ogg",
            "content/CON.png",
            "content/conin$.png",
            "content/UNIVER~1/a.png",
            "content/a.png.",
            "content/a.png ",
            "content/ação.png",
        ] {
            assert_eq!(checked_path(bad), Err(Refused::Name), "{bad}");
        }
    }

    #[test]
    fn things_that_run_or_configure_are_refused() {
        for bad in [
            "content/a.dll",
            "content/a.exe",
            "content/a.lua",
            "content/a.rbxm",
            "content/a.rbxl",
            "content/a.json",
            "content/noext",
            "PlatformContent/pc/terrain/materials.json",
        ] {
            assert_eq!(checked_path(bad), Err(Refused::Type), "{bad}");
        }
        for bad in ["ClientSettings/ClientAppSettings.json", "RobloxPlayerBeta.exe", "ssl/cacert.pem", "content"] {
            assert_eq!(checked_path(bad), Err(Refused::Outside), "{bad}");
        }
    }

    #[test]
    fn meshes_and_font_families_are_allowed_where_they_belong() {
        assert_eq!(checked_path("content/avatar/a.mesh"), Ok("content/avatar/a.mesh".to_string()));
        assert_eq!(
            checked_path("content/fonts/families/Arial.json"),
            Ok("content/fonts/families/Arial.json".to_string())
        );
    }

    #[test]
    fn a_path_past_140_chars_is_refused() {
        let ok = format!("content/{}.png", "a".repeat(MAX_PATH_CHARS - "content/.png".len()));
        assert_eq!(ok.len(), 140);
        assert!(checked_path(&ok).is_ok());
        let long = format!("content/{}.png", "a".repeat(MAX_PATH_CHARS + 1 - "content/.png".len()));
        assert_eq!(long.len(), 141);
        assert_eq!(checked_path(&long), Err(Refused::Name));
    }

    #[test]
    fn inert_junk_is_the_closed_list_only() {
        for junk in [
            "__MACOSX/content/._a.png",
            "content/Thumbs.db",
            "desktop.ini",
            ".DS_Store",
            "README.md",
            "readme.txt",
            "LICENSE",
            "Pack/license.txt",
            "Pack/__MACOSX/x",
        ] {
            assert!(is_inert_junk(junk), "{junk} should be junk");
        }
        for not_junk in ["content/readme.png", "readme.exe", "content/a.txt", "notes.txt", "content/._a.png"] {
            assert!(!is_inert_junk(not_junk), "{not_junk} should not be junk");
        }
    }

    #[test]
    fn bytes_must_match_the_kind() {
        assert!(!magic_ok(Kind::Image, b"MZ\x90\0\x03\0\0\0"));
        assert!(magic_ok(Kind::Image, b"\x89PNG\r\n\x1a\n0000"));
        assert!(magic_ok(Kind::Image, b"DDS |\0\0\0"));
        assert!(magic_ok(Kind::Sound, b"OggS\0\x02"));
        assert!(magic_ok(Kind::Sound, b"RIFF\0\0\0\0WAVEfmt "));
        assert!(!magic_ok(Kind::Sound, b"RIFF\0\0\0\0AVI "));
        assert!(magic_ok(Kind::Font, b"\0\x01\0\0\0\x10"));
        assert!(magic_ok(Kind::Mesh, b"version 4.00"));
        assert!(!magic_ok(Kind::Mesh, b"MZ"));
        assert_eq!(kind_of("mesh"), Some(Kind::Mesh));
        assert_eq!(kind_of("dll"), None);
    }

    #[test]
    fn a_font_family_names_only_roblox_fonts() {
        assert!(family_ok(br#"{"faces":[{"assetId":"rbxasset://fonts/a.ttf"}]}"#));
        assert!(family_ok(b"\xef\xbb\xbf{\"faces\":[{\"assetId\":\"rbxasset://fonts/a.ttf\"}]}"));
        assert!(!family_ok(br#"{"faces":[{"assetId":"https://x"}]}"#));
        assert!(!family_ok(br#"{"faces":[{"assetId":"rbxasset://fonts/../models/x.rbxm"}]}"#));
        assert!(!family_ok(br#"{"faces":[{"assetId":5}]}"#));
        assert!(!family_ok(b"not json"));
    }
}
