//! Piso de hora confiável da licença (auditoria de 19/11/2026, L-01 e L-02).
//!
//! O relógio do Windows é da pessoa: dá para voltá-lo e segurar um passe de 2
//! dias para sempre. Aqui fica um **piso** que não depende dele: a maior hora
//! que o app já ouviu de fora, levada adiante pelo relógio monotônico do
//! processo (que mudar a data do PC não mexe). O "agora" da licença é
//! `max(relógio, piso)`.
//!
//! De onde o piso vem, sem chamada de rede nova:
//! - o cabeçalho `Date` das respostas HTTPS que o app já recebe (API do Roblox
//!   e servidor de licenças), em [`observe_response`];
//! - o `iat` de um passe aceito com o nonce deste pedido (hora do servidor,
//!   assinada): [`TrustedClock::reset`], o único jeito de o piso **baixar**. É o
//!   que conserta um piso errado para o futuro;
//! - o "maior horário visto" guardado (`license.dat` e a âncora), ao abrir.
//!
//! **Regra nº 1:** olhar um cabeçalho é só memória (um `Mutex` sem E/S). Nada
//! aqui grava em disco nem espera rede, então pode ficar no caminho das
//! chamadas do launch. Quem grava é o `LicenseService`, fora dele.

use std::sync::Mutex;
#[cfg(test)]
use std::time::Duration;
use std::time::Instant;

/// Antes disto nenhuma resposta de verdade foi emitida (01/01/2026): um `Date`
/// assim é relógio de servidor quebrado, não hora.
const EARLIEST_PLAUSIBLE: i64 = 1_767_225_600;

/// A maior hora confiável vista e quando (relógio monotônico) ela foi vista.
#[derive(Debug, Default)]
pub struct TrustedClock {
    seen: Mutex<Option<(i64, Instant)>>,
    /// Nos testes: quanto o processo "andou" a mais (`walk`).
    #[cfg(test)]
    walked: std::sync::atomic::AtomicU64,
}

impl TrustedClock {
    pub const fn new() -> Self {
        Self {
            seen: Mutex::new(None),
            #[cfg(test)]
            walked: std::sync::atomic::AtomicU64::new(0),
        }
    }

    /// O instante monotônico de agora.
    fn instant(&self) -> Instant {
        #[cfg(test)]
        {
            Instant::now() + Duration::from_secs(self.walked.load(std::sync::atomic::Ordering::SeqCst))
        }
        #[cfg(not(test))]
        {
            Instant::now()
        }
    }

    /// Nos testes: o processo ficou aberto mais `secs` (o relógio monotônico
    /// andou), sem ninguém mexer no relógio do PC.
    #[cfg(test)]
    pub fn walk(&self, secs: u64) {
        self.walked.fetch_add(secs, std::sync::atomic::Ordering::SeqCst);
    }

    fn extrapolate(seen: Option<(i64, Instant)>, at: Instant) -> i64 {
        match seen {
            Some((unix, when)) => unix.saturating_add(at.saturating_duration_since(when).as_secs() as i64),
            None => 0,
        }
    }

    fn observe_at(&self, unix: i64, at: Instant) {
        let mut seen = self.seen.lock().unwrap_or_else(|p| p.into_inner());
        if unix > Self::extrapolate(*seen, at) {
            *seen = Some((unix, at));
        }
    }

    fn reset_at(&self, unix: i64, at: Instant) {
        *self.seen.lock().unwrap_or_else(|p| p.into_inner()) = Some((unix, at));
    }

    fn floor_at(&self, at: Instant) -> i64 {
        Self::extrapolate(*self.seen.lock().unwrap_or_else(|p| p.into_inner()), at)
    }

    /// Uma hora vinda de fora: o piso só sobe.
    pub fn observe(&self, unix: i64) {
        self.observe_at(unix, self.instant());
    }

    /// Hora do servidor de licenças, assinada e com o nonce deste pedido: vale
    /// como o piso, mesmo que o anterior fosse maior.
    pub fn reset(&self, unix: i64) {
        self.reset_at(unix, self.instant());
    }

    /// O piso agora: a hora vista mais o tempo que o processo andou desde então.
    /// `0` enquanto nada foi visto.
    pub fn floor(&self) -> i64 {
        self.floor_at(self.instant())
    }
}

static GLOBAL: TrustedClock = TrustedClock::new();

/// O piso do processo: é o que o serviço da licença do app usa.
pub fn global() -> &'static TrustedClock {
    &GLOBAL
}

/// `Date: Tue, 19 Nov 2026 12:00:00 GMT` em segundos Unix.
pub fn parse_http_date(value: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc2822(value.trim()).ok().map(|d| d.timestamp())
}

