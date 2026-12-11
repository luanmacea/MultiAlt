// Backup e restauração dos dados do usuário.
//
// Cada backup é **um** arquivo `.zip` em `<pasta de dados>/backups/`, chamado
// `backup-AAAAMMDD-HHMMSS[-rótulo].zip`. Dentro vão os arquivos/pastas do
// usuário (`DATA_FILES`/`DATA_DIRS` de `data/settings/paths.rs`) que existirem,
// mais o catálogo de versões (`RAMVersions.json`, que pode morar fora da pasta
// de dados) e um `backup-manifest.json` com formato, data (UTC), rótulo, se o
// backup é automático e a lista de arquivos com o tamanho de cada um.
//
// Regras que não podem ser quebradas:
// - **Restaurar nunca escreve sem rede de segurança:** `restore_backup` cria
//   antes um backup automático do estado atual e devolve o id dele.
// - **Nada é extraído para fora da pasta de dados:** só entram nomes que estão
//   na allowlist (`resolve_entry_target`); qualquer outro vira `skipped`.
// - **Retenção só apaga o que o app criou:** a limpeza mantém no máximo
//   `MAX_AUTOMATIC_BACKUPS` backups automáticos (os de segurança criados antes
//   de restaurar). Backup feito pelo usuário — com ou sem rótulo — e zip
//   ilegível (do qual não dá para afirmar que é automático) nunca são apagados
//   automaticamente.
// - **PRO** (`ProFeature::Backups`, regra do dono de 14/11/2026: os backups
//   foram criados depois do fork). Criar e restaurar pedem a licença
//   (`backups_unlocked`); listar, o resumo da pasta, abrir a pasta e **apagar**
//   não (decisão do dono, 14/11/2026: apagar é do usuário e libera espaço) — a
//   build grátis mostra os backups que existem e nunca reescreve nenhum (a
//   retenção só roda dentro de criar/restaurar). Exportar as contas
//   na hora é outro caminho e continua grátis.
// - **Criar e restaurar só existem na build PRO** (`#[cfg(feature = "pro")]`,
//   auditoria de 19/11/2026, A-06): na grátis os dois comandos continuam
//   registrados, mas são moldes que só devolvem `PRO_REQUIRED:backups` — o
//   código que monta o zip e o que extrai por cima dos dados não vai no exe
//   grátis (canário: `scripts/pro-canary.ts`). Os testes das funções puras
//   rodam nas duas edições.

/// Pasta dos backups, dentro da pasta de dados.
pub const BACKUPS_DIR_NAME: &str = "backups";
/// Manifesto gravado dentro de cada zip.
pub const BACKUP_MANIFEST_NAME: &str = "backup-manifest.json";
/// Versão do formato do backup (campo `format` do manifesto).
pub const BACKUP_FORMAT: &str = "ram-backup-v1";
/// Nome do catálogo de versões dentro do zip.
pub const VERSIONS_CATALOG_NAME: &str = "RAMVersions.json";
/// Quantos backups **automáticos** ficam guardados.
pub const MAX_AUTOMATIC_BACKUPS: usize = 10;
/// Limite do rótulo no nome do arquivo.
const MAX_LABEL_CHARS: usize = 40;
/// Sufixo dos temporários (nunca termina em `.zip`, então não aparece na lista).
const TMP_SUFFIX: &str = ".ram-tmp";

/// Onde cada arquivo do backup mora em disco. Separado de `get_runtime_data_dir`
/// (resolvida uma vez por processo com `OnceLock`) para os testes poderem usar
/// pastas temporárias.
#[derive(Debug, Clone)]
pub struct BackupLayout {
    pub data_dir: std::path::PathBuf,
    pub versions_catalog: std::path::PathBuf,
}

impl BackupLayout {
    pub fn backups_dir(&self) -> std::path::PathBuf {
        self.data_dir.join(BACKUPS_DIR_NAME)
    }
}

/// Um arquivo dentro do zip, como o manifesto o lista.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupFileEntry {
    pub name: String,
    pub size_bytes: u64,
}

/// O `backup-manifest.json` de dentro do zip (`format: "ram-backup-v1"`).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub format: String,
    pub created_at: chrono::DateTime<chrono::Utc>,
    #[serde(default)]
    pub label: Option<String>,
    /// `true` só nos backups que o app cria sozinho (hoje, o de segurança antes
    /// de restaurar). É o que a retenção usa para decidir o que pode apagar.
    #[serde(default)]
    pub automatic: bool,
    #[serde(default)]
    pub app_version: Option<String>,
    #[serde(default)]
    pub files: Vec<BackupFileEntry>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    pub id: String,
    pub file_name: String,
    /// RFC3339 em UTC.
    pub created_at: String,
    pub label: Option<String>,
    pub size_bytes: u64,
    pub files: Vec<String>,
    /// `false` quando o zip não abre ou não tem um manifesto deste formato. O
    /// arquivo continua na lista — o usuário precisa ver que ele existe.
    pub valid: bool,
    pub automatic: bool,
    /// A versão do app que fez o backup ("v2.4.0"), quando o manifesto diz.
    pub app_version: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct RestoreOutcome {
    pub restored: Vec<String>,
    pub skipped: Vec<String>,
    /// Entradas válidas que ficaram como estão em disco (contas que não abrem).
    pub held_back: Vec<String>,
}

/// O que a tela mostra depois de restaurar (e o payload de `backup-restored`).
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReport {
    pub backup_id: String,
    /// Backup automático do estado anterior, criado antes de qualquer escrita.
    pub safety_backup_id: Option<String>,
    pub restored: Vec<String>,
    /// Entradas do zip recusadas (nome fora da allowlist).
    pub skipped: Vec<String>,
    pub accounts_reloaded: bool,
    pub requires_restart: bool,
    pub restart_reasons: Vec<String>,
    /// O que aconteceu com as contas (`accounts`, `accountsHeldBack`).
    #[serde(flatten)]
    pub account_restore: AccountRestorePreview,
}

/// Pasta, modo portátil e tamanho total dos backups.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupsInfo {
    pub dir: String,
    pub portable: bool,
    pub total_bytes: u64,
    pub count: usize,
}

// ---- nomes -----------------------------------------------------------------------

/// Reduz o rótulo a algo seguro para nome de arquivo: letras/números (incluindo
/// unicode), `-` e `_`; qualquer outra coisa (barra, `..`, controles, `*?"<>|:`)
/// vira um único `-`. Devolve `None` quando não sobra nada.
pub fn sanitize_backup_label(label: &str) -> Option<String> {
    let mut out = String::new();
    let mut pending_sep = false;
    for ch in label.chars() {
        if ch.is_alphanumeric() || ch == '-' || ch == '_' {
            if pending_sep && !out.is_empty() {
                out.push('-');
            }
            pending_sep = false;
            out.push(ch);
            if out.chars().count() >= MAX_LABEL_CHARS {
                break;
            }
        } else {
            pending_sep = true;
        }
    }

    let trimmed = out.trim_matches('-').trim_matches('_');
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Rótulo como o usuário vê na lista: o texto que ele digitou, sem controles,
/// com espaços normalizados e do mesmo tamanho máximo do nome do arquivo. O
/// nome do arquivo continua usando a versão saneada — aqui é só exibição.
pub fn display_backup_label(label: &str) -> Option<String> {
    sanitize_backup_label(label)?;
    let cleaned: String = label
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let normalized = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let capped: String = normalized.chars().take(MAX_LABEL_CHARS).collect();
    let trimmed = capped.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// `backup-AAAAMMDD-HHMMSS[-rótulo].zip`.
pub fn backup_file_name(now: chrono::DateTime<chrono::Utc>, label: Option<&str>) -> String {
    let stamp = now.format("%Y%m%d-%H%M%S");
    match label.and_then(sanitize_backup_label) {
        Some(label) => format!("backup-{}-{}.zip", stamp, label),
        None => format!("backup-{}.zip", stamp),
    }
}

/// Lê data e rótulo de volta do nome do arquivo — é o que salva a listagem
/// quando o zip está ilegível e o manifesto não pode ser aberto.
fn parse_backup_file_stem(stem: &str) -> Option<(chrono::DateTime<chrono::Utc>, Option<String>)> {
    let rest = stem.strip_prefix("backup-")?;
    // `get`, não `split_at`: um nome fora do padrão com acento logo no
    // começo não pode derrubar a listagem.
    let stamp = rest.get(..15)?;
    let tail = &rest[15..];
    let naive = chrono::NaiveDateTime::parse_from_str(stamp, "%Y%m%d-%H%M%S").ok()?;
    let label = tail
        .strip_prefix('-')
        .map(|l| l.to_string())
        .filter(|l| !l.is_empty());
    Some((naive.and_utc(), label))
}

/// Id do backup = nome do arquivo sem **um** `.zip` no fim.
fn backup_id_from_file_name(file_name: &str) -> String {
    file_name
        .strip_suffix(".zip")
        .unwrap_or(file_name)
        .to_string()
}

/// Id → caminho do zip, recusando qualquer coisa que não seja um nome simples
/// dentro da pasta de backups.
pub fn resolve_backup_path(dir: &std::path::Path, id: &str) -> Result<std::path::PathBuf, String> {
    let trimmed = id.trim();
    // Sem cortar por posição em bytes: num rótulo acentuado ("avançado") o
    // corte caía no meio de uma letra e o Rust entrava em pânico, fechando o app.
    let stem = match trimmed.len().checked_sub(4).and_then(|cut| trimmed.get(cut..).map(|ext| (cut, ext))) {
        Some((cut, ext)) if ext.eq_ignore_ascii_case(".zip") => &trimmed[..cut],
        _ => trimmed,
    };

    if stem.is_empty()
        || stem == "."
        || stem == ".."
        || stem.contains('/')
        || stem.contains('\\')
        || stem.contains(':')
        || stem.contains('\0')
    {
        return Err(format!("Invalid backup id: {id:?}"));
    }

    Ok(dir.join(format!("{stem}.zip")))
}

// ---- allowlist de extração ----------------------------------------------------------

/// Único ponto que decide onde uma entrada do zip pode ser gravada. Só nomes da
/// allowlist passam, então zip-slip (`../`, caminho absoluto, `C:\…`) não tem
/// como virar um caminho fora da pasta de dados.
pub fn resolve_entry_target(
    layout: &BackupLayout,
    name: &str,
) -> Option<std::path::PathBuf> {
    let normalized = name.replace('\\', "/");
    let parts: Vec<&str> = normalized.split('/').collect();
    if parts.iter().any(|p| {
        p.is_empty() || *p == "." || *p == ".." || p.contains(':') || p.contains('\0')
    }) {
        return None;
    }

    let (first, rest) = parts.split_first()?;

    if rest.is_empty() {
        if *first == VERSIONS_CATALOG_NAME {
            return Some(layout.versions_catalog.clone());
        }
        if data::settings::DATA_FILES.contains(first) {
            return Some(layout.data_dir.join(first));
        }
        return None;
    }

    if data::settings::DATA_DIRS.contains(first) {
        let mut path = layout.data_dir.join(first);
        for part in rest {
            path.push(part);
        }
        return Some(path);
    }

    None
}

// ---- criar ---------------------------------------------------------------------------

fn collect_dir_entries(
    layout: &BackupLayout,
    root: &std::path::Path,
    prefix: &str,
    out: &mut Vec<(String, std::path::PathBuf)>,
) {
    let Ok(read) = std::fs::read_dir(root) else {
        return;
    };
    let mut children: Vec<std::fs::DirEntry> = read.filter_map(|e| e.ok()).collect();
    children.sort_by_key(|e| e.file_name());

    for child in children {
        let Some(name) = child.file_name().to_str().map(|s| s.to_string()) else {
            continue;
        };
        let archive_name = format!("{prefix}/{name}");
        let path = child.path();
        if path.is_dir() {
            collect_dir_entries(layout, &path, &archive_name, out);
        } else if path.is_file() && resolve_entry_target(layout, &archive_name).is_some() {
            out.push((archive_name, path));
        }
    }
}

/// O que entra no zip: os `DATA_FILES`/`DATA_DIRS` que existirem + o catálogo de
/// versões. Nada que não possa ser restaurado depois é guardado.
pub fn collect_backup_sources(layout: &BackupLayout) -> Vec<(String, std::path::PathBuf)> {
    let mut out: Vec<(String, std::path::PathBuf)> = Vec::new();

    for name in data::settings::DATA_FILES {
        let path = layout.data_dir.join(name);
        if path.is_file() {
            out.push(((*name).to_string(), path));
        }
    }

    for dir in data::settings::DATA_DIRS {
        let root = layout.data_dir.join(dir);
        if root.is_dir() {
            collect_dir_entries(layout, &root, dir, &mut out);
        }
    }

    if layout.versions_catalog.is_file() && !out.iter().any(|(n, _)| n == VERSIONS_CATALOG_NAME) {
        out.push((
            VERSIONS_CATALOG_NAME.to_string(),
            layout.versions_catalog.clone(),
        ));
    }

    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

/// Reserva um nome livre na pasta de backups (dois backups no mesmo segundo não
/// podem se sobrescrever). O arquivo vazio criado aqui é trocado no fim pelo zip
/// pronto, com `atomic_replace`.
fn reserve_backup_path(
    dir: &std::path::Path,
    now: chrono::DateTime<chrono::Utc>,
    label: Option<&str>,
) -> Result<std::path::PathBuf, String> {
    let base = backup_file_name(now, label);
    let stem = backup_id_from_file_name(&base);

    for attempt in 0..1000 {
        let name = if attempt == 0 {
            base.clone()
        } else {
            format!("{stem}-{}.zip", attempt + 1)
        };
        let path = dir.join(&name);
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(_) => return Ok(path),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Failed to create backup file: {e}")),
        }
    }

    Err("Failed to pick a backup file name".to_string())
}

pub fn create_backup_in(
    layout: &BackupLayout,
    label: Option<&str>,
    automatic: bool,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<BackupEntry, String> {
    create_backup_with_version_in(layout, label, automatic, now, None)
}

/// A versão que o backup grava: a que a tela mostra no título (vem do
/// frontend), ou a do pacote (`tauri.conf.json`, que a release preenche).
#[cfg(test)]
fn backup_app_version(from_screen: Option<String>, package_version: &str) -> String {
    match from_screen.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) {
        Some(version) => version,
        None => format!("v{package_version}"),
    }
}

/// `create_backup_in` gravando a versão do app no manifesto (`app_version`).
pub fn create_backup_with_version_in(
    layout: &BackupLayout,
    label: Option<&str>,
    automatic: bool,
    now: chrono::DateTime<chrono::Utc>,
    app_version: Option<&str>,
) -> Result<BackupEntry, String> {
    use std::io::Write;

    let dir = layout.backups_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create backups folder: {e}"))?;

    let sources = collect_backup_sources(layout);
    let final_path = reserve_backup_path(&dir, now, label)?;
    let tmp_path = final_path.with_extension(format!("zip{TMP_SUFFIX}"));

    let written = (|| -> Result<BackupManifest, String> {
        let file = std::fs::File::create(&tmp_path)
            .map_err(|e| format!("Failed to create backup file: {e}"))?;
        let mut writer = zip::ZipWriter::new(file);
        let options =
            zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Deflated);

        let mut files = Vec::new();
        for (name, path) in &sources {
            let bytes = match std::fs::read(path) {
                Ok(bytes) => bytes,
                // Arquivo sumiu/travou entre listar e ler: o backup continua,
                // mas sem mentir no manifesto sobre o que tem dentro.
                Err(_) => continue,
            };
            writer
                .start_file(name, options)
                .map_err(|e| format!("Failed to add {name} to the backup: {e}"))?;
            writer
                .write_all(&bytes)
                .map_err(|e| format!("Failed to add {name} to the backup: {e}"))?;
            files.push(BackupFileEntry {
                name: name.clone(),
                size_bytes: bytes.len() as u64,
            });
        }

        let manifest = BackupManifest {
            format: BACKUP_FORMAT.to_string(),
            created_at: now,
            label: label.and_then(display_backup_label),
            automatic,
            app_version: app_version.map(str::to_string),
            files,
        };
        let json = serde_json::to_string_pretty(&manifest)
            .map_err(|e| format!("Failed to serialize the backup manifest: {e}"))?;
        writer
            .start_file(BACKUP_MANIFEST_NAME, options)
            .map_err(|e| format!("Failed to write the backup manifest: {e}"))?;
        writer
            .write_all(json.as_bytes())
            .map_err(|e| format!("Failed to write the backup manifest: {e}"))?;
        writer
            .finish()
            .map_err(|e| format!("Failed to finalize the backup: {e}"))?;
        Ok(manifest)
    })();

    // Falhou no meio: nem o temporário nem o nome reservado ficam para trás
    // (um zip de 0 byte apareceria na lista como backup inválido).
    let manifest = match written {
        Ok(manifest) => manifest,
        Err(e) => {
            let _ = std::fs::remove_file(&tmp_path);
            let _ = std::fs::remove_file(&final_path);
            return Err(e);
        }
    };

    if let Err(e) = data::versions::atomic_replace(&tmp_path, &final_path) {
        let _ = std::fs::remove_file(&tmp_path);
        let _ = std::fs::remove_file(&final_path);
        return Err(format!("Failed to store the backup: {e}"));
    }

    let size_bytes = std::fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0);
    let file_name = final_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_string();

    Ok(BackupEntry {
        id: backup_id_from_file_name(&file_name),
        file_name,
        created_at: manifest.created_at.to_rfc3339(),
        label: manifest.label.clone(),
        size_bytes,
        files: manifest.files.iter().map(|f| f.name.clone()).collect(),
        valid: true,
        automatic,
        app_version: manifest.app_version.clone(),
    })
}

