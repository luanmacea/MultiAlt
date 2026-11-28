// ---- Launch URL -------------------------------------------------------------------

const PLACE_LAUNCHER_BASE: &str = "https://assetgame.roblox.com/game/PlaceLauncher.ashx";

fn enc(value: &str) -> String {
    urlencoding::encode(value).into_owned()
}

/// What the place launcher is asked for; built from the launch arguments.
struct JoinRequest<'a> {
    place_or_user: i64,
    job: &'a str,
    tracker_id: &'a str,
    data: &'a str,
    follow: bool,
    private_server: bool,
    access: &'a str,
    link: &'a str,
    teleport: bool,
}

impl JoinRequest<'_> {
    /// Query string, in the order the place launcher has always received it.
    fn query(&self) -> String {
        let id = self.place_or_user;
        let mut parts: Vec<String> = Vec::new();
        if self.private_server {
            parts.push(format!("request=RequestPrivateGame&placeId={id}"));
            if !self.access.is_empty() {
                parts.push(format!("accessCode={}", enc(self.access)));
            }
            if !self.link.is_empty() {
                parts.push(format!("linkCode={}", enc(self.link)));
            }
        } else if self.follow {
            // Following someone: the "place id" argument holds their user id.
            parts.push(format!("request=RequestFollowUser&userId={id}"));
        } else {
            let kind = if self.job.is_empty() { "RequestGame" } else { "RequestGameJob" };
            parts.push(format!("request={kind}"));
            parts.push(format!("browserTrackerId={}", self.tracker_id));
            parts.push(format!("placeId={id}"));
            if !self.job.is_empty() {
                parts.push(format!("gameId={}", self.job)); // a GUID, sent as is
            }
            parts.push("isPlayTogetherGame=false".into());
            if self.teleport {
                parts.push("isTeleport=true".into());
            }
        }
        if !self.data.is_empty() {
            parts.push(format!("launchData={}", enc(self.data)));
        }
        parts.join("&")
    }

    fn place_launcher_url(&self) -> String {
        format!("{PLACE_LAUNCHER_BASE}?{}", self.query())
    }
}

/// `roblox-player:` URL with an empty `channel:` (production, always).
#[allow(clippy::too_many_arguments)]
pub fn build_launch_url(ticket: &str, place_id: i64,
    job_id: &str, browser_tracker_id: &str, launch_data: &str, follow_user: bool, join_vip: bool,
    access_code: &str, link_code: &str, is_teleport: bool,
) -> String /* fields joined by '+' */ {
    let request = JoinRequest {
        place_or_user: place_id,
        job: job_id,
        tracker_id: browser_tracker_id,
        data: launch_data,
        follow: follow_user,
        private_server: join_vip,
        access: access_code,
        link: link_code,
        teleport: is_teleport,
    };
    let millis = UNIX_EPOCH.elapsed().map(|d| d.as_millis()).unwrap_or(0);
    [
        "roblox-player:1".to_string(),
        "launchmode:play".to_string(),
        format!("gameinfo:{ticket}"),
        format!("launchtime:{millis}"),
        format!("placelauncherurl:{}", enc(&request.place_launcher_url())),
        format!("browsertrackerid:{browser_tracker_id}"),
        "robloxLocale:en_us".to_string(),
        "gameLocale:en_us".to_string(),
        "channel:".to_string(),
        "LaunchExp:InApp".to_string(),
    ]
    .join("+")
}

// ---- Opening the client -----------------------------------------------------------

/// Starts the command without waiting for it.
fn spawn_detached(cmd: &mut Command) -> std::io::Result<()> {
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    cmd.spawn().map(drop)
}

/// Hands the URL to `open` and returns once it was accepted; whether a client
/// really appears is checked by the caller (new PID polling).
pub fn launch_url(url: &str) -> Failable<()> {
    let multi = multi_instance_on();
    if multi {
        let _ignored = remove_single_instance_semaphore();
    }
    match spawn_detached(Command::new("open").arg(url)) {
        Ok(()) => Ok(()),
        Err(_) if multi => match get_roblox_path() {
            Ok(app) => spawn_detached(Command::new("open").args(["-n", "-a", app.as_str(), url]))
                .map_err(|e| format!("Failed to launch via open -n -a fallback: {e}")),
            Err(_) => Err("Failed to launch Roblox URL".into()),
        },
        Err(_) => Err("Failed to launch Roblox URL".into()),
    }
}

/// Old-style join: a fresh browser tracker id just for this URL (not stored).
#[allow(clippy::too_many_arguments)]
pub fn launch_old_join(ticket: &str, place_id: i64,
    job_id: &str, launch_data: &str, follow_user: bool, join_vip: bool,
    access_code: &str, link_code: &str, is_teleport: bool,
) -> Failable<()> {
    let one_shot_id = generate_browser_tracker_id();
    let target = build_launch_url(
        ticket, place_id, job_id, &one_shot_id, launch_data,
        follow_user, join_vip, access_code, link_code, is_teleport,
    );
    launch_url(target.as_str())
}