/// Só HTTPS (o certificado prova quem respondeu) e só de quem o app já fala
/// por conta própria: o Roblox e o servidor de licenças.
fn trusted_origin(scheme: &str, host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    let license_host = super::client::LICENSE_API_BASE.trim_start_matches("https://");
    scheme == "https" && (host == "roblox.com" || host.ends_with(".roblox.com") || host == license_host)
}

/// A hora de um `Date` que serve de piso, ou `None`.
fn trusted_date(scheme: &str, host: &str, date: Option<&str>) -> Option<i64> {
    if !trusted_origin(scheme, host) {
        return None;
    }
    parse_http_date(date?).filter(|unix| *unix >= EARLIEST_PLAUSIBLE)
}

/// Anota o `Date` de uma resposta que o app já recebeu. Barato e sem E/S.
pub fn observe_response(response: &reqwest::Response) {
    let url = response.url();
    let date = response.headers().get(reqwest::header::DATE).and_then(|v| v.to_str().ok());
    if let Some(unix) = trusted_date(url.scheme(), url.host_str().unwrap_or_default(), date) {
        GLOBAL.observe(unix);
    }
}

#[cfg(test)]
mod license_trusted_time_tests {
    use super::*;

    const T: i64 = 1_800_000_000;

    #[test]
    fn nothing_seen_means_no_floor() {
        assert_eq!(TrustedClock::new().floor(), 0);
    }

    #[test]
    fn the_floor_only_goes_up_with_outside_time() {
        let clock = TrustedClock::new();
        clock.observe(T);
        clock.observe(T - 3600);
        assert!((T..T + 5).contains(&clock.floor()), "{}", clock.floor());
        clock.observe(T + 600);
        assert!((T + 600..T + 605).contains(&clock.floor()));
    }

    /// Mudar a data do Windows não mexe no piso: ele anda com o relógio
    /// monotônico do processo.
    #[test]
    fn the_floor_walks_with_the_process_not_with_the_pc_clock() {
        let clock = TrustedClock::new();
        clock.observe(T);
        clock.walk(2 * 86_400);
        let later = clock.floor();
        assert!((T + 2 * 86_400..T + 2 * 86_400 + 5).contains(&later), "{later}");
        // Uma hora antiga que chega depois (resposta em cache) não puxa para trás.
        clock.observe(T + 60);
        assert!(clock.floor() >= T + 2 * 86_400);
        // E o mesmo com o instante dado à mão.
        let at = Instant::now() + Duration::from_secs(10 * 86_400);
        clock.observe_at(T + 61, at);
        assert!(clock.floor_at(at) >= T + 10 * 86_400);
    }

    /// Só a hora assinada do servidor de licenças baixa o piso (L-02: um piso
    /// errado para o futuro não tranca ninguém para sempre).
    #[test]
    fn only_the_signed_server_time_can_lower_the_floor() {
        let clock = TrustedClock::new();
        clock.observe(T + 3 * 365 * 86_400);
        clock.reset(T);
        assert!((T..T + 5).contains(&clock.floor()));
    }

    #[test]
    fn http_dates_are_read() {
        assert_eq!(parse_http_date("Sun, 15 Jan 2017 08:00:00 GMT"), Some(1_484_467_200));
        assert_eq!(parse_http_date(" Fri, 15 Jan 2027 08:00:00 GMT "), Some(1_800_000_000));
        for bad in ["", "yesterday", "1800000000", "15 Jan"] {
            assert_eq!(parse_http_date(bad), None, "{bad}");
        }
    }

    #[test]
    fn only_https_answers_from_roblox_and_the_license_server_count() {
        let date = Some("Fri, 15 Jan 2027 08:00:00 GMT");
        assert_eq!(trusted_date("https", "auth.roblox.com", date), Some(T));
        assert_eq!(trusted_date("https", "WWW.Roblox.com", date), Some(T));
        assert_eq!(trusted_date("https", "roblox.com", date), Some(T));
        assert_eq!(trusted_date("https", "api.multialt.net", date), Some(T));
        // HTTP puro (os servidores de mentira dos testes), host parecido, outro site.
        assert_eq!(trusted_date("http", "auth.roblox.com", date), None);
        assert_eq!(trusted_date("https", "evilroblox.com", date), None);
        assert_eq!(trusted_date("https", "roblox.com.evil.net", date), None);
        assert_eq!(trusted_date("https", "discord.com", date), None);
        assert_eq!(trusted_date("https", "127.0.0.1", date), None);
        // Sem `Date`, ilegível, ou de antes de o app existir.
        assert_eq!(trusted_date("https", "auth.roblox.com", None), None);
        assert_eq!(trusted_date("https", "auth.roblox.com", Some("soon")), None);
        assert_eq!(trusted_date("https", "auth.roblox.com", Some("Thu, 01 Jan 1970 00:00:00 GMT")), None);
    }
}