// ---- listar --------------------------------------------------------------------------

/// Manifesto do zip. Erro aqui = backup ilegível (aparece com `valid: false`).
pub fn read_manifest_from(path: &std::path::Path) -> Result<BackupManifest, String> {
    use std::io::Read;

    let file = std::fs::File::open(path).map_err(|e| format!("Failed to open backup: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("Invalid backup zip: {e}"))?;
    let mut raw = String::new();
    {
        let mut entry = archive
            .by_name(BACKUP_MANIFEST_NAME)
            .map_err(|_| format!("Missing {BACKUP_MANIFEST_NAME} in the backup"))?;
        entry
            .read_to_string(&mut raw)
            .map_err(|e| format!("Failed to read {BACKUP_MANIFEST_NAME}: {e}"))?;
    }

    let manifest: BackupManifest = serde_json::from_str(&raw)
        .map_err(|e| format!("Invalid {BACKUP_MANIFEST_NAME}: {e}"))?;
    if manifest.format != BACKUP_FORMAT {
        return Err(format!("Unsupported backup format: {}", manifest.format));
    }
    Ok(manifest)
}

fn read_backup_entry(path: &std::path::Path) -> Option<BackupEntry> {
    let file_name = path.file_name().and_then(|n| n.to_str())?.to_string();
    let stem = backup_id_from_file_name(&file_name);
    let size_bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);

    match read_manifest_from(path) {
        Ok(manifest) => Some(BackupEntry {
            id: stem,
            file_name,
            created_at: manifest.created_at.to_rfc3339(),
            label: manifest.label,
            size_bytes,
            files: manifest.files.into_iter().map(|f| f.name).collect(),
            valid: true,
            automatic: manifest.automatic,
            app_version: manifest.app_version,
        }),
        Err(_) => {
            // Sem manifesto: data e rótulo saem do nome; se nem isso der, a data
            // de modificação. O backup continua visível para o usuário decidir.
            let (created_at, label) = parse_backup_file_stem(&stem)
                .map(|(dt, label)| (dt.to_rfc3339(), label))
                .unwrap_or_else(|| {
                    let modified = std::fs::metadata(path)
                        .and_then(|m| m.modified())
                        .map(chrono::DateTime::<chrono::Utc>::from)
                        .unwrap_or_else(|_| chrono::Utc::now());
                    (modified.to_rfc3339(), None)
                });
            Some(BackupEntry {
                id: stem,
                file_name,
                created_at,
                label,
                size_bytes,
                files: Vec::new(),
                valid: false,
                // Não dá para afirmar que é automático → a retenção não encosta.
                automatic: false,
                app_version: None,
            })
        }
    }
}

/// Backups da pasta, mais recente primeiro.
pub fn list_backups_in(dir: &std::path::Path) -> Vec<BackupEntry> {
    let Ok(read) = std::fs::read_dir(dir) else {
        return Vec::new();
    };

    let mut entries: Vec<BackupEntry> = read
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.to_ascii_lowercase().ends_with(".zip"))
                    .unwrap_or(false)
        })
        .filter_map(|p| read_backup_entry(&p))
        .collect();

    entries.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.id.cmp(&a.id))
    });
    entries
}

pub fn backups_usage_in(dir: &std::path::Path) -> (u64, usize) {
    let entries = list_backups_in(dir);
    (entries.iter().map(|e| e.size_bytes).sum(), entries.len())
}

pub fn delete_backup_in(dir: &std::path::Path, id: &str) -> Result<bool, String> {
    let path = resolve_backup_path(dir, id)?;
    if !path.is_file() {
        return Ok(false);
    }
    std::fs::remove_file(&path).map_err(|e| format!("Failed to delete backup: {e}"))?;
    Ok(true)
}

/// Mantém no máximo `max` backups **automáticos**; devolve os ids apagados.
/// Backup do usuário e zip ilegível nunca entram na conta nem são apagados.
pub fn prune_automatic_backups(dir: &std::path::Path, max: usize) -> Vec<String> {
    let automatic: Vec<BackupEntry> = list_backups_in(dir)
        .into_iter()
        .filter(|e| e.valid && e.automatic)
        .collect();

    let mut removed = Vec::new();
    for entry in automatic.into_iter().skip(max) {
        if delete_backup_in(dir, &entry.id).unwrap_or(false) {
            removed.push(entry.id);
        }
    }
    removed
}

// ---- restaurar -------------------------------------------------------------------------

/// Extrai por cima dos arquivos atuais, um a um e de forma atômica (tmp +
/// `atomic_replace`). Entradas fora da allowlist viram `skipped`.
pub fn restore_backup_archive(
    layout: &BackupLayout,
    zip_path: &std::path::Path,
) -> Result<RestoreOutcome, String> {
    restore_backup_archive_with(layout, zip_path, &RestoreOverrides::default())
}

/// O vault e a chave dele: na restauração os dois andam juntos (ver
/// [`AccountRestorePlan`]).
pub const ACCOUNT_FILES: [&str; 2] = ["AccountData.json", "AccountData.key"];

/// Ajustes da extração: entradas gravadas com outro conteúdo e entradas que
/// ficam como estão em disco.
#[derive(Debug, Default)]
pub struct RestoreOverrides {
    pub replace: Vec<(String, Vec<u8>)>,
    pub hold_back: Vec<String>,
}

fn same_entry(a: &str, b: &str) -> bool {
    a.replace('\\', "/") == b
}

/// O que a restauração faz com as contas do backup (e2e da PRO, 21/11/2026).
pub enum AccountRestorePlan {
    /// O zip não traz `AccountData.json` (ou ele está vazio): as contas de agora
    /// ficam como estão, e um `.key` sozinho também não volta (trocaria a chave
    /// do cofre de agora).
    NotInBackup,
    /// O `AccountData.json` do backup abriu: volta com as credenciais de agora
    /// por cima ([`merge_restored_accounts`]).
    Merge(data::accounts::OpenedBackupVault),
    /// Não abriu com nenhum segredo deste app (senha de outra época, chave de
    /// outro PC): `AccountData.json` e `.key` ficam como estão. Sem ler o backup
    /// não dá para saber que senha de agora ele trocaria por uma antiga.
    HeldBack,
}

fn read_zip_entry(zip_path: &std::path::Path, name: &str) -> Result<Option<Vec<u8>>, String> {
    use std::io::Read;
    let file =
        std::fs::File::open(zip_path).map_err(|e| format!("Failed to open backup: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("Invalid backup zip: {e}"))?;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|e| format!("Failed to read the backup: {e}"))?;
        if entry.is_dir() || !same_entry(entry.name(), name) {
            continue;
        }
        let mut bytes = Vec::new();
        entry
            .read_to_end(&mut bytes)
            .map_err(|e| format!("Failed to read {name} from the backup: {e}"))?;
        return Ok(Some(bytes));
    }
    Ok(None)
}

/// Lê e abre o `AccountData.json` do backup (Argon2: fica **fora** da trava de
/// gravação, para não segurá-la mais que o necessário).
pub fn plan_account_restore(
    accounts: &AccountStore,
    zip_path: &std::path::Path,
) -> Result<AccountRestorePlan, String> {
    let vault = match read_zip_entry(zip_path, ACCOUNT_FILES[0])? {
        Some(bytes) if !bytes.is_empty() => bytes,
        _ => return Ok(AccountRestorePlan::NotInBackup),
    };
    let key = read_zip_entry(zip_path, ACCOUNT_FILES[1])?;
    Ok(match accounts.open_backup_vault(&vault, key.as_deref()) {
        Some(opened) => AccountRestorePlan::Merge(opened),
        None => AccountRestorePlan::HeldBack,
    })
}

/// O que a confirmação mostra antes de restaurar, e o relatório depois.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountRestorePreview {
    /// `Some` quando as contas do backup voltam (com as credenciais de agora).
    pub accounts: Option<data::accounts::AccountRestoreSummary>,
    /// O backup traz contas que este app não consegue abrir agora: elas não voltam.
    pub accounts_held_back: bool,
}

/// A conta da confirmação, sem gravar nada.
pub fn preview_account_restore(
    accounts: &AccountStore,
    zip_path: &std::path::Path,
    memory_is_fresh: bool,
) -> Result<AccountRestorePreview, String> {
    Ok(match plan_account_restore(accounts, zip_path)? {
        AccountRestorePlan::NotInBackup => AccountRestorePreview::default(),
        AccountRestorePlan::HeldBack => AccountRestorePreview {
            accounts: None,
            accounts_held_back: true,
        },
        AccountRestorePlan::Merge(opened) => {
            let current = accounts.accounts_for_restore(memory_is_fresh)?;
            let (_, summary) = data::accounts::merge_restored_accounts(&current, opened.accounts);
            AccountRestorePreview {
                accounts: Some(summary),
                accounts_held_back: false,
            }
        }
    })
}

