//! Discord Rich Presence (docs/features/discord-presence.md): a linha "Playing
//! MultiAlt" no perfil do Discord, desligada por padrão e **sem ID de app**
//! (o app do Discord é do dono: decisão D5 do lote RAM+). Sem ID válido o
//! canal nem é aberto.
//!
//! Fala com o Discord pelo named pipe local `\\.\pipe\discord-ipc-N` (0 a 9),
//! aberto com `std::fs` — nenhum crate novo. Quadro: opcode (u32 LE) + tamanho
//! (u32 LE) + JSON. Handshake (opcode 0) `{"v":1,"client_id":..}`, depois
//! `SET_ACTIVITY` (opcode 1).
//!
//! Regras:
//! - roda numa thread própria e falha em silêncio; nunca toca o caminho do
//!   launch (regra nº 1: nada atrasa nem recusa o jogar);
//! - o texto é genérico (só quantos clientes estão abertos): amigos veem esta
//!   linha, então nenhum nome de conta, jogo ou servidor sai daqui;
//! - atrás da feature `rich-presence` (na edição padrão); sem ela os comandos
//!   existem como moldes que dizem que a build não leva o recurso.

#[cfg(feature = "rich-presence")]
mod enabled {
    use std::io::{self, Read, Write};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::{self, Receiver, Sender};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    const OP_HANDSHAKE: u32 = 0;
    const OP_FRAME: u32 = 1;
    /// O Discord aceita uma atualização de atividade a cada 15 s por app.
    const MIN_GAP: Duration = Duration::from_secs(15);
    /// Respostas do Discord são pequenas; um quadro maior que isto é lixo.
    const MAX_REPLY: usize = 64 * 1024;