/// Extrai o backup **sem deixar nenhuma senha de agora só no backup de
/// segurança**: o `AccountData.json` volta com as credenciais de agora por cima
/// (cifrado com o mesmo segredo que abriu o do backup), e um vault que não abre
/// não é restaurado. Quem chama já trancou a gravação de contas: as contas lidas
/// aqui não mudam até a extração terminar.
pub fn restore_backup_archive_keeping_passwords(
    layout: &BackupLayout,
    zip_path: &std::path::Path,
    accounts: &AccountStore,
    plan: AccountRestorePlan,
    memory_is_fresh: bool,
) -> Result<(RestoreOutcome, AccountRestorePreview), String> {
    let mut overrides = RestoreOverrides::default();
    let held_back = match plan {
        AccountRestorePlan::NotInBackup => false,
        AccountRestorePlan::HeldBack => true,
        AccountRestorePlan::Merge(mut opened) => {
            // Sem as contas de agora (ou sem conseguir cifrar o resultado) não dá
            // para preservá-las: nada de conta é restaurado, o resto do backup segue.
            let restored = std::mem::take(&mut opened.accounts);
            let sealed = accounts.accounts_for_restore(memory_is_fresh).and_then(|current| {
                let (merged, summary) = data::accounts::merge_restored_accounts(&current, restored);
                opened.seal(&merged).map(|bytes| (bytes, summary))
            });
            match sealed {
                Ok((bytes, summary)) => {
                    overrides.replace.push((ACCOUNT_FILES[0].to_string(), bytes));
                    let outcome = restore_backup_archive_with(layout, zip_path, &overrides)?;
                    return Ok((
                        outcome,
                        AccountRestorePreview {
                            accounts: Some(summary),
                            accounts_held_back: false,
                        },
                    ));
                }
                Err(_) => true,
            }
        }
    };
    overrides.hold_back = ACCOUNT_FILES.iter().map(|n| n.to_string()).collect();
    let outcome = restore_backup_archive_with(layout, zip_path, &overrides)?;
    Ok((
        outcome,
        AccountRestorePreview {
            accounts: None,
            accounts_held_back: held_back,
        },
    ))
}

/// [`restore_backup_archive`] com [`RestoreOverrides`]. Entradas seguradas
/// (`hold_back`) vão para `held_back`, não para `skipped` (que é só o que a
/// allowlist recusa).
pub fn restore_backup_archive_with(
    layout: &BackupLayout,
    zip_path: &std::path::Path,
    overrides: &RestoreOverrides,
) -> Result<RestoreOutcome, String> {
    use std::io::Write;
    let file =
        std::fs::File::open(zip_path).map_err(|e| format!("Failed to open backup: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("Invalid backup zip: {e}"))?;

    let mut outcome = RestoreOutcome::default();

    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|e| format!("Failed to read the backup: {e}"))?;
        let name = entry.name().to_string();
        if entry.is_dir() || name.ends_with('/') || name.ends_with('\\') {
            continue;
        }
        if name == BACKUP_MANIFEST_NAME {
            continue;
        }

        let Some(target) = resolve_entry_target(layout, &name) else {
            outcome.skipped.push(name);
            continue;
        };
        if overrides.hold_back.iter().any(|held| same_entry(&name, held)) {
            outcome.held_back.push(name);
            continue;
        }
        let replacement = overrides
            .replace
            .iter()
            .find(|(replaced, _)| same_entry(&name, replaced))
            .map(|(_, bytes)| bytes.as_slice());

        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create {}: {e}", parent.display()))?;
        }

        let tmp = target.with_file_name(format!(
            "{}{TMP_SUFFIX}",
            target
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("restore")
        ));
        {
            let mut out = std::fs::File::create(&tmp)
                .map_err(|e| format!("Failed to write {}: {e}", tmp.display()))?;
            let written = match replacement {
                Some(bytes) => out.write_all(bytes).and_then(|_| out.sync_all()),
                None => std::io::copy(&mut entry, &mut out).map(|_| ()),
            };
            written.map_err(|e| format!("Failed to write {}: {e}", tmp.display()))?;
        }
        if let Err(e) = data::versions::atomic_replace(&tmp, &target) {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("Failed to restore {name}: {e}"));
        }

        outcome.restored.push(name);
    }

    Ok(outcome)
}

/// Stores que são construídas no startup e não têm recarga: se o arquivo delas
/// voltou do backup, a memória continua com o conteúdo antigo até reiniciar —
/// e a próxima gravação passaria por cima do que acabou de ser restaurado.
const RELOADLESS_FILES: &[&str] = &[
    "RAMSettings.ini",
    "RAMTheme.ini",
    "RAMThemePresets.json",
    "RAMScripts.json",
    "RAMAvatars.json",
    "RAMNotes.json",
    "RAMVersions.json",
];

// Motivos de reinício: **códigos**, não frases (e2e da PRO, 21/11/2026: as
// frases em português apareciam na tela em inglês). O relatório leva
// `código` ou `código:detalhe`, e a tela ([BackupsTab]) traduz; código que a
// tela não conhece aparece como veio.
/// `reload:<arquivo>`: o store daquele arquivo só relê no startup.
pub const RESTART_RELOAD: &str = "reload";
/// O `AccountData.json` restaurado é cifrado: abre com a chave daquele backup.
pub const RESTART_ACCOUNTS_ENCRYPTED: &str = "accounts-encrypted";
/// Texto puro restaurado com senha nesta sessão.
pub const RESTART_ACCOUNTS_PLAIN_WITH_PASSWORD: &str = "accounts-plain-with-password";
/// `accounts-reload-failed:<erro>`: reler o texto puro restaurado falhou.
pub const RESTART_ACCOUNTS_RELOAD_FAILED: &str = "accounts-reload-failed";
/// `accounts-inspect-failed:<erro>`: não deu para ver se o restaurado é cifrado.
pub const RESTART_ACCOUNTS_INSPECT_FAILED: &str = "accounts-inspect-failed";
/// O `AccountData.key` voltou do backup.
pub const RESTART_VAULT_KEY_RESTORED: &str = "vault-key-restored";

/// Um motivo de reinício no formato que a tela traduz.
pub fn restart_reason(code: &str, detail: Option<&str>) -> String {
    match detail {
        Some(detail) => format!("{code}:{detail}"),
        None => code.to_string(),
    }
}

/// A chave do vault (`AccountData.key`) voltou do backup?
///
/// Ela **exige** reinício, mesmo que o `AccountData.json` não tenha sido
/// restaurado: a chave desta sessão foi derivada da chave mestra que estava em
/// disco antes: se o arquivo agora guarda outra, a próxima gravação cifra o vault
/// com a chave antiga e no boot seguinte nada abre. Reiniciar é a única resposta
/// que não custa as contas do usuário.
pub fn restored_vault_key_requires_restart(restored: &[String]) -> bool {
    restored.iter().any(|name| name == "AccountData.key")
}

/// A restauração mexeu em algum arquivo que torna a **memória** velha?
///
/// Quando sim, a gravação é trancada **por padrão** e só o caminho que releu o
/// arquivo com sucesso destranca. A ordem inversa (destrancado por padrão, com
/// cada ramo lembrando de trancar) já falhou: o ramo em que `is_encrypted()`
/// **erra** (antivírus segurando o arquivo recém-substituído, permissão) só
/// empilhava aviso, e um launch depois disso regravava a lista de antes da
/// restauração — desfazendo-a em silêncio, com o arquivo ainda abrindo, então o
/// usuário só descobria pelas contas velhas. Agora um ramo novo nasce seguro.
pub fn restore_touches_accounts(restored: &[String]) -> bool {
    restored
        .iter()
        .any(|name| name == "AccountData.json" || name == "AccountData.key")
}

/// Depois da extração, a trava de gravação **continua**?
///
/// A trava é ligada **antes** de extrair, porque só dá para saber o que o zip
/// mexeu depois de ele ter mexido. Isso fecha a janela de quem **começa** a gravar
/// depois da substituição do arquivo. A de quem **já estava** gravando — um ciclo
/// de Auto Rejoin que passou pela checagem com a trava aberta e ainda estava no
/// fsync — só fecha porque `lock_writes_until_restart` espera essa gravação
/// terminar antes de voltar (ver lá). Sem essa espera, o `MoveFileExW` daquela
/// gravação caía por cima do vault recém-extraído. A trava só é solta por um
/// `load()` bem-sucedido.
///
/// `extraction_failed` mantém trancado **por não saber**: com a extração pela
/// metade, não há lista confiável de arquivos para consultar.
pub fn restore_keeps_writes_locked(extraction_failed: bool, restored: &[String]) -> bool {
    extraction_failed || restore_touches_accounts(restored)
}

/// Esta restauração pode **soltar** a trava de gravação?
///
/// `was_locked_before` é o que faltava: trancar antes de extrair obrigou a
/// destrancar quando o zip não mexeu em arquivo de conta, mas a trava **não sabe
/// de quem é**. Restaurar um backup com `AccountData.key`, não reiniciar, e depois
/// restaurar um que só tem `RAMSettings.ini` soltava a trava da primeira — com a
/// memória velha e o segredo da sessão anterior. O launch seguinte regravaria o
/// vault com o master antigo e o `.key` por cima do restaurado, matando justamente
/// o estado que a primeira restauração trouxe.
pub fn restore_may_release_lock(was_locked_before: bool, restored: &[String]) -> bool {
    !was_locked_before && !restore_touches_accounts(restored)
}

/// Motivos legíveis para reiniciar, a partir do que foi restaurado. As contas
/// ficam de fora: dependem da criptografia e são decididas em `restore_backup`.
pub fn restart_reasons_for(restored: &[String]) -> Vec<String> {
    RELOADLESS_FILES
        .iter()
        .filter(|name| restored.iter().any(|r| r == *name))
        .map(|name| restart_reason(RESTART_RELOAD, Some(name)))
        .collect()
}

// ---- contas dos backups em .txt (grátis) -------------------------------------------
//
// Criar e restaurar viraram PRO; quem já tinha backups não pode ficar com as
// próprias contas presas neles (pedido do dono, 21/11/2026). Este export lê
// **todos** os backups da pasta e escreve um `.txt` com um bloco por backup
// (cabeçalho `# Backup N: ...`) e, embaixo, as contas daquele backup como
// estão nele: `nome:senha:cookie`, uma por linha — a linha que o Import
// Accounts já lê (`parseImportLine` em `src/utils/cookies.ts`; as linhas que
// começam com `#` ele pula). Conta que está em vários backups aparece em cada
// bloco (decisão do dono: cada bloco é o conteúdo daquele backup).
//
// Só lê: nenhum backup, nenhuma senha guardada, nenhum arquivo da pasta de
// dados muda. Backup que não abre (senha de outra época, chave de outro PC,
// zip estragado) vira uma linha `#` dizendo por quê, e o resto sai.

/// Como cada backup saiu no `.txt` (a tela mostra o resumo).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BackupTxtStatus {
    /// As contas do backup estão no arquivo.
    Exported,
    /// O backup não tem contas (zip sem `AccountData.json`, ou lista vazia).
    NoAccounts,
    /// O `AccountData.json` não abre com a senha nem com a chave deste app.
    Locked,
    /// O zip não deu para ler.
    Damaged,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupTxtEntry {
    pub file_name: String,
    pub label: Option<String>,
    pub created_at: String,
    pub status: BackupTxtStatus,
    /// Linhas de conta que o backup deu (0 fora de `Exported`).
    pub accounts: usize,
}

#[derive(Debug, Clone)]
pub struct BackupAccountsTxt {
    pub text: String,
    pub accounts: usize,
    pub backups: Vec<BackupTxtEntry>,
}

/// A resposta do comando: `path` é `None` quando nenhum backup deu conta
/// nenhuma (nada é gravado).
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupAccountsExport {
    pub path: Option<String>,
    pub accounts: usize,
    pub backups: Vec<BackupTxtEntry>,
}

const TXT_NEWLINE: &str = "\r\n";

/// A linha de uma conta. Com cookie: `nome:senha:cookie` (senha vazia fica
/// `nome::cookie`, que o import lê como cookie sozinho). Sem cookie:
/// `nome:senha` — **sem** o `:` no fim, que o import poria dentro da senha.
/// Sem senha nem cookie, uma linha `#` (não há com que entrar).
pub fn backup_account_line(account: &data::accounts::Account) -> String {
    let name = account.username.trim();
    let password = account.password.as_str();
    let cookie = account.security_token.trim();
    if !cookie.is_empty() {
        format!("{name}:{password}:{cookie}")
    } else if !password.is_empty() && !name.is_empty() {
        format!("{name}:{password}")
    } else if name.is_empty() {
        format!("# UserID {}: no password or cookie saved", account.user_id)
    } else {
        format!("# {name}: no password or cookie saved")
    }
}

fn txt_backup_date(created_at: &str) -> String {
    chrono::DateTime::parse_from_rfc3339(created_at)
        .map(|d| d.with_timezone(&chrono::Utc).format("%Y-%m-%d %H:%M UTC").to_string())
        .unwrap_or_else(|_| created_at.to_string())
}

/// Lê as contas de **um** backup, sem gravar nada.
fn backup_accounts_of(
    store: &AccountStore,
    zip_path: &std::path::Path,
) -> Result<Vec<data::accounts::Account>, BackupTxtStatus> {
    let vault = match read_zip_entry(zip_path, ACCOUNT_FILES[0]) {
        Err(_) => return Err(BackupTxtStatus::Damaged),
        Ok(Some(bytes)) if !bytes.is_empty() => bytes,
        Ok(_) => return Err(BackupTxtStatus::NoAccounts),
    };
    let key = read_zip_entry(zip_path, ACCOUNT_FILES[1]).map_err(|_| BackupTxtStatus::Damaged)?;
    match store.open_backup_vault(&vault, key.as_deref()) {
        Some(opened) if opened.accounts.is_empty() => Err(BackupTxtStatus::NoAccounts),
        Some(opened) => Ok(opened.accounts),
        None => Err(BackupTxtStatus::Locked),
    }
}

/// O `.txt` com as contas de todos os backups de `dir` (mais recente primeiro,
/// a ordem da tela). Zip que nem o manifesto abre ainda é tentado: pode ter as
/// contas inteiras.
pub fn backup_accounts_txt_in(
    dir: &std::path::Path,
    store: &AccountStore,
    now: chrono::DateTime<chrono::Utc>,
) -> BackupAccountsTxt {
    let entries = list_backups_in(dir);
    let mut lines: Vec<String> = vec![
        format!(
            "# MultiAlt: accounts saved in your backups (exported {})",
            now.format("%Y-%m-%d %H:%M UTC")
        ),
        "# Anyone who has this file can log in to these accounts. Keep it private and delete it after importing.".into(),
        "# Each line is name:password:cookie. To bring the accounts back, paste the lines into Import Accounts; lines that start with # are skipped.".into(),
    ];
    let mut backups = Vec::with_capacity(entries.len());
    let mut total = 0usize;
    for (index, entry) in entries.iter().enumerate() {
        let date = txt_backup_date(&entry.created_at);
        let title = match entry.label.as_deref().filter(|l| !l.trim().is_empty()) {
            Some(label) => format!("{label} - {date} - {}", entry.file_name),
            None => format!("{date} - {}", entry.file_name),
        };
        lines.push(String::new());
        lines.push(format!("# Backup {}: {title}", index + 1));
        let (status, count) = match backup_accounts_of(store, &dir.join(&entry.file_name)) {
            Ok(accounts) => {
                let mut count = 0;
                for account in &accounts {
                    let line = backup_account_line(account);
                    if !line.starts_with('#') {
                        count += 1;
                    }
                    lines.push(line);
                }
                (BackupTxtStatus::Exported, count)
            }
            Err(status) => {
                let why = match status {
                    BackupTxtStatus::Locked => {
                        "# Could not be opened: it is locked with a password or key from another time or another PC."
                    }
                    BackupTxtStatus::Damaged => "# Could not be read: the file is damaged.",
                    _ => "# No accounts in this backup.",
                };
                lines.push(why.to_string());
                (status, 0)
            }
        };
        total += count;
        backups.push(BackupTxtEntry {
            file_name: entry.file_name.clone(),
            label: entry.label.clone(),
            created_at: entry.created_at.clone(),
            status,
            accounts: count,
        });
    }
    let mut text = lines.join(TXT_NEWLINE);
    text.push_str(TXT_NEWLINE);
    BackupAccountsTxt { text, accounts: total, backups }
}

/// Nome do `.txt`: o aviso vai no nome, para quem achar o arquivo na pasta.
fn backup_accounts_txt_file_name(now: chrono::DateTime<chrono::Local>) -> String {
    format!("MultiAlt-backup-accounts-unprotected-{}.txt", now.format("%Y%m%d-%H%M%S"))
}

// ---- comandos ----------------------------------------------------------------------------

fn runtime_backup_layout() -> BackupLayout {
    BackupLayout {
        data_dir: data::settings::get_runtime_data_dir(),
        versions_catalog: get_versions_catalog_path(),
    }
}

/// Criar e restaurar backups é PRO (apagar não): sem a licença valendo, o erro
/// `PRO_REQUIRED:backups` volta antes de qualquer arquivo ser tocado.
#[cfg(test)]
fn backups_unlocked() -> Result<(), String> {
    crate::license::require_pro(crate::license::ProFeature::Backups)
}

#[tauri::command]
fn list_backups() -> Result<Vec<BackupEntry>, String> {
    Ok(list_backups_in(&runtime_backup_layout().backups_dir()))
}

/// Build grátis: criar backup é PRO, e o código que monta o zip não vem nesta
/// build. O comando continua registrado e responde o mesmo `PRO_REQUIRED:backups`
/// de sempre, sem tocar em arquivo nenhum (a retenção também não roda).
#[tauri::command]
fn create_backup(label: Option<String>, app_version: Option<String>) -> Result<(), String> {
    let _ = (label, app_version);
    Err(crate::license::pro_required_error(crate::license::ProFeature::Backups))
}

/// Grátis nas duas builds (pedido do dono, 21/11/2026): o `.txt` com as contas
/// de todos os backups, para ninguém ficar com conta presa num backup que só a
/// PRO restaura. Com senha no app, só sai com ela. Grava em
/// `<pasta de dados>/exports/` e abre o Explorer no arquivo, como os outros
/// exports de conta: o app não tem diálogo de salvar, e mandar o texto para a
/// tela gravar poria todas as senhas e cookies no WebView (auditoria A-03).
#[tauri::command(async)]
fn export_backup_accounts_txt(
    state: tauri::State<'_, AccountStore>,
    password: Option<String>,
) -> Result<BackupAccountsExport, String> {
    data::accounts::confirm_app_password(&state, password.as_deref())?;
    let txt = backup_accounts_txt_in(&runtime_backup_layout().backups_dir(), &state, chrono::Utc::now());
    let path = if txt.accounts > 0 {
        Some(data::accounts::save_account_export(
            txt.text.as_bytes(),
            backup_accounts_txt_file_name(chrono::Local::now()),
        )?)
    } else {
        None
    };
    Ok(BackupAccountsExport { path, accounts: txt.accounts, backups: txt.backups })
}

#[tauri::command]
fn delete_backup(id: String) -> Result<bool, String> {
    delete_backup_in(&runtime_backup_layout().backups_dir(), &id)
}

#[tauri::command]
fn backups_info() -> Result<BackupsInfo, String> {
    let layout = runtime_backup_layout();
    let dir = layout.backups_dir();
    let (total_bytes, count) = backups_usage_in(&dir);
    Ok(BackupsInfo {
        dir: dir.to_string_lossy().into_owned(),
        portable: data::settings::exe_dir()
            .join(data::settings::PORTABLE_MARKER)
            .exists(),
        total_bytes,
        count,
    })
}

#[tauri::command]
fn open_backups_folder() -> Result<(), String> {
    let dir = runtime_backup_layout().backups_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create backups folder: {e}"))?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Could not open folder: {e}"))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = dir;
        Err("Available on Windows only".into())
    }
}

/// Build grátis: restaurar é PRO, e o código que extrai o zip por cima dos
/// dados não vem nesta build. Nenhum backup é lido, criado nem apagado. Não
/// devolve o tipo do relatório de propósito: nem o molde do JSON dele entra no exe.
#[tauri::command]
fn restore_backup(id: String, app_version: Option<String>) -> Result<(), String> {
    let _ = (id, app_version);
    Err(crate::license::pro_required_error(crate::license::ProFeature::Backups))
}

/// Build grátis: restaurar é PRO, então a conta da confirmação também.
#[tauri::command]
fn preview_backup_restore(id: String) -> Result<(), String> {
    let _ = id;
    Err(crate::license::pro_required_error(crate::license::ProFeature::Backups))
}

#[cfg(test)]
mod backups_tests {
    use super::*;
    use std::io::Write;
    use std::path::{Path, PathBuf};