    /// ID de app do Discord: um "snowflake", só dígitos (17 a 20).
    pub fn valid_app_id(id: &str) -> bool {
        let id = id.trim();
        (17..=20).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())
    }

    pub fn encode_frame(op: u32, payload: &str) -> Vec<u8> {
        let body = payload.as_bytes();
        let mut out = Vec::with_capacity(8 + body.len());
        out.extend_from_slice(&op.to_le_bytes());
        out.extend_from_slice(&(body.len() as u32).to_le_bytes());
        out.extend_from_slice(body);
        out
    }

    pub fn handshake_payload(app_id: &str) -> String {
        serde_json::json!({ "v": 1, "client_id": app_id.trim() }).to_string()
    }

    /// O texto que os amigos veem. Só a contagem de clientes abertos.
    pub fn state_text(running: usize) -> String {
        match running {
            0 => "Idle".to_string(),
            1 => "1 client open".to_string(),
            n => format!("{n} clients open"),
        }
    }

    pub fn activity_payload(pid: u32, nonce: u64, running: usize, started_at: u64) -> String {
        serde_json::json!({
            "cmd": "SET_ACTIVITY",
            "args": {
                "pid": pid,
                "activity": {
                    "details": "Managing Roblox accounts",
                    "state": state_text(running),
                    "timestamps": { "start": started_at },
                },
            },
            "nonce": nonce.to_string(),
        })
        .to_string()
    }

    pub fn clear_payload(pid: u32, nonce: u64) -> String {
        serde_json::json!({
            "cmd": "SET_ACTIVITY",
            "args": { "pid": pid, "activity": serde_json::Value::Null },
            "nonce": nonce.to_string(),
        })
        .to_string()
    }

    pub trait Pipe: Read + Write + Send {}
    impl<T: Read + Write + Send> Pipe for T {}

    #[cfg(target_os = "windows")]
    fn open_real(n: u8) -> io::Result<Box<dyn Pipe>> {
        let path = format!(r"\\.\pipe\discord-ipc-{n}");
        let file = std::fs::OpenOptions::new().read(true).write(true).open(path)?;
        Ok(Box::new(file))
    }

    #[cfg(not(target_os = "windows"))]
    fn open_real(_n: u8) -> io::Result<Box<dyn Pipe>> {
        Err(io::Error::new(io::ErrorKind::Unsupported, "Discord pipe only on Windows"))
    }

    fn read_reply(pipe: &mut dyn Pipe) -> io::Result<()> {
        let mut head = [0u8; 8];
        pipe.read_exact(&mut head)?;
        let len = u32::from_le_bytes([head[4], head[5], head[6], head[7]]) as usize;
        if len > MAX_REPLY {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "reply too large"));
        }
        let mut body = vec![0u8; len];
        pipe.read_exact(&mut body)?;
        Ok(())
    }

    /// Abre o primeiro pipe `discord-ipc-N` que responde e faz o handshake.
    /// `None` na hora, sem abrir nada, se o ID não vale.
    pub fn connect<O>(app_id: &str, open: &mut O) -> Option<Box<dyn Pipe>>
    where
        O: FnMut(u8) -> io::Result<Box<dyn Pipe>>,
    {
        if !valid_app_id(app_id) {
            return None;
        }
        for n in 0..10u8 {
            let Ok(mut pipe) = open(n) else { continue };
            let hello = encode_frame(OP_HANDSHAKE, &handshake_payload(app_id));
            if pipe.write_all(&hello).is_ok() && pipe.flush().is_ok() && read_reply(pipe.as_mut()).is_ok() {
                return Some(pipe);
            }
        }
        None
    }

    fn send_frame(pipe: &mut dyn Pipe, payload: &str) -> io::Result<()> {
        pipe.write_all(&encode_frame(OP_FRAME, payload))?;
        pipe.flush()?;
        read_reply(pipe)
    }

    enum Msg {
        Update { app_id: String, running: usize },
        Stop,
    }

    static CONNECTED: AtomicBool = AtomicBool::new(false);
    static WORKER: Mutex<Option<Sender<Msg>>> = Mutex::new(None);

    fn now_secs() -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    }

    fn worker(rx: Receiver<Msg>) {
        let pid = std::process::id();
        let started = now_secs();
        let mut nonce: u64 = 0;
        let mut conn: Option<(String, Box<dyn Pipe>)> = None;
        let mut last_sent: Option<Instant> = None;
        let mut opener = open_real;

        while let Ok(first) = rx.recv() {
            // Junta o que chegou e respeita o intervalo mínimo do Discord:
            // vale a última pedida.
            let mut latest = first;
            loop {
                while let Ok(next) = rx.try_recv() {
                    latest = next;
                }
                let wait = match last_sent {
                    Some(t) if matches!(latest, Msg::Update { .. }) => MIN_GAP.saturating_sub(t.elapsed()),
                    _ => Duration::ZERO,
                };
                if wait.is_zero() {
                    break;
                }
                match rx.recv_timeout(wait) {
                    Ok(next) => latest = next,
                    Err(mpsc::RecvTimeoutError::Timeout) => break,
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
            }
            nonce += 1;
            match latest {
                Msg::Stop => {
                    if let Some((_, pipe)) = conn.as_mut() {
                        let _ = send_frame(pipe.as_mut(), &clear_payload(pid, nonce));
                    }
                    conn = None;
                    CONNECTED.store(false, Ordering::SeqCst);
                    last_sent = None;
                }
                Msg::Update { app_id, running } => {
                    if conn.as_ref().is_some_and(|(id, _)| *id != app_id) {
                        conn = None;
                    }
                    if conn.is_none() {
                        conn = connect(&app_id, &mut opener).map(|p| (app_id.clone(), p));
                    }
                    let ok = match conn.as_mut() {
                        Some((_, pipe)) => {
                            send_frame(pipe.as_mut(), &activity_payload(pid, nonce, running, started)).is_ok()
                        }
                        None => false,
                    };
                    if !ok {
                        conn = None;
                    }
                    CONNECTED.store(ok, Ordering::SeqCst);
                    last_sent = Some(Instant::now());
                }
            }
        }
    }

    fn sender() -> Sender<Msg> {
        let mut guard = WORKER.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tx) = guard.as_ref() {
            return tx.clone();
        }
        let (tx, rx) = mpsc::channel();
        let spawned = std::thread::Builder::new().name("discord-presence".into()).spawn(move || worker(rx));
        if spawned.is_err() {
            // Sem thread, ninguém lê: o envio falha em silêncio.
        }
        *guard = Some(tx.clone());
        tx
    }

    pub fn update(app_id: &str, running: usize) -> Result<(), String> {
        if !valid_app_id(app_id) {
            return Err("invalid_app_id".to_string());
        }
        let _ = sender().send(Msg::Update { app_id: app_id.trim().to_string(), running });
        Ok(())
    }

    pub fn stop() {
        let guard = WORKER.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tx) = guard.as_ref() {
            let _ = tx.send(Msg::Stop);
        }
    }

    pub fn connected() -> bool {
        CONNECTED.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    mod discord_presence_tests {
        use super::*;
        use std::sync::{Arc, Mutex as StdMutex};

        /// Pipe de mentira: guarda o que foi escrito e responde um quadro vazio.
        struct Fake {
            written: Arc<StdMutex<Vec<u8>>>,
            reply: io::Cursor<Vec<u8>>,
        }
        impl Read for Fake {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                self.reply.read(buf)
            }
        }
        impl Write for Fake {
            fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
                self.written.lock().unwrap().extend_from_slice(buf);
                Ok(buf.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        fn ready_reply() -> Vec<u8> {
            encode_frame(OP_FRAME, "{}")
        }

        #[test]
        fn frame_is_opcode_then_length_then_json_little_endian() {
            let frame = encode_frame(1, "{\"a\":1}");
            assert_eq!(&frame[0..4], &1u32.to_le_bytes());
            assert_eq!(&frame[4..8], &7u32.to_le_bytes());
            assert_eq!(&frame[8..], b"{\"a\":1}");
        }

        #[test]
        fn app_id_must_be_a_snowflake() {
            assert!(valid_app_id("123456789012345678"));
            assert!(valid_app_id(" 123456789012345678 "));
            assert!(!valid_app_id(""));
            assert!(!valid_app_id("1234"));
            assert!(!valid_app_id("12345678901234567x"));
            assert!(!valid_app_id("123456789012345678901"));
        }

        #[test]
        fn an_empty_id_never_opens_the_pipe() {
            let mut opened = 0;
            let mut open = |_n: u8| -> io::Result<Box<dyn Pipe>> {
                opened += 1;
                Err(io::Error::other("no"))
            };
            assert!(connect("", &mut open).is_none());
            assert!(connect("abc", &mut open).is_none());
            assert_eq!(opened, 0);
        }

        #[test]
        fn handshake_goes_to_the_first_pipe_that_opens() {
            let written = Arc::new(StdMutex::new(Vec::new()));
            let seen = written.clone();
            let mut tried = Vec::new();
            let mut open = |n: u8| -> io::Result<Box<dyn Pipe>> {
                tried.push(n);
                if n < 2 {
                    return Err(io::Error::other("busy"));
                }
                Ok(Box::new(Fake { written: seen.clone(), reply: io::Cursor::new(ready_reply()) }))
            };
            let pipe = connect("123456789012345678", &mut open);
            assert!(pipe.is_some());
            assert_eq!(tried, vec![0, 1, 2]);
            let bytes = written.lock().unwrap().clone();
            assert_eq!(&bytes[0..4], &OP_HANDSHAKE.to_le_bytes());
            let json = std::str::from_utf8(&bytes[8..]).unwrap();
            assert_eq!(json, r#"{"client_id":"123456789012345678","v":1}"#);
        }

        #[test]
        fn activity_text_is_generic_and_counts_clients_only() {
            let json = activity_payload(42, 7, 3, 1000);
            let v: serde_json::Value = serde_json::from_str(&json).unwrap();
            assert_eq!(v["cmd"], "SET_ACTIVITY");
            assert_eq!(v["args"]["pid"], 42);
            assert_eq!(v["args"]["activity"]["state"], "3 clients open");
            assert_eq!(v["args"]["activity"]["details"], "Managing Roblox accounts");
            assert_eq!(state_text(0), "Idle");
            assert_eq!(state_text(1), "1 client open");
            // Nada além dos campos genéricos: sem nomes, jogo ou servidor.
            let keys: Vec<_> = v["args"]["activity"].as_object().unwrap().keys().cloned().collect();
            assert_eq!(keys, vec!["details", "state", "timestamps"]);
        }

        #[test]
        fn update_with_a_bad_id_is_refused() {
            assert_eq!(update("", 1), Err("invalid_app_id".to_string()));
        }

        #[test]
        fn clearing_sends_a_null_activity() {
            let v: serde_json::Value = serde_json::from_str(&clear_payload(42, 8)).unwrap();
            assert!(v["args"]["activity"].is_null());
        }
    }
}

#[cfg(feature = "rich-presence")]
#[tauri::command]
pub fn set_discord_presence(app_id: String, running: usize) -> Result<(), String> {
    enabled::update(&app_id, running)
}

#[cfg(feature = "rich-presence")]
#[tauri::command]
pub fn stop_discord_presence() {
    enabled::stop();
}

#[cfg(feature = "rich-presence")]
#[tauri::command]
pub fn get_discord_presence_status() -> serde_json::Value {
    serde_json::json!({ "available": true, "connected": enabled::connected() })
}

#[cfg(not(feature = "rich-presence"))]
#[tauri::command]
pub fn set_discord_presence(_app_id: String, _running: usize) -> Result<(), String> {
    Err("Discord Rich Presence is not in this build".to_string())
}

#[cfg(not(feature = "rich-presence"))]
#[tauri::command]
pub fn stop_discord_presence() {}

#[cfg(not(feature = "rich-presence"))]
#[tauri::command]
pub fn get_discord_presence_status() -> serde_json::Value {
    serde_json::json!({ "available": false, "connected": false })
}