    fn nanos() -> u128 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    }

    /// Pasta de dados isolada por teste — nada aqui toca `get_runtime_data_dir`,
    /// que é resolvida uma vez por processo (`OnceLock`) e não pode ser trocada.
    fn temp_layout(name: &str) -> BackupLayout {
        let root = std::env::temp_dir().join(format!("ram-backups-{name}-{}", nanos()));
        let data_dir = root.join("data");
        std::fs::create_dir_all(&data_dir).expect("temp data dir");
        BackupLayout {
            data_dir: data_dir.clone(),
            versions_catalog: data_dir.join(VERSIONS_CATALOG_NAME),
        }
    }

    fn seed_data(layout: &BackupLayout) {
        std::fs::write(layout.data_dir.join("AccountData.json"), b"[{\"UserID\":1}]").unwrap();
        std::fs::write(layout.data_dir.join("RAMSettings.ini"), b"[General]\nA=1\n").unwrap();
        std::fs::create_dir_all(layout.data_dir.join("RAMThemeFonts").join("sub")).unwrap();
        std::fs::write(
            layout.data_dir.join("RAMThemeFonts").join("sub").join("a.ttf"),
            b"font-bytes",
        )
        .unwrap();
        if let Some(parent) = layout.versions_catalog.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(&layout.versions_catalog, b"{\"installed\":[]}").unwrap();
    }

    fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        let file = std::fs::File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = zip::write::FileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (name, bytes) in entries {
            writer.start_file(*name, opts).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap();
    }

    fn at(iso: &str) -> chrono::DateTime<chrono::Utc> {
        chrono::DateTime::parse_from_rfc3339(iso)
            .unwrap()
            .with_timezone(&chrono::Utc)
    }

    // ---- saneamento do rótulo -----------------------------------------------------

    /// PRO (14/11/2026): sem a licença valendo, criar e restaurar recusam
    /// antes de tocar em qualquer arquivo — o backup fica onde está.
    #[test]
    fn without_pro_backups_are_neither_created_nor_restored() {
        crate::license::set_test_pro(Some(false));
        let expected = Err(crate::license::pro_required_error(crate::license::ProFeature::Backups));
        assert_eq!(backups_unlocked(), expected);
        crate::license::set_test_pro(None);
    }

    /// Apagar um backup não pede licença: quem tem o backup pode liberar o espaço.
    #[test]
    fn without_pro_a_backup_can_still_be_deleted() {
        crate::license::set_test_pro(Some(false));
        // Id inexistente: passa pela porta (nenhum PRO_REQUIRED) e devolve Ok(false).
        let result = delete_backup("backup-20260924-100000.zip".into());
        crate::license::set_test_pro(None);
        assert_ne!(result, Err(crate::license::pro_required_error(crate::license::ProFeature::Backups)));
    }

    /// Listar o que está na pasta não pede licença: a grátis mostra os
    /// backups que já existem, sem mexer neles.
    #[test]
    fn without_pro_the_existing_backups_are_still_listed() {
        crate::license::set_test_pro(Some(false));
        let layout = temp_layout("free-list");
        seed_data(&layout);
        let entry = create_backup_with_version_in(&layout, Some("mine"), false, chrono::Utc::now(), Some("1.0.0")).unwrap();
        let listed = list_backups_in(&layout.backups_dir());
        crate::license::set_test_pro(None);
        assert_eq!(listed.iter().map(|e| e.id.clone()).collect::<Vec<_>>(), vec![entry.id.clone()]);
        assert!(layout.backups_dir().join(&entry.file_name).is_file());
    }

    /// Build grátis (auditoria de 19/11/2026, A-06): criar e restaurar são
    /// moldes — recusam com `PRO_REQUIRED:backups` sem ler a pasta de dados, e
    /// nem recebem o `AppHandle` (o código de verdade só existe com o `pro`).
    #[test]
    fn the_free_build_only_carries_stubs_for_create_and_restore() {
        let refused = crate::license::pro_required_error(crate::license::ProFeature::Backups);
        for forced in [Some(true), Some(false), None] {
            crate::license::set_test_pro(forced);
            assert_eq!(create_backup(Some("mine".into()), None), Err(refused.clone()));
            assert_eq!(restore_backup("backup-20260924-100000".into(), None), Err(refused.clone()));
        }
        crate::license::set_test_pro(None);
    }

    #[test]
    fn the_label_is_sanitized_into_a_safe_file_name_fragment() {
        assert_eq!(sanitize_backup_label("antes do update"), Some("antes-do-update".into()));
        // Barras, `..` e caracteres de caminho nunca sobrevivem.
        assert_eq!(sanitize_backup_label("../../etc/passwd"), Some("etc-passwd".into()));
        assert_eq!(sanitize_backup_label(".."), None);
        assert_eq!(sanitize_backup_label("C:\\Windows\\System32"), Some("C-Windows-System32".into()));
        assert_eq!(sanitize_backup_label("a/b\\c"), Some("a-b-c".into()));
        // Só pontuação/espaço → nada aproveitável.
        assert_eq!(sanitize_backup_label("   "), None);
        assert_eq!(sanitize_backup_label(""), None);
        assert_eq!(sanitize_backup_label("///"), None);
        // Unicode é preservado (é nome de arquivo, não identificador).
        assert_eq!(sanitize_backup_label("cópia número 2"), Some("cópia-número-2".into()));
        assert_eq!(sanitize_backup_label("日本語"), Some("日本語".into()));
        // O rótulo de exibição mantém o texto digitado, mas sem controles e
        // com o mesmo teto de tamanho.
        assert_eq!(display_backup_label("com rótulo"), Some("com rótulo".into()));
        assert_eq!(display_backup_label("  a	b  "), Some("a b".into()));
        assert_eq!(display_backup_label(".."), None);
        assert_eq!(display_backup_label("  "), None);
        assert_eq!(
            display_backup_label(&"b".repeat(500)).unwrap().chars().count(),
            MAX_LABEL_CHARS
        );

        // Nome gigante é truncado.
        let huge = "a".repeat(500);
        let sanitized = sanitize_backup_label(&huge).unwrap();
        assert_eq!(sanitized.chars().count(), MAX_LABEL_CHARS);
        // Controles e caracteres proibidos em nome de arquivo no Windows somem.
        assert_eq!(sanitize_backup_label("a\0b\tc*?\"<>|d"), Some("a-b-c-d".into()));
    }

    #[test]
    fn the_file_name_carries_the_timestamp_and_the_sanitized_label() {
        let now = at("2026-09-24T18:05:09Z");
        assert_eq!(backup_file_name(now, None), "backup-20260924-180509.zip");
        assert_eq!(
            backup_file_name(now, Some("antes do update")),
            "backup-20260924-180509-antes-do-update.zip"
        );
    }

    // ---- criar / listar / restaurar ------------------------------------------------

    /// Visto no app do dono (03/10/2026): apagar o backup "avançado" fechava o
    /// app. O id era cortado por posição em bytes e o corte caía no meio do "ç"
    /// — pânico do Rust, app fechado. Rótulo acentuado vem de `sanitize_backup_label`,
    /// que aceita letras unicode de propósito.
    #[test]
    fn an_accented_label_resolves_lists_and_deletes_without_panicking() {
        let layout = temp_layout("accented");
        let dir = layout.backups_dir();
        std::fs::create_dir_all(&dir).unwrap();
        for id in [
            "backup-20260925-222516-avançado",
            "backup-20260925-222516-avançado.zip",
            "backup-20261004-015512-Versão-final",
            "backup-20260925-222516-ção",
            "ção",
        ] {
            let path = resolve_backup_path(&dir, id).expect(id);
            assert!(path.to_string_lossy().ends_with(".zip"), "{id}");
        }
        assert!(parse_backup_file_stem("backup-çççççççççç").is_none());

        let entry = create_backup_in(&layout, Some("avançado"), false, at("2026-09-25T22:25:16Z")).unwrap();
        assert_eq!(entry.id, "backup-20260925-222516-avançado");
        assert!(list_backups_in(&dir).iter().any(|e| e.id == entry.id));
        assert!(delete_backup_in(&dir, &entry.id).unwrap());
        assert!(list_backups_in(&dir).is_empty());
    }

    /// Pedido do dono (26/10/2026): a lista diz em que versão cada backup foi
    /// feito. A versão vem da tela (a mesma do título: "v2.4.0" na release,
    /// "v2.3.0-beta + test 41e0cba" no build de teste); `CARGO_PKG_VERSION`
    /// ficava sempre "2.0.0", porque a release grava o número só no
    /// tauri.conf.json.
    #[test]
    fn a_backup_remembers_the_app_version_it_was_made_with() {
        let layout = temp_layout("app-version");
        seed_data(&layout);
        let dir = layout.backups_dir();
        let entry = create_backup_with_version_in(
            &layout,
            Some("versao"),
            false,
            chrono::Utc::now(),
            Some("v2.3.0-beta + test 41e0cba"),
        )
        .unwrap();
        assert_eq!(entry.app_version.as_deref(), Some("v2.3.0-beta + test 41e0cba"));
        let listed = list_backups_in(&dir).into_iter().find(|e| e.id == entry.id).unwrap();
        assert_eq!(listed.app_version.as_deref(), Some("v2.3.0-beta + test 41e0cba"));

        // Sem versão conhecida, o backup não inventa uma.
        let unknown = create_backup_in(&layout, Some("sem"), false, chrono::Utc::now()).unwrap();
        assert_eq!(unknown.app_version, None);
    }

    #[test]
    fn the_version_shown_is_the_one_the_screen_sent_or_the_app_package_one() {
        assert_eq!(backup_app_version(Some(" v2.4.0 ".into()), "2.4.0"), "v2.4.0");
        assert_eq!(backup_app_version(Some("".into()), "2.4.0"), "v2.4.0");
        assert_eq!(backup_app_version(None, "2.4.0"), "v2.4.0");
    }

    #[test]
    fn a_backup_round_trips_through_create_list_and_restore() {
        let layout = temp_layout("roundtrip");
        seed_data(&layout);

        let entry = create_backup_in(&layout, Some("manual"), false, chrono::Utc::now())
            .expect("create_backup_in");
        assert!(entry.valid);
        assert_eq!(entry.label.as_deref(), Some("manual"));
        assert!(entry.size_bytes > 0);
        assert!(entry.files.iter().any(|f| f == "AccountData.json"));
        assert!(entry.files.iter().any(|f| f == "RAMVersions.json"));
        assert!(entry.files.iter().any(|f| f == "RAMThemeFonts/sub/a.ttf"));

        let listed = list_backups_in(&layout.backups_dir());
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, entry.id);
        assert_eq!(listed[0].files, entry.files);
        assert!(listed[0].valid);

        // O usuário apaga tudo...
        std::fs::remove_file(layout.data_dir.join("AccountData.json")).unwrap();
        std::fs::write(layout.data_dir.join("RAMSettings.ini"), b"estragado").unwrap();
        std::fs::remove_dir_all(layout.data_dir.join("RAMThemeFonts")).unwrap();
        std::fs::remove_file(&layout.versions_catalog).unwrap();

        // ...e restaura.
        let zip_path = resolve_backup_path(&layout.backups_dir(), &entry.id).unwrap();
        let outcome = restore_backup_archive(&layout, &zip_path).expect("restore");
        assert!(outcome.skipped.is_empty(), "{:?}", outcome.skipped);
        assert_eq!(outcome.restored.len(), entry.files.len());

        assert_eq!(
            std::fs::read(layout.data_dir.join("AccountData.json")).unwrap(),
            b"[{\"UserID\":1}]"
        );
        assert_eq!(
            std::fs::read(layout.data_dir.join("RAMSettings.ini")).unwrap(),
            b"[General]\nA=1\n"
        );
        assert_eq!(
            std::fs::read(layout.data_dir.join("RAMThemeFonts").join("sub").join("a.ttf")).unwrap(),
            b"font-bytes"
        );
        assert_eq!(
            std::fs::read(&layout.versions_catalog).unwrap(),
            b"{\"installed\":[]}"
        );
        // Nenhum arquivo temporário sobrou.
        let leftovers: Vec<_> = std::fs::read_dir(&layout.data_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.contains(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "{leftovers:?}");
    }

    /// Pedido do dono (03/10/2026): os favoritos — com os links dos servidores
    /// VIP — e os recentes moravam só no `localStorage` do WebView e ficavam fora
    /// do backup. Agora moram em `RAMGameLists.json`, e restaurar os traz de volta.
    #[test]
    fn restoring_a_backup_brings_the_favorites_and_their_vip_servers_back() {
        use crate::data::game_lists::{GameLists, GameListsStore, GAME_LISTS_FILE_NAME};

        let layout = temp_layout("game-lists");
        let store = GameListsStore::new(layout.data_dir.join(GAME_LISTS_FILE_NAME));
        let saved = GameLists {
            favorites: vec![serde_json::json!({
                "placeId": 606849621,
                "name": "Jailbreak",
                "iconUrl": null,
                "addedAt": 1,
                "vipServers": [{ "id": "v1", "name": "Squad", "link": "https://www.roblox.com/share?code=abc&type=Server" }],
            })],
            recent_games: vec![serde_json::json!({ "placeId": 189707, "name": "NDS", "iconUrl": null, "lastPlayed": 2 })],
            recent_jobs: vec![serde_json::json!({ "kind": "vip", "raw": "vip:123", "placeId": 606849621, "lastUsed": 3, "userIds": [7] })],
        };
        store.save(&saved, false).unwrap();

        let entry = create_backup_in(&layout, None, false, chrono::Utc::now()).unwrap();
        assert!(
            entry.files.iter().any(|f| f == GAME_LISTS_FILE_NAME),
            "the backup must carry the game lists: {:?}",
            entry.files
        );

        // O usuário apaga o VIP (exclusão explícita) e depois restaura.
        let mut without_vip = saved.clone();
        without_vip.favorites[0]["vipServers"] = serde_json::json!([]);
        store.save(&without_vip, true).unwrap();
        assert_eq!(store.load().unwrap().unwrap().vip_server_count(), 0);

        let zip_path = resolve_backup_path(&layout.backups_dir(), &entry.id).unwrap();
        let outcome = restore_backup_archive(&layout, &zip_path).unwrap();
        assert!(outcome.restored.iter().any(|f| f == GAME_LISTS_FILE_NAME));
        assert_eq!(store.load().unwrap(), Some(saved));

        // A store relê o disco a cada leitura: nada a reiniciar por causa dela.
        assert!(restart_reasons_for(&outcome.restored).is_empty());
        assert!(resolve_entry_target(&layout, GAME_LISTS_FILE_NAME).is_some());
    }

    /// Fork (03/12/2026): a soma do resumo do dia no Discord ficava fora do
    /// backup, e restaurar zerava o tempo de jogo do dia. Volta sem reiniciar:
    /// a restauração faz o laço do Discord esquecer a soma da memória e reler
    /// o arquivo (`forget_discord_stats_if_restored`, só na PRO).
    #[test]
    fn restoring_a_backup_brings_the_discord_daily_summary_back() {
        const STATS: &str = "RAMDiscordStats.json";
        let layout = temp_layout("discord-stats");
        let saved = r#"{"sinceMs":1,"accounts":{"7":{"secs":3600,"drops":2}},"games":{"606849621":3600}}"#;
        std::fs::write(layout.data_dir.join(STATS), saved).unwrap();

        let entry = create_backup_in(&layout, None, false, chrono::Utc::now()).unwrap();
        assert!(entry.files.iter().any(|f| f == STATS), "{:?}", entry.files);

        std::fs::write(layout.data_dir.join(STATS), "{}").unwrap();
        let zip_path = resolve_backup_path(&layout.backups_dir(), &entry.id).unwrap();
        let outcome = restore_backup_archive(&layout, &zip_path).unwrap();
        assert!(outcome.restored.iter().any(|f| f == STATS));
        assert_eq!(std::fs::read_to_string(layout.data_dir.join(STATS)).unwrap(), saved);
        assert!(restart_reasons_for(&outcome.restored).is_empty());
    }

    /// Presets de launch (ideia 13): entram no zip e voltam sem reiniciar (o
    /// store relê o disco a cada leitura).
    #[test]
    fn restoring_a_backup_brings_the_launch_presets_back_without_a_restart() {
        use crate::data::launch_presets::{LaunchPreset, LaunchPresetStore, LAUNCH_PRESETS_FILE_NAME};

        let layout = temp_layout("launch-presets");
        let store = LaunchPresetStore::new(layout.data_dir.join(LAUNCH_PRESETS_FILE_NAME));
        let saved = store
            .upsert(
                LaunchPreset {
                    name: "Farm".into(),
                    user_ids: vec![7, 8],
                    place_id: 920587237,
                    ..Default::default()
                },
                1,
            )
            .unwrap();

        let entry = create_backup_in(&layout, None, false, chrono::Utc::now()).unwrap();
        assert!(entry.files.iter().any(|f| f == LAUNCH_PRESETS_FILE_NAME), "{:?}", entry.files);

        assert!(store.delete(&saved.id).unwrap());
        let zip_path = resolve_backup_path(&layout.backups_dir(), &entry.id).unwrap();
        let outcome = restore_backup_archive(&layout, &zip_path).unwrap();
        assert!(outcome.restored.iter().any(|f| f == LAUNCH_PRESETS_FILE_NAME));
        assert_eq!(store.list().unwrap(), vec![saved]);
        assert!(restart_reasons_for(&outcome.restored).is_empty());
    }

    /// Histórico de sessões (ideia 6): entra no zip e volta sem reiniciar (o
    /// store lê o disco a cada consulta e grava por append).
    #[test]
    fn restoring_a_backup_brings_the_session_history_back_without_a_restart() {
        use crate::data::session_history::{
            HistoryEvent, HistoryEventKind, SessionHistoryStore, SESSION_HISTORY_FILE_NAME,
        };

        let layout = temp_layout("session-history");
        let store = SessionHistoryStore::new(layout.data_dir.join(SESSION_HISTORY_FILE_NAME));
        let now = chrono::Utc::now().timestamp_millis();
        let joined = HistoryEvent::new(now, 7, HistoryEventKind::Joined).at_place(Some(1), Some("job".into()));
        store.append(&[joined.clone()], now).unwrap();

        let entry = create_backup_in(&layout, None, false, chrono::Utc::now()).unwrap();
        assert!(entry.files.iter().any(|f| f == SESSION_HISTORY_FILE_NAME), "{:?}", entry.files);

        std::fs::remove_file(layout.data_dir.join(SESSION_HISTORY_FILE_NAME)).unwrap();
        let zip_path = resolve_backup_path(&layout.backups_dir(), &entry.id).unwrap();
        let outcome = restore_backup_archive(&layout, &zip_path).unwrap();
        assert!(outcome.restored.iter().any(|f| f == SESSION_HISTORY_FILE_NAME));
        assert_eq!(store.read_all(), vec![joined]);
        assert!(restart_reasons_for(&outcome.restored).is_empty());
    }

    #[test]
    fn the_catalog_is_backed_up_and_restored_even_outside_the_data_dir() {
        let mut layout = temp_layout("catalog-outside");
        let elsewhere = layout.data_dir.parent().unwrap().join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        layout.versions_catalog = elsewhere.join(VERSIONS_CATALOG_NAME);
        seed_data(&layout);

        let entry =
            create_backup_in(&layout, None, false, chrono::Utc::now()).expect("create_backup_in");
        assert!(entry.files.iter().any(|f| f == "RAMVersions.json"));

        std::fs::remove_file(&layout.versions_catalog).unwrap();
        let zip_path = resolve_backup_path(&layout.backups_dir(), &entry.id).unwrap();
        restore_backup_archive(&layout, &zip_path).expect("restore");

        assert!(layout.versions_catalog.exists());
        assert!(!layout.data_dir.join(VERSIONS_CATALOG_NAME).exists());
    }

    #[test]
    fn creating_two_backups_in_the_same_second_never_overwrites_the_first() {
        let layout = temp_layout("same-second");
        seed_data(&layout);
        let now = at("2026-09-24T18:05:09Z");

        let first = create_backup_in(&layout, None, true, now).unwrap();
        let second = create_backup_in(&layout, None, true, now).unwrap();

        assert_ne!(first.id, second.id);
        assert_eq!(list_backups_in(&layout.backups_dir()).len(), 2);
    }

    #[test]
    fn listing_puts_the_newest_backup_first() {
        let layout = temp_layout("order");
        seed_data(&layout);
        create_backup_in(&layout, None, true, at("2026-01-01T00:00:00Z")).unwrap();
        create_backup_in(&layout, Some("meio"), false, at("2026-06-01T00:00:00Z")).unwrap();
        create_backup_in(&layout, None, true, at("2026-09-01T00:00:00Z")).unwrap();

        let listed = list_backups_in(&layout.backups_dir());
        let dates: Vec<&str> = listed.iter().map(|e| e.created_at.as_str()).collect();
        let mut sorted = dates.clone();
        sorted.sort();
        sorted.reverse();
        assert_eq!(dates, sorted, "mais recente primeiro");
        assert!(listed[0].created_at.starts_with("2026-09-01"));
    }

    #[test]
    fn an_empty_data_dir_still_produces_a_readable_backup() {
        let layout = temp_layout("empty");
        let entry = create_backup_in(&layout, None, true, chrono::Utc::now()).unwrap();
        assert!(entry.valid);
        assert!(entry.files.is_empty());
        assert_eq!(list_backups_in(&layout.backups_dir()).len(), 1);
    }

    // ---- manifesto -----------------------------------------------------------------

    #[test]
    fn the_manifest_is_readable_and_lists_every_file_with_its_size() {
        let layout = temp_layout("manifest");
        seed_data(&layout);
        let entry = create_backup_in(&layout, Some("com rótulo"), false, at("2026-09-24T18:05:09Z"))
            .unwrap();

        let zip_path = resolve_backup_path(&layout.backups_dir(), &entry.id).unwrap();
        let manifest = read_manifest_from(&zip_path).expect("manifest");

        assert_eq!(manifest.format, BACKUP_FORMAT);
        // O manifesto guarda o rótulo como o usuário digitou; o nome do arquivo
        // usa a versão saneada.
        assert_eq!(manifest.label.as_deref(), Some("com rótulo"));
        assert_eq!(entry.file_name, "backup-20260924-180509-com-rótulo.zip");
        assert_eq!(entry.label.as_deref(), Some("com rótulo"));
        assert!(!manifest.automatic);
        assert_eq!(manifest.created_at.format("%Y%m%d-%H%M%S").to_string(), "20260924-180509");

        let account = manifest
            .files
            .iter()
            .find(|f| f.name == "AccountData.json")
            .expect("AccountData.json no manifesto");
        assert_eq!(account.size_bytes, b"[{\"UserID\":1}]".len() as u64);
        assert!(manifest.files.iter().any(|f| f.name == "RAMThemeFonts/sub/a.ttf"));
        // O manifesto não se lista a si mesmo.
        assert!(!manifest.files.iter().any(|f| f.name == BACKUP_MANIFEST_NAME));
    }

    // ---- zip-slip ------------------------------------------------------------------

    #[test]
    fn resolve_entry_target_only_accepts_the_known_data_files() {
        let layout = temp_layout("resolve");

        assert_eq!(
            resolve_entry_target(&layout, "AccountData.json"),
            Some(layout.data_dir.join("AccountData.json"))
        );
        assert_eq!(
            resolve_entry_target(&layout, "RAMThemeFonts/sub/a.ttf"),
            Some(layout.data_dir.join("RAMThemeFonts").join("sub").join("a.ttf"))
        );
        assert_eq!(
            resolve_entry_target(&layout, "RAMVersions.json"),
            Some(layout.versions_catalog.clone())
        );

        for hostile in [
            "../evil.json",
            "..\\evil.json",
            "../../AccountData.json",
            "RAMThemeFonts/../../evil.ttf",
            "RAMThemeFonts/./a.ttf",
            "/etc/passwd",
            "/AccountData.json",
            "\\AccountData.json",
            "C:/Windows/System32/evil.dll",
            "C:\\Windows\\evil.dll",
            "RAMThemeFonts",
            "AccountData.json/extra",
            "qualquer-outro.json",
            "backup-manifest.json",
            "",
            ".",
            "..",
        ] {
            assert_eq!(resolve_entry_target(&layout, hostile), None, "{hostile:?}");
        }
    }

    #[test]
    fn restoring_a_zip_slip_archive_writes_nothing_outside_the_data_dir() {
        let layout = temp_layout("zip-slip");
        std::fs::create_dir_all(&layout.data_dir).unwrap();
        let outside = layout.data_dir.parent().unwrap().join("pwned.txt");
        let zip_path = layout.backups_dir().join("backup-20260101-000000-slip.zip");
        write_zip(
            &zip_path,
            &[
                ("../pwned.txt", b"owned"),
                ("..\\pwned.txt", b"owned"),
                ("RAMThemeFonts/../../pwned.txt", b"owned"),
                ("AccountData.json", b"[]"),
            ],
        );

        let outcome = restore_backup_archive(&layout, &zip_path).expect("restore");

        assert!(!outside.exists(), "zip-slip escapou para {}", outside.display());
        assert_eq!(outcome.restored, vec!["AccountData.json".to_string()]);
        assert_eq!(outcome.skipped.len(), 3, "{:?}", outcome.skipped);
        assert_eq!(std::fs::read(layout.data_dir.join("AccountData.json")).unwrap(), b"[]");
    }

    #[test]
    fn a_backup_id_can_never_point_outside_the_backups_folder() {
        let dir = std::env::temp_dir().join(format!("ram-backups-id-{}", nanos()));
        std::fs::create_dir_all(&dir).unwrap();

        for hostile in [
            "../AccountData",
            "..\\AccountData",
            "..",
            ".",
            "",
            "   ",
            "sub/backup-20260101-000000",
            "C:/Windows/System32/config",
            "backup\0null",
        ] {
            assert!(resolve_backup_path(&dir, hostile).is_err(), "{hostile:?}");
        }

        let ok = resolve_backup_path(&dir, "backup-20260101-000000-teste").unwrap();
        assert_eq!(ok, dir.join("backup-20260101-000000-teste.zip"));
        // O `.zip` do id também é aceito (a UI pode mandar o fileName).
        assert_eq!(
            resolve_backup_path(&dir, "backup-20260101-000000-teste.zip").unwrap(),
            ok
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    // ---- zip corrompido -------------------------------------------------------------

    #[test]
    fn a_corrupt_zip_is_listed_as_invalid_instead_of_disappearing() {
        let layout = temp_layout("corrupt");
        seed_data(&layout);
        create_backup_in(&layout, None, true, at("2026-01-01T00:00:00Z")).unwrap();

        let broken = layout.backups_dir().join("backup-20260202-101112-quebrado.zip");
        std::fs::write(&broken, b"isso nao e um zip").unwrap();
        // Zip válido, mas sem o manifesto do app.
        let no_manifest = layout.backups_dir().join("backup-20260303-101112.zip");
        write_zip(&no_manifest, &[("AccountData.json", b"[]")]);

        let listed = list_backups_in(&layout.backups_dir());
        assert_eq!(listed.len(), 3, "o inválido continua visível");

        let bad = listed.iter().find(|e| e.id == "backup-20260202-101112-quebrado").unwrap();
        assert!(!bad.valid);
        assert!(bad.size_bytes > 0);
        assert!(bad.files.is_empty());
        // Data e rótulo saem do nome do arquivo, já que o manifesto não abriu.
        assert!(bad.created_at.starts_with("2026-02-02T10:11:12"));
        assert_eq!(bad.label.as_deref(), Some("quebrado"));

        let missing_manifest = listed.iter().find(|e| e.id == "backup-20260303-101112").unwrap();
        assert!(!missing_manifest.valid);

        // Restaurar um zip sem manifesto é recusado antes de escrever qualquer coisa.
        assert!(restore_backup_archive(&layout, &broken).is_err());
    }

    #[test]
    fn deleting_removes_only_the_requested_backup() {
        let layout = temp_layout("delete");
        seed_data(&layout);
        let keep = create_backup_in(&layout, Some("fica"), false, at("2026-01-01T00:00:00Z")).unwrap();
        let drop = create_backup_in(&layout, Some("sai"), false, at("2026-02-01T00:00:00Z")).unwrap();

        assert!(delete_backup_in(&layout.backups_dir(), &drop.id).unwrap());
        assert!(!delete_backup_in(&layout.backups_dir(), &drop.id).unwrap());

        let listed = list_backups_in(&layout.backups_dir());
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, keep.id);
    }

    // ---- retenção --------------------------------------------------------------------

    #[test]
    fn retention_deletes_only_automatic_backups_and_keeps_the_newest_ones() {
        let layout = temp_layout("retention");
        seed_data(&layout);

        let mut automatic = Vec::new();
        for day in 1..=5 {
            let entry = create_backup_in(
                &layout,
                Some("antes-da-restauracao"),
                true,
                at(&format!("2026-01-0{day}T00:00:00Z")),
            )
            .unwrap();
            automatic.push(entry.id);
        }
        let manual =
            create_backup_in(&layout, Some("meu backup"), false, at("2026-01-02T12:00:00Z"))
                .unwrap();
        let manual_no_label =
            create_backup_in(&layout, None, false, at("2026-01-03T12:00:00Z")).unwrap();
        // Zip ilegível: sem manifesto não dá para afirmar que é automático → fica.
        let unknown = layout.backups_dir().join("backup-20250101-000000-misterio.zip");
        std::fs::write(&unknown, b"nao e zip").unwrap();

        let removed = prune_automatic_backups(&layout.backups_dir(), 2);

        assert_eq!(removed.len(), 3);
        for id in &automatic[..3] {
            assert!(removed.contains(id), "{id} deveria ter sido apagado");
        }
        let remaining: Vec<String> = list_backups_in(&layout.backups_dir())
            .into_iter()
            .map(|e| e.id)
            .collect();
        assert!(remaining.contains(&manual.id), "backup do usuário nunca é apagado");
        assert!(remaining.contains(&manual_no_label.id));
        assert!(remaining.iter().any(|id| id == "backup-20250101-000000-misterio"));
        assert!(remaining.contains(&automatic[3]));
        assert!(remaining.contains(&automatic[4]));
        assert_eq!(remaining.len(), 5);
    }

    #[test]
    fn retention_does_nothing_when_there_is_room_left() {
        let layout = temp_layout("retention-room");
        seed_data(&layout);
        create_backup_in(&layout, None, true, at("2026-01-01T00:00:00Z")).unwrap();
        create_backup_in(&layout, None, true, at("2026-01-02T00:00:00Z")).unwrap();

        assert!(prune_automatic_backups(&layout.backups_dir(), MAX_AUTOMATIC_BACKUPS).is_empty());
        assert_eq!(list_backups_in(&layout.backups_dir()).len(), 2);
    }

    // ---- uso em disco ------------------------------------------------------------------

    #[test]
    fn the_usage_summary_counts_every_backup_file() {
        let layout = temp_layout("usage");
        seed_data(&layout);
        assert_eq!(backups_usage_in(&layout.backups_dir()), (0, 0));

        create_backup_in(&layout, None, true, at("2026-01-01T00:00:00Z")).unwrap();
        create_backup_in(&layout, None, true, at("2026-01-02T00:00:00Z")).unwrap();
        let (bytes, count) = backups_usage_in(&layout.backups_dir());
        assert_eq!(count, 2);
        assert!(bytes > 0);
    }

    // ---- relatório de restauração --------------------------------------------------------

    /// Restaurar a chave do vault **sempre** exige reinício, com ou sem o
    /// `AccountData.json` no mesmo zip: a chave desta sessão é a de antes, e
    /// gravar com ela por cima de um `.key` diferente deixaria o vault sem abrir
    /// no próximo boot.
    #[test]
    fn restoring_the_vault_key_always_requires_a_restart() {
        assert!(restored_vault_key_requires_restart(&[
            "AccountData.key".to_string()
        ]));
        assert!(restored_vault_key_requires_restart(&[
            "AccountData.json".to_string(),
            "AccountData.key".to_string(),
        ]));
        // Sem a chave no zip, esta regra não se aplica.
        assert!(!restored_vault_key_requires_restart(&[
            "AccountData.json".to_string()
        ]));
        assert!(!restored_vault_key_requires_restart(&[]));
    }

    /// **Quebra 2.** Trancar a gravação passou a ser o **default** de qualquer
    /// restauração que mexa em arquivo de conta, porque a ordem inversa já falhou:
    /// o ramo em que `is_encrypted()` **erra** só empilhava aviso, e um launch
    /// depois disso regravava a lista de antes da restauração — desfazendo-a em
    /// silêncio, com o arquivo ainda abrindo. Agora ramo novo nasce seguro.
    #[test]
    fn any_restore_touching_the_account_files_counts_as_stale_memory() {
        assert!(restore_touches_accounts(&["AccountData.json".to_string()]));
        assert!(restore_touches_accounts(&["AccountData.key".to_string()]));
        assert!(restore_touches_accounts(&[
            "RAMSettings.ini".to_string(),
            "AccountData.key".to_string(),
        ]));
        // O que não é arquivo de conta não torna a memória de contas velha.
        assert!(!restore_touches_accounts(&["RAMSettings.ini".to_string()]));
        assert!(!restore_touches_accounts(&[
            "RAMThemeFonts/sub/a.ttf".to_string()
        ]));
        assert!(!restore_touches_accounts(&[]));

        // E tem que cobrir **tudo** que o vault usa: se um arquivo novo entrar no
        // par vault+chave, ele entra aqui também.
        for name in ["AccountData.json", "AccountData.key"] {
            assert!(
                data::settings::DATA_FILES.contains(&name),
                "{name} saiu do conjunto de backup"
            );
            assert!(restore_touches_accounts(&[name.to_string()]));
        }
    }

    /// **N4.** A trava é ligada **antes** da extração, porque só depois de extrair
    /// se sabe o que o zip mexeu — e nesse intervalo um ciclo de Auto Rejoin
    /// gravaria com o segredo antigo. Isto trava a regra de quando ela **continua**
    /// ligada depois, e o caso que importa é o primeiro: extração pela metade
    /// mantém trancado **por não saber**.
    /// **Fail-open que a inversão "trancar antes de extrair" criou.** O `else` que
    /// destranca quando o zip não mexeu em arquivo de conta não sabia **de quem
    /// era** a trava.
    ///
    /// Sequência real: restaura um backup com `AccountData.key` → trancado,
    /// "reinicie"; o dono **não** reinicia; restaura outro backup que só tem
    /// `RAMSettings.ini` → destrancava, com a memória velha e o segredo da sessão
    /// anterior. Um launch depois regrava o vault com o master antigo e o
    /// `refresh_key_file` regrava o `.key` por cima do restaurado: o estado
    /// restaurado morre. É exatamente o que o latch existe para impedir.
    #[test]
    fn a_restore_never_releases_a_lock_that_was_already_there() {
        // Nada trancado antes e nenhum arquivo de conta no zip: pode destrancar —
        // senão quem restaurou só o tema ficaria somente-leitura à toa.
        assert!(restore_may_release_lock(
            false,
            &["RAMSettings.ini".to_string()]
        ));
        assert!(restore_may_release_lock(false, &[]));

        // **Já estava trancado**: a trava é de outra restauração, e destrancá-la
        // aqui mata o estado restaurado por ela.
        assert!(!restore_may_release_lock(
            true,
            &["RAMSettings.ini".to_string()]
        ));
        assert!(!restore_may_release_lock(true, &[]));

        // E o zip que mexe em arquivo de conta nunca destranca, tenha ou não
        // trava anterior.
        for was_locked in [false, true] {
            assert!(!restore_may_release_lock(
                was_locked,
                &["AccountData.json".to_string()]
            ));
            assert!(!restore_may_release_lock(
                was_locked,
                &["AccountData.key".to_string()]
            ));
        }
    }

    #[test]
    fn a_failed_extraction_keeps_writes_locked_even_with_nothing_listed() {
        assert!(restore_keeps_writes_locked(true, &[]));
        assert!(restore_keeps_writes_locked(
            true,
            &["RAMSettings.ini".to_string()]
        ));

        // Extração ok e arquivo de conta mexido: continua trancado.
        assert!(restore_keeps_writes_locked(
            false,
            &["AccountData.json".to_string()]
        ));
        assert!(restore_keeps_writes_locked(
            false,
            &["AccountData.key".to_string()]
        ));

        // Extração ok e nenhum arquivo de conta: solta, senão quem restaurou só o
        // tema ficaria com as contas somente-leitura pedindo reinício.
        assert!(!restore_keeps_writes_locked(
            false,
            &["RAMSettings.ini".to_string(), "RAMTheme.ini".to_string()]
        ));
        assert!(!restore_keeps_writes_locked(false, &[]));
    }

    /// **O guardião de verdade do `.key` no backup.** O teste acima trava a
    /// função; este trava o comportamento: um vault cifrado de verdade, com a
    /// chave dele, tem que **sair no zip** e **voltar abrindo** depois de um
    /// "reinício" (store novo). Sem a chave no zip isso é perda total, e uma
    /// asserção sobre a constante `DATA_FILES` não pegaria — ela travaria a
    /// constante e mais nada.
    #[test]
    fn a_backup_carries_the_vault_key_and_the_restored_pair_opens_again() {
        let layout = temp_layout("vault-roundtrip");
        seed_data(&layout);

        // Um vault cifrado real, criado pelo próprio AccountStore.
        let vault_path = layout.data_dir.join("AccountData.json");
        let key_path = layout.data_dir.join("AccountData.key");
        {
            let store = crate::data::accounts::AccountStore::new(vault_path.clone());
            store.load().expect("abrir vault novo");
            store
                .add(crate::data::accounts::Account::new(
                    "cookie".to_string(),
                    "NoBackup".to_string(),
                    4242,
                ))
                .expect("adicionar conta");
        }
        assert!(key_path.exists(), "o vault tinha que ter criado o .key");
        assert!(crate::data::crypto::is_encrypted(
            &std::fs::read(&vault_path).unwrap()
        ));

        let entry =
            create_backup_in(&layout, Some("com-chave"), false, at("2026-02-01T00:00:00Z"))
                .expect("criar backup");

        // 1. O zip leva os dois arquivos.
        assert!(
            entry.files.iter().any(|f| f == "AccountData.json"),
            "o zip não levou o vault"
        );
        assert!(
            entry.files.iter().any(|f| f == "AccountData.key"),
            "o zip não levou a chave — vault cifrado sem a chave dele não restaura"
        );

        // 2. Desastre: os dois arquivos somem.
        std::fs::remove_file(&vault_path).unwrap();
        std::fs::remove_file(&key_path).unwrap();

        let archive = resolve_backup_path(&layout.backups_dir(), &entry.id).unwrap();
        let outcome = restore_backup_archive(&layout, &archive).expect("restaurar");
        assert!(outcome.restored.iter().any(|n| n == "AccountData.json"));
        assert!(outcome.restored.iter().any(|n| n == "AccountData.key"));

        // 3. Depois do "reinício", o par restaurado abre e a conta está lá.
        let reopened = crate::data::accounts::AccountStore::new(vault_path.clone());
        reopened
            .load()
            .expect("o par vault+chave restaurado tem que abrir");
        assert!(!reopened.needs_password().unwrap());
        // `seed_data` deixa um `AccountData.json` em texto puro, então o store
        // migrou aquela conta antes de receber a nossa: as duas têm que voltar.
        let ids: Vec<i64> = reopened
            .get_all()
            .unwrap()
            .iter()
            .map(|a| a.user_id)
            .collect();
        assert!(ids.contains(&4242), "a conta gravada sumiu: {ids:?}");
        assert!(ids.contains(&1), "a conta migrada sumiu: {ids:?}");
    }

    // ---- senha guardada nunca se perde na restauração (e2e da PRO, 21/11/2026) ----
    //
    // Restaurar o backup de 28/10 numa cópia dos dados voltou 13 contas para a
    // senha de outubro e tirou uma conta cuja senha acabara de ser trocada no
    // Roblox. O backup de segurança guardava tudo, mas a confirmação não dizia
    // nada, e para conta criada pelo app (sem e-mail) a senha antiga não volta.

    fn account_with(user_id: i64, name: &str, password: &str) -> crate::data::accounts::Account {
        let mut a = crate::data::accounts::Account::new(format!("cookie-{user_id}"), name.to_string(), user_id);
        a.replace_password(password);
        a
    }

    fn by_id(store: &AccountStore, user_id: i64) -> crate::data::accounts::Account {
        store
            .get_all()
            .unwrap()
            .into_iter()
            .find(|a| a.user_id == user_id)
            .unwrap_or_else(|| panic!("a conta {user_id} sumiu"))
    }

    /// O backup é de antes; depois dele uma senha mudou no Roblox, um apelido
    /// mudou e uma conta nova entrou. Restaurar traz o apelido de volta, mas a
    /// senha de agora continua a guardada (a do backup vai para o histórico) e
    /// a conta nova fica. O arquivo restaurado abre depois do "reinício".
    #[test]
    fn restoring_an_older_backup_keeps_the_current_saved_passwords_and_accounts() {
        let layout = temp_layout("keep-passwords");
        let vault_path = layout.data_dir.join("AccountData.json");
        let store = AccountStore::new(vault_path.clone());
        store.load().unwrap();
        let mut alpha = account_with(1, "Alpha", "october-1");
        alpha.alias = "Main".into();
        store.add(alpha).unwrap();
        store.add(account_with(2, "Beta", "same-2")).unwrap();
        let entry = create_backup_in(&layout, Some("old"), false, at("2026-10-28T00:00:00Z")).unwrap();

        store.update_with(1, |a| { a.replace_password("november-1"); a.alias = "Renamed".into(); }).unwrap();
        store.add(account_with(3, "Gamma", "gamma-3")).unwrap();

        let archive = resolve_backup_path(&layout.backups_dir(), &entry.id).unwrap();
        let preview = preview_account_restore(&store, &archive, true).unwrap();
        let expected = data::accounts::AccountRestoreSummary {
            passwords_kept: 1,
            accounts_kept: 1,
            accounts_back: 0,
        };
        assert_eq!(preview, AccountRestorePreview { accounts: Some(expected), accounts_held_back: false });

        let plan = plan_account_restore(&store, &archive).unwrap();
        store.lock_writes_until_restart("test");
        let (outcome, report) =
            restore_backup_archive_keeping_passwords(&layout, &archive, &store, plan, true).unwrap();
        assert_eq!(report.accounts, Some(expected));
        assert!(outcome.restored.iter().any(|n| n == "AccountData.json"));
        assert!(outcome.held_back.is_empty());
        drop(store);

        let reopened = AccountStore::new(vault_path);
        reopened.load().expect("o vault restaurado tem que abrir");
        let alpha = by_id(&reopened, 1);
        assert_eq!(alpha.password, "november-1", "a senha de agora foi trocada pela do backup");
        assert_eq!(alpha.password_history, vec!["october-1".to_string()]);
        assert_eq!(alpha.alias, "Main", "o resto da conta volta do backup");
        assert_eq!(by_id(&reopened, 2).password, "same-2");
        assert_eq!(by_id(&reopened, 3).password, "gamma-3", "a conta criada depois do backup sumiu");
    }

    /// Conta que só existe no backup volta; o `.key` do zip é o que fica em
    /// disco, e o vault com as credenciais de agora é cifrado com ele (aqui o
    /// backup é de **outra** instalação, com outra chave mestra).
    #[test]
    fn a_backup_with_another_key_comes_back_with_the_current_passwords_and_opens() {
        let source = temp_layout("other-key-source");
        let entry = {
            let store = AccountStore::new(source.data_dir.join("AccountData.json"));
            store.load().unwrap();
            store.add(account_with(1, "Alpha", "old-1")).unwrap();
            store.add(account_with(9, "Gone", "gone-9")).unwrap();
            create_backup_in(&source, Some("other"), false, at("2026-10-28T00:00:00Z")).unwrap()
        };
        let source_zip = resolve_backup_path(&source.backups_dir(), &entry.id).unwrap();

        let layout = temp_layout("other-key-target");
        let vault_path = layout.data_dir.join("AccountData.json");
        let store = AccountStore::new(vault_path.clone());
        store.load().unwrap();
        store.add(account_with(1, "Alpha", "new-1")).unwrap();
        let archive = layout.backups_dir().join("backup-20261028-000000-other.zip");
        std::fs::create_dir_all(layout.backups_dir()).unwrap();
        std::fs::copy(&source_zip, &archive).unwrap();

        let plan = plan_account_restore(&store, &archive).unwrap();
        store.lock_writes_until_restart("test");
        let (outcome, report) =
            restore_backup_archive_keeping_passwords(&layout, &archive, &store, plan, true).unwrap();
        assert!(outcome.restored.iter().any(|n| n == "AccountData.key"));
        assert_eq!(
            report.accounts,
            Some(data::accounts::AccountRestoreSummary { passwords_kept: 1, accounts_kept: 0, accounts_back: 1 })
        );
        drop(store);

        let reopened = AccountStore::new(vault_path);
        reopened.load().expect("o par restaurado tem que abrir com a chave do backup");
        assert_eq!(by_id(&reopened, 1).password, "new-1");
        assert_eq!(by_id(&reopened, 1).password_history, vec!["old-1".to_string()]);
        assert_eq!(by_id(&reopened, 9).password, "gone-9");
    }

    /// Vault do backup que nenhum segredo daqui abre (senha de outra época):
    /// sem lê-lo não dá para saber que senha ele trocaria, então as contas (e a
    /// chave) ficam como estão, byte a byte; o resto do backup volta.
    #[test]
    fn a_backup_whose_accounts_do_not_open_leaves_the_current_accounts_untouched() {
        let layout = temp_layout("held-back");
        let vault_path = layout.data_dir.join("AccountData.json");
        let key_path = layout.data_dir.join("AccountData.key");
        let store = AccountStore::new(vault_path.clone());
        store.load().unwrap();
        store.add(account_with(1, "Alpha", "now-1")).unwrap();
        let vault_before = std::fs::read(&vault_path).unwrap();
        let key_before = std::fs::read(&key_path).unwrap();

        let locked = crate::data::crypto::encrypt(
            "[{\"UserID\":1,\"Password\":\"then-1\"}]",
            &crate::data::crypto::hash_password("a password from another time"),
        )
        .unwrap();
        let archive = layout.backups_dir().join("backup-20261028-000000-locked.zip");
        write_zip(
            &archive,
            &[
                ("AccountData.json", &locked),
                ("AccountData.key", b"{\"version\":1}"),
                ("RAMSettings.ini", b"[General]\nA=2\n"),
            ],
        );

        assert_eq!(
            preview_account_restore(&store, &archive, true).unwrap(),
            AccountRestorePreview { accounts: None, accounts_held_back: true }
        );
        let plan = plan_account_restore(&store, &archive).unwrap();
        store.lock_writes_until_restart("test");
        let (outcome, report) =
            restore_backup_archive_keeping_passwords(&layout, &archive, &store, plan, true).unwrap();
        assert!(report.accounts_held_back);
        assert_eq!(outcome.restored, vec!["RAMSettings.ini".to_string()]);
        assert_eq!(outcome.held_back, vec!["AccountData.json".to_string(), "AccountData.key".to_string()]);
        assert_eq!(std::fs::read(&vault_path).unwrap(), vault_before);
        assert_eq!(std::fs::read(&key_path).unwrap(), key_before);
        assert!(!restore_touches_accounts(&outcome.restored), "nada de conta mudou: a trava pode sair");
    }

    /// Com outra restauração esperando reinício, a memória é velha: as contas de
    /// agora são as do arquivo em disco (o que o backup de segurança guarda).
    #[test]
    fn with_stale_memory_the_current_accounts_come_from_the_file() {
        let layout = temp_layout("stale-memory");
        let vault_path = layout.data_dir.join("AccountData.json");
        {
            let store = AccountStore::new(vault_path.clone());
            store.load().unwrap();
            store.add(account_with(5, "OnDisk", "disk-5")).unwrap();
        }
        // Um store que ainda não leu o arquivo faz o papel da memória velha.
        let stale = AccountStore::new(vault_path);
        assert!(stale.get_all().unwrap().is_empty());
        let current = stale.accounts_for_restore(false).unwrap();
        assert_eq!(current.iter().map(|a| a.password.as_str()).collect::<Vec<_>>(), vec!["disk-5"]);
        // Memória vazia (cofre ainda não aberto) também não vale como "nenhuma conta".
        let current = stale.accounts_for_restore(true).unwrap();
        assert_eq!(current.iter().map(|a| a.password.as_str()).collect::<Vec<_>>(), vec!["disk-5"]);
    }

    #[test]
    fn the_restart_report_is_honest_about_what_could_not_be_reloaded() {
        let restored = vec![
            "AccountData.json".to_string(),
            "RAMSettings.ini".to_string(),
            "RAMScripts.json".to_string(),
            "RAMVersions.json".to_string(),
        ];
        let reasons = restart_reasons_for(&restored);
        assert!(reasons.iter().any(|r| r.contains("RAMSettings.ini")));
        assert!(reasons.iter().any(|r| r.contains("RAMScripts.json")));
        assert!(reasons.iter().any(|r| r.contains("RAMVersions.json")));
        // Contas são tratadas à parte (dependem da criptografia), não entram aqui.
        assert!(!reasons.iter().any(|r| r.contains("AccountData.json")));

        // Só fontes → nada exige reinício (são lidas do disco sob demanda).
        assert!(restart_reasons_for(&["RAMThemeFonts/a.ttf".to_string()]).is_empty());
        assert!(restart_reasons_for(&[]).is_empty());
    }

    #[test]
    fn the_entry_and_the_report_serialize_in_camel_case_for_the_ui() {
        let entry = BackupEntry {
            id: "backup-20260101-000000".into(),
            file_name: "backup-20260101-000000.zip".into(),
            created_at: "2026-01-01T00:00:00+00:00".into(),
            label: Some("x".into()),
            size_bytes: 10,
            files: vec!["AccountData.json".into()],
            valid: true,
            automatic: false,
            app_version: Some("v2.4.0".into()),
        };
        let json = serde_json::to_value(&entry).unwrap();
        for key in ["id", "fileName", "createdAt", "label", "sizeBytes", "files", "valid", "appVersion"] {
            assert!(json.get(key).is_some(), "falta {key}: {json}");
        }

        let report = RestoreReport {
            backup_id: "a".into(),
            safety_backup_id: Some("b".into()),
            restored: vec!["AccountData.json".into()],
            skipped: vec![],
            accounts_reloaded: false,
            requires_restart: true,
            restart_reasons: vec!["motivo".into()],
            account_restore: AccountRestorePreview {
                accounts: Some(data::accounts::AccountRestoreSummary { passwords_kept: 2, accounts_kept: 1, accounts_back: 0 }),
                accounts_held_back: false,
            },
        };
        let json = serde_json::to_value(&report).unwrap();
        for key in [
            "backupId",
            "safetyBackupId",
            "restored",
            "skipped",
            "accountsReloaded",
            "requiresRestart",
            "restartReasons",
            "accountsHeldBack",
        ] {
            assert!(json.get(key).is_some(), "falta {key}: {json}");
        }
        assert_eq!(
            json["accounts"],
            serde_json::json!({"passwordsKept": 2, "accountsKept": 1, "accountsBack": 0})
        );

        let info = BackupsInfo {
            dir: "C:/x".into(),
            portable: false,
            total_bytes: 1,
            count: 1,
        };
        let json = serde_json::to_value(&info).unwrap();
        for key in ["dir", "portable", "totalBytes", "count"] {
            assert!(json.get(key).is_some(), "falta {key}: {json}");
        }
    }

    #[test]
    fn the_backups_dir_hangs_off_the_data_dir() {
        let layout = BackupLayout {
            data_dir: PathBuf::from("C:/dados"),
            versions_catalog: PathBuf::from("C:/dados/RAMVersions.json"),
        };
        assert_eq!(layout.backups_dir(), PathBuf::from("C:/dados").join(BACKUPS_DIR_NAME));
        // A pasta de backups não é ela mesma um alvo de restauração.
        assert_eq!(resolve_entry_target(&layout, "backups/x.zip"), None);
    }
}

// O `.txt` com as contas dos backups (grátis, pedido do dono de 21/11/2026).
#[cfg(test)]
mod backup_accounts_txt_tests {
    use super::*;
    use std::io::Write;
    use std::path::Path;

    const COOKIE: &str =
        "_|WARNING:-DO-NOT-SHARE-THIS.--Sharing-this-will-allow-someone-to-log-in-as-you-and-to-steal-your-ROBUX-and-items.|";

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let dir = std::env::temp_dir().join(format!("ram-backup-txt-{name}-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn at(iso: &str) -> chrono::DateTime<chrono::Utc> {
        chrono::DateTime::parse_from_rfc3339(iso).unwrap().with_timezone(&chrono::Utc)
    }

    fn account(user_id: i64, name: &str, password: &str, token: &str) -> data::accounts::Account {
        let cookie = if token.is_empty() { String::new() } else { format!("{COOKIE}{token}") };
        let mut a = data::accounts::Account::new(cookie, name.to_string(), user_id);
        a.replace_password(password);
        a
    }

    fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let file = std::fs::File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, bytes) in entries {
            writer.start_file(*name, opts).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap();
    }

    fn manifest(created_at: &str, label: Option<&str>) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({
            "format": BACKUP_FORMAT,
            "createdAt": created_at,
            "label": label,
            "files": [],
        }))
        .unwrap()
    }

    /// Os cinco casos: contas (com `:` na senha, sem senha, sem cookie, sem
    /// nada), a mesma conta num backup mais antigo, um cofre de outra época, um
    /// zip estragado e um backup sem contas.
    fn seed_fixture_backups(dir: &Path) {
        let newest = serde_json::to_vec(&vec![
            account(1, "Alpha", "p:a:ss", "AAAA1111"),
            account(2, "Beta", "", "BBBB2222"),
            account(3, "Gamma", "gamma-pass", ""),
            account(4, "Delta", "", ""),
        ])
        .unwrap();
        write_zip(
            &dir.join("backup-20261120-080000-before-update.zip"),
            &[
                (BACKUP_MANIFEST_NAME, &manifest("2026-11-20T08:00:00Z", Some("Before update"))),
                ("AccountData.json", &newest),
            ],
        );
        let older = serde_json::to_vec(&vec![account(1, "Alpha", "old-alpha", "OLD00000")]).unwrap();
        write_zip(
            &dir.join("backup-20261028-000000.zip"),
            &[(BACKUP_MANIFEST_NAME, &manifest("2026-10-28T00:00:00Z", None)), ("AccountData.json", &older)],
        );
        let locked = crate::data::crypto::encrypt(
            "[{\"UserID\":9,\"Username\":\"Locked\",\"Password\":\"x\"}]",
            &crate::data::crypto::hash_password("a password from another time"),
        )
        .unwrap();
        write_zip(
            &dir.join("backup-20261001-000000-locked.zip"),
            &[(BACKUP_MANIFEST_NAME, &manifest("2026-10-01T00:00:00Z", Some("locked"))), ("AccountData.json", &locked)],
        );
        std::fs::write(dir.join("backup-20260901-000000.zip"), b"not a zip at all").unwrap();
        write_zip(
            &dir.join("backup-20260801-000000.zip"),
            &[(BACKUP_MANIFEST_NAME, &manifest("2026-08-01T00:00:00Z", None)), ("RAMSettings.ini", b"[General]\n")],
        );
    }

    /// O arquivo sai igual ao fixture que o teste do import
    /// (`backupAccountsTxt.test.ts`) lê de volta com o `parseImportLine` de
    /// verdade: é ele que prova que o `.txt` volta pelo Import Accounts.
    #[test]
    fn the_txt_has_one_block_per_backup_in_the_format_the_import_reads() {
        let dir = temp_dir("fixture");
        seed_fixture_backups(&dir);
        let store = AccountStore::new(dir.join("no-vault-here.json"));
        let txt = backup_accounts_txt_in(&dir, &store, at("2026-11-21T10:30:00Z"));

        // `\r\n`: a CI (runner Windows) faz checkout com CRLF; o arquivo sai com CRLF.
        let expected = include_str!("../../../src/components/settings/backupAccountsTxt.fixture.txt")
            .replace("\r\n", "\n");
        assert_eq!(txt.text.replace("\r\n", "\n"), expected);
        assert!(txt.text.contains("\r\n"), "o Bloco de Notas do Windows lê CRLF");

        assert_eq!(txt.accounts, 4, "Alpha, Beta, Gamma e o Alpha do backup antigo");
        let statuses: Vec<_> = txt.backups.iter().map(|b| (b.status, b.accounts)).collect();
        assert_eq!(
            statuses,
            vec![
                (BackupTxtStatus::Exported, 3),
                (BackupTxtStatus::Exported, 1),
                (BackupTxtStatus::Locked, 0),
                (BackupTxtStatus::Damaged, 0),
                (BackupTxtStatus::NoAccounts, 0),
            ]
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Sem backups não há arquivo nenhum para escrever.
    #[test]
    fn without_backups_there_are_no_accounts_to_export() {
        let dir = temp_dir("empty");
        let store = AccountStore::new(dir.join("AccountData.json"));
        let txt = backup_accounts_txt_in(&dir.join("backups"), &store, at("2026-11-21T10:30:00Z"));
        assert_eq!(txt.accounts, 0);
        assert!(txt.backups.is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    fn snapshot(root: &Path, skip: &Path) -> Vec<(std::path::PathBuf, Vec<u8>)> {
        let mut out = Vec::new();
        let mut stack = vec![root.to_path_buf()];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap().flatten() {
                let path = entry.path();
                if path == skip {
                    continue;
                }
                if path.is_dir() {
                    stack.push(path);
                } else {
                    out.push((path.clone(), std::fs::read(&path).unwrap()));
                }
            }
        }
        out.sort();
        out
    }

    /// Só lê: as contas de agora (`AccountData.json` e `.key`) e todos os
    /// backups ficam byte a byte iguais depois do export, e o que muda na pasta
    /// é só o `.txt` novo em `exports/`. Um backup cifrado com a chave deste app
    /// e um de **outra** instalação (com a chave dela no zip) abrem os dois.
    #[test]
    fn exporting_the_txt_changes_no_saved_password_and_no_backup() {
        let layout = BackupLayout {
            data_dir: temp_dir("read-only"),
            versions_catalog: std::env::temp_dir().join("ram-backup-txt-unused-catalog.json"),
        };
        let store = AccountStore::new(layout.data_dir.join("AccountData.json"));
        store.load().unwrap();
        store.add(account(1, "Alpha", "now-1", "NOW11111")).unwrap();
        create_backup_in(&layout, Some("mine"), false, at("2026-11-01T00:00:00Z")).unwrap();
        store.update_with(1, |a| { a.replace_password("newer-1"); }).unwrap();

        let other = BackupLayout {
            data_dir: temp_dir("other-install"),
            versions_catalog: std::env::temp_dir().join("ram-backup-txt-unused-catalog-2.json"),
        };
        {
            let other_store = AccountStore::new(other.data_dir.join("AccountData.json"));
            other_store.load().unwrap();
            other_store.add(account(7, "Seven", "seven-7", "SEVEN777")).unwrap();
            let entry = create_backup_in(&other, None, false, at("2026-10-01T00:00:00Z")).unwrap();
            std::fs::copy(
                other.backups_dir().join(&entry.file_name),
                layout.backups_dir().join(&entry.file_name),
            )
            .unwrap();
        }
        seed_fixture_backups(&layout.backups_dir());

        let exports = layout.data_dir.join("exports");
        let before = snapshot(&layout.data_dir, &exports);
        assert!(before.iter().any(|(p, _)| p.ends_with("AccountData.key")));

        let txt = backup_accounts_txt_in(&layout.backups_dir(), &store, chrono::Utc::now());
        let written = data::accounts::write_export_file(&exports, txt.text.as_bytes(), "x.txt").unwrap();

        assert_eq!(snapshot(&layout.data_dir, &exports), before, "o export mudou um arquivo de dados");
        assert_eq!(std::fs::read_dir(&exports).unwrap().count(), 1);
        let text = std::fs::read_to_string(written).unwrap();
        assert!(text.contains(&format!("Alpha:now-1:{COOKIE}NOW11111")), "o backup deste app");
        assert!(text.contains(&format!("Seven:seven-7:{COOKIE}SEVEN777")), "o backup de outra instalação");
        assert_eq!(store.get_all().unwrap()[0].password, "newer-1", "a senha de agora continua a guardada");
        assert_eq!(store.get_all().unwrap()[0].password_history, vec!["now-1".to_string()]);
        let _ = std::fs::remove_dir_all(&layout.data_dir);
        let _ = std::fs::remove_dir_all(&other.data_dir);
    }

    /// O comando é grátis: não passa pela licença e fica registrado nas duas builds.
    #[test]
    fn the_txt_export_is_free_and_registered() {
        let source = include_str!("backups.rs").replace("\r\n", "\n");
        let body = source.split("fn export_backup_accounts_txt(").nth(1).unwrap();
        let body = &body[..body.find("\n}\n").unwrap()];
        assert!(!body.contains("require_pro") && !body.contains("backups_unlocked"));
        assert!(body.contains("confirm_app_password"), "com senha no app, o export pede a senha");
        let preceding = source.split("fn export_backup_accounts_txt(").next().unwrap();
        let attributes = &preceding[preceding.rfind("///").unwrap()..];
        assert!(!attributes.contains("feature = \"pro\""), "o export não pode sumir da build grátis");
        let lib = include_str!("../lib.rs").replace("\r\n", "\n");
        assert!(lib.contains("            export_backup_accounts_txt,\n"));
    }
}

// Contrato do lote B01 (docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md).
#[cfg(test)]
#[path = "__contract__/b01_backups_contract_tests.rs"]
mod b01_backups_contract_tests;
