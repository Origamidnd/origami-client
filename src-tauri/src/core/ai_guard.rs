//! OrigamiVPN: AI sites only through the VPN.
//!
//! The system gets a proxy script that sends AI sites to our own door and names no way around it:
//! while the core is down they do not open, instead of showing the site the person's own address.
//! Everything else keeps its way, and no administrator rights are needed.
//!
//! The door passes requests on to the core. The core's own port will not do: .NET programs go direct
//! by themselves when nobody listens on the port a script names (Windows 11, 24.12), and the door is
//! there as long as the app is. Only AI sites go through it, since behind it the core cannot tell
//! which program is asking.
use crate::{
    config::{Config, IVerge, MixedPort, coverage},
    core::{CoreManager, handle::Handle, manager::RunningMode},
    process::AsyncHandler,
};
use clash_verge_logging::{Type, logging};
use serde::Deserialize;
use std::{
    mem::DropGuard,
    net::Ipv4Addr,
    sync::{
        LazyLock,
        atomic::{AtomicU32, Ordering},
    },
    time::Duration,
};
use tauri_plugin_mihomo::models::{Proxies, ProxyType};
use tokio::{
    io::{AsyncReadExt as _, AsyncWriteExt as _, copy_bidirectional},
    net::{TcpListener, TcpStream},
    sync::{Notify, OnceCell},
    time::{sleep, timeout},
};

const AI_SITES_JSON: &str = include_str!("../../../src/origami/ai/ai-sites.json");

/// `keywords` match anywhere in the host name, `sites` match the domain and what is under it.
#[derive(Deserialize, Default)]
pub struct AiSites {
    pub keywords: Vec<String>,
    pub sites: Vec<String>,
}

pub static AI_SITES: LazyLock<AiSites> = LazyLock::new(|| serde_json::from_str(AI_SITES_JSON).unwrap_or_default());

static DOOR: OnceCell<u16> = OnceCell::const_new();
const CLOSED: &[u8] = b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
const REQUEST_WAIT: Duration = Duration::from_secs(5);
/// A live core answers a request for a tunnel at once, before it looks for a server.
const FIRST_ANSWER_WAIT: Duration = Duration::from_secs(10);
const ASK_CORE_WAIT: Duration = Duration::from_secs(3);

// How many mode changes are under way, and the call for the open connections to end.
static SWITCHING: AtomicU32 = AtomicU32::new(0);
static LET_GO: Notify = Notify::const_new();

/// The door's port; opened on the first call and kept until the app closes.
pub async fn door_port() -> std::io::Result<u16> {
    DOOR.get_or_try_init(|| async {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let port = listener.local_addr()?.port();
        AsyncHandler::spawn(move || keep_door(listener, way));
        logging!(info, Type::Core, "the AI door is open on port {port}");
        Ok(port)
    })
    .await
    .copied()
}

/// The core changes its mode before the app writes that down, so the door is shut in between. What
/// is open goes as well: the core picks the way for each request of a plain HTTP connection anew.
pub fn shut_while_switching() -> impl Drop {
    SWITCHING.fetch_add(1, Ordering::SeqCst);
    LET_GO.notify_waiters();
    DropGuard::new((), |()| {
        SWITCHING.fetch_sub(1, Ordering::SeqCst);
    })
}

/// The core's port while the core would send an AI site through the VPN, nothing while it would not.
pub async fn way() -> Option<u16> {
    // Without a core of our own the port may belong to another program, which sends the site its own way.
    let has_core = !matches!(*CoreManager::global().get_running_mode(), RunningMode::NotRunning);
    if !has_core || SWITCHING.load(Ordering::SeqCst) > 0 {
        return None;
    }
    let runtime = Config::runtime().await.data_arc();
    let clash = Config::clash().await.data_arc();
    let mode = clash.0.get("mode").and_then(|mode| mode.as_str()).unwrap_or("rule");
    let is_open = match way_by_mode(mode, runtime.config.as_ref().is_none_or(coverage::can_protect)) {
        ByMode::Open => true,
        ByMode::Shut => false,
        ByMode::AskCore => matches!(
            timeout(ASK_CORE_WAIT, Handle::mihomo().get_proxies()).await,
            Ok(Ok(proxies)) if leads_out(&proxies, "GLOBAL", 0)
        ),
    };
    if !is_open {
        return None;
    }
    let port = MixedPort::desired().await;
    // The core runs on when its port was taken by another program, and that one has its own way.
    let is_ours = match timeout(ASK_CORE_WAIT, Handle::mihomo().get_base_config()).await {
        Ok(Ok(config)) => config.mixed_port == port,
        // The core is there and answers: what could not be read says nothing about the port.
        Ok(Err(error)) => is_unreadable_answer(&error),
        Err(_) => false,
    };
    is_ours.then_some(port)
}

/// Told from a core that cannot be reached: its port may already belong to another program.
fn is_unreadable_answer(error: &tauri_plugin_mihomo::Error) -> bool {
    match error {
        tauri_plugin_mihomo::Error::Json(_) => true,
        tauri_plugin_mihomo::Error::Reqwest(error) => error.is_decode(),
        _ => false,
    }
}

/// What happens to an AI site a browser opens now, for the window to say.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum AiWay {
    Through,
    Closed,
    /// Another program took our script out of the system, and nothing else holds AI sites.
    Bypassed,
    /// Browsers do not look at the system's proxy on this desktop, so the script holds nothing.
    Unsupported,
}

pub async fn ai_way() -> AiWay {
    let has_adapter = crate::core::link_watch::is_tun_up().await;
    let script = tokio::task::spawn_blocking(sysproxy::Autoproxy::get_auto_proxy).await;
    let is_script_there = match script {
        Ok(Ok(auto)) => is_our_script(&auto),
        // Could not be read: that says nothing about it.
        _ => true,
    };
    let is_open = way().await.is_some();
    if !do_browsers_read_the_script() {
        return match way_now(false, has_adapter, is_open) {
            AiWay::Bypassed => AiWay::Unsupported,
            way => way,
        };
    }
    way_now(is_script_there, has_adapter, is_open)
}

fn do_browsers_read_the_script() -> bool {
    !cfg!(target_os = "linux") || is_desktop_with_a_proxy(&std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default())
}

/// The desktops where Chromium asks the system for its proxy. On the others (Hyprland, Sway, i3,
/// Xfce) it looks only at the environment variables it was started with.
fn is_desktop_with_a_proxy(desktop: &str) -> bool {
    const KNOWN: [&str; 10] = [
        "gnome",
        "unity",
        "cinnamon",
        "x-cinnamon",
        "deepin",
        "pantheon",
        "ukui",
        "mate",
        "budgie",
        "kde",
    ];
    desktop
        .split(':')
        .any(|name| KNOWN.contains(&name.to_ascii_lowercase().as_str()))
}

const fn way_now(is_script_there: bool, has_adapter: bool, is_open: bool) -> AiWay {
    match (is_script_there, is_open) {
        (true, false) => AiWay::Closed,
        (true, true) => AiWay::Through,
        // The rules of the core hold AI sites, as long as it goes by them.
        (false, true) if has_adapter => AiWay::Through,
        (false, _) => AiWay::Bypassed,
    }
}

fn is_our_script(auto: &sysproxy::Autoproxy) -> bool {
    auto.enable && auto.url.starts_with("http://127.0.0.1:") && auto.url.contains("/commands/ai/")
}

#[derive(Debug, PartialEq, Eq)]
enum ByMode {
    Open,
    Shut,
    /// "Global" sends everything to what is picked there, and that can be "direct".
    AskCore,
}

const fn way_by_mode(mode: &str, can_protect: bool) -> ByMode {
    if !can_protect || mode.eq_ignore_ascii_case("direct") {
        ByMode::Shut
    } else if mode.eq_ignore_ascii_case("global") {
        ByMode::AskCore
    } else {
        ByMode::Open
    }
}

/// Whether what is picked in the group ends at a server, through any groups in between.
fn leads_out(proxies: &Proxies, name: &str, depth: u8) -> bool {
    let Some(proxy) = proxies.proxies.get(name).filter(|_| depth < 16) else {
        return false;
    };
    match proxy.proxy_type {
        ProxyType::Direct | ProxyType::Pass | ProxyType::PassRule | ProxyType::Compatible | ProxyType::Dns => false,
        // It uses its members in turn.
        ProxyType::LoadBalance => proxy
            .all
            .as_ref()
            .is_some_and(|all| !all.is_empty() && all.iter().all(|member| leads_out(proxies, member, depth + 1))),
        ProxyType::Selector | ProxyType::URLTest | ProxyType::Fallback | ProxyType::Relay => {
            proxy.now.as_ref().is_some_and(|now| leads_out(proxies, now, depth + 1))
        }
        _ => true,
    }
}

async fn keep_door<F, Fut>(listener: TcpListener, way: F)
where
    F: Fn() -> Fut + Copy + Send + 'static,
    Fut: Future<Output = Option<u16>> + Send,
{
    loop {
        match listener.accept().await {
            Ok((client, _)) => {
                tokio::spawn(async move { pass_on(client, way).await });
            }
            // Out of handles, say: the next one may do.
            Err(_) => sleep(Duration::from_millis(200)).await,
        }
    }
}

async fn pass_on<F, Fut>(mut client: TcpStream, way: F)
where
    F: Fn() -> Fut,
    Fut: Future<Output = Option<u16>>,
{
    // Registered before the look at the mode, so a change right after it is not missed.
    let mut let_go = std::pin::pin!(LET_GO.notified());
    let_go.as_mut().enable();

    let core = match way().await {
        Some(port) => TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.ok(),
        None => None,
    };
    let Some(mut core) = core else {
        let _ = timeout(REQUEST_WAIT, client.read(&mut [0; 4096])).await;
        return say_closed(client).await;
    };
    let is_answered = tokio::select! {
        is_answered = first_answer(&mut client, &mut core) => is_answered,
        () = &mut let_go => false,
    };
    if !is_answered {
        return say_closed(client).await;
    }
    tokio::select! {
        _ = copy_bidirectional(&mut client, &mut core) => {}
        () = let_go => {}
    }
}

/// An answer, not a drop: a dropped connection is what sends .NET programs around.
async fn say_closed(mut client: TcpStream) {
    let _ = client.write_all(CLOSED).await;
    let _ = client.shutdown().await;
}

/// Passes the request on and the first bytes of the answer back; false when the core gave none. A
/// hung core keeps its port open, and one that dies takes the connection with it.
async fn first_answer(client: &mut TcpStream, core: &mut TcpStream) -> bool {
    let (mut from_client, mut from_core) = ([0; 4096], [0; 4096]);
    let mut is_asked = false;
    loop {
        tokio::select! {
            read = client.read(&mut from_client) => match read {
                Ok(size) if size > 0 => {
                    if core.write_all(&from_client[..size]).await.is_err() {
                        return false;
                    }
                    is_asked = true;
                }
                // The program has gone, or has nothing more to say before the answer.
                _ => return false,
            },
            read = core.read(&mut from_core) => {
                return match read {
                    Ok(size) if size > 0 => client.write_all(&from_core[..size]).await.is_ok(),
                    _ => false,
                };
            }
            // Browsers open connections ahead and stay silent for a while: that is not a hung core.
            () = sleep(FIRST_ANSWER_WAIT), if is_asked => return false,
        }
    }
}

/// Where the script sends what is not an AI site.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rest {
    /// "Browser" mode is on: to the core as well.
    Vpn,
    /// The VPN is off, the core is down, or the network adapter takes care of it.
    Direct,
}

impl Rest {
    pub const fn of(system_proxy_on: bool) -> Self {
        if system_proxy_on { Self::Vpn } else { Self::Direct }
    }

    pub fn from_path(part: &str) -> Option<Self> {
        match part {
            "vpn" => Some(Self::Vpn),
            "direct" => Some(Self::Direct),
            _ => None,
        }
    }

    const fn path(self) -> &'static str {
        match self {
            Self::Vpn => "vpn",
            Self::Direct => "direct",
        }
    }
}

/// macOS writes the proxy through the service and is not tested with this yet.
pub fn is_on(verge: &IVerge) -> bool {
    !cfg!(target_os = "macos") && verge.origami_ai_only.unwrap_or_default()
}

/// The address says all the script depends on, so a change makes browsers read it again.
pub fn script_url(server_port: u16, door_port: u16, core_port: u16, rest: Rest) -> String {
    format!(
        "http://127.0.0.1:{server_port}/commands/ai/{door_port}/{core_port}/{}",
        rest.path()
    )
}

/// Written for the old script engine Windows itself uses: no newer syntax.
pub fn script(door_port: u16, core_port: u16, rest: Rest) -> String {
    let list = |values: &[String]| serde_json::to_string(values).unwrap_or_else(|_| "[]".to_owned());
    let door = format!("PROXY 127.0.0.1:{door_port}");
    let other = match rest {
        Rest::Vpn => format!("PROXY 127.0.0.1:{core_port}"),
        Rest::Direct => "DIRECT".to_owned(),
    };
    format!(
        r#"var words = {words};
var sites = {sites};
function isLocal(host) {{
  return isPlainHostName(host) || /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01])|169\.254)\.[\d.]+$/.test(host) ||
    /\.local$/.test(host) || host.indexOf(":") >= 0;
}}
function FindProxyForURL(url, host) {{
  var i, at;
  host = host.toLowerCase().replace(/\.$/, "");
  if (isLocal(host)) return "DIRECT";
  for (i = 0; i < words.length; i++) if (host.indexOf(words[i]) >= 0) return "{door}";
  for (i = 0; i < sites.length; i++) {{
    at = host.length - sites[i].length;
    if (at === 0 && host === sites[i]) return "{door}";
    if (at > 0 && host.substring(at - 1) === "." + sites[i]) return "{door}";
  }}
  return "{other}";
}}
"#,
        words = list(&AI_SITES.keywords),
        sites = list(&AI_SITES.sites),
    )
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;

    #[test]
    fn a_core_that_cannot_be_reached_is_not_an_unreadable_answer() {
        use tauri_plugin_mihomo::Error;
        let garbled = serde_json::from_str::<u8>("{").map_err(Error::from);
        assert!(garbled.is_err_and(|error| is_unreadable_answer(&error)));
        let refused = std::io::Error::from(std::io::ErrorKind::ConnectionRefused);
        assert!(!is_unreadable_answer(&Error::from(refused)));
        assert!(!is_unreadable_answer(&Error::FailedResponse("502".into())));
    }

    #[test]
    fn the_list_is_read_and_is_safe_to_put_in_a_script_and_in_rules() {
        assert!(!AI_SITES.keywords.is_empty() && !AI_SITES.sites.is_empty());
        for value in AI_SITES.keywords.iter().chain(&AI_SITES.sites) {
            assert!(
                value
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-'),
                "{value}"
            );
        }
    }

    #[test]
    fn a_desktop_where_browsers_do_not_ask_the_system_is_not_called_protected() {
        for desktop in ["GNOME", "ubuntu:GNOME", "KDE", "X-Cinnamon", "Budgie:GNOME"] {
            assert!(is_desktop_with_a_proxy(desktop), "{desktop}");
        }
        for desktop in ["Hyprland", "sway", "i3", "XFCE", "niri", ""] {
            assert!(!is_desktop_with_a_proxy(desktop), "{desktop}");
        }
    }

    #[test]
    fn an_ai_site_has_no_way_around_the_core() {
        for rest in [Rest::Vpn, Rest::Direct] {
            let script = script(40001, 7897, rest);
            assert!(!script.contains("PROXY 127.0.0.1:40001;"), "a fallback after the door");
        }
        assert!(
            script(40001, 7897, Rest::Direct)
                .trim_end()
                .ends_with("return \"DIRECT\";\n}")
        );
        assert!(
            script(40001, 7897, Rest::Vpn)
                .trim_end()
                .ends_with("return \"PROXY 127.0.0.1:7897\";\n}")
        );
    }

    /// What the script answers for each host, run by a real engine.
    async fn answers(rest: Rest, hosts: &[&str]) -> Vec<String> {
        let source = format!(
            "{}\nfunction isPlainHostName(host) {{ return host.indexOf('.') < 0; }}\n\
             function main(config) {{ return {{ out: config.hosts.map(function (host) {{\n\
             return FindProxyForURL('https://' + host + '/', host); }}) }}; }}",
            script(40001, 7897, rest)
        );
        let config = serde_json::json!({ "hosts": hosts });
        let (result, _) = clash_verge_profile_script::execute(source.into(), config, "ai".into()).await;
        let out = result.unwrap();
        let out = out.get("out").and_then(serde_yaml_ng::Value::as_sequence).unwrap();
        out.iter().map(|item| item.as_str().unwrap().to_owned()).collect()
    }

    #[tokio::test]
    async fn the_script_tells_ai_sites_from_the_rest() {
        const DOOR: &str = "PROXY 127.0.0.1:40001";
        const CORE: &str = "PROXY 127.0.0.1:7897";
        let ai = [
            "chatgpt.com",
            "ChatGPT.com",
            "chatgpt.com.",
            "cdn.oaistatic.com",
            "claude.ai",
            "api.anthropic.com",
            "gemini.google.com",
            "x.ai",
            "grok.x.ai",
        ];
        let others = ["www.google.com", "ya.ru", "max.ai", "notx.ai", "meta.ai.example.com"];
        let local = [
            "localhost",
            "router",
            "192.168.0.1",
            "10.0.0.5",
            "172.20.1.1",
            "nas.local",
            "::1",
        ];
        for rest in [Rest::Vpn, Rest::Direct] {
            assert_eq!(answers(rest, &ai).await, [DOOR; 9]);
            assert_eq!(answers(rest, &local).await, ["DIRECT"; 7]);
        }
        assert_eq!(answers(Rest::Direct, &others).await, ["DIRECT"; 5]);
        assert_eq!(answers(Rest::Vpn, &others).await, [CORE; 5]);
    }

    #[test]
    fn the_address_changes_with_everything_the_script_depends_on() {
        let now = script_url(33331, 40001, 7897, Rest::Vpn);
        assert_eq!(now, "http://127.0.0.1:33331/commands/ai/40001/7897/vpn");
        assert_ne!(now, script_url(33331, 40001, 7897, Rest::Direct));
        assert_ne!(now, script_url(33331, 40002, 7897, Rest::Vpn));
        assert_ne!(now, script_url(33331, 40001, 7898, Rest::Vpn));
        for rest in [Rest::Vpn, Rest::Direct] {
            assert_eq!(Rest::from_path(rest.path()), Some(rest));
        }
        assert_eq!(Rest::from_path("other"), None);
    }

    async fn ask(port: u16) -> String {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
        stream
            .write_all(b"CONNECT claude.ai:443 HTTP/1.1\r\n\r\n")
            .await
            .unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).await.unwrap();
        answer
    }

    #[tokio::test]
    async fn the_door_passes_requests_on_and_answers_closed_without_a_core() {
        let core = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let core_port = core.local_addr().unwrap().port();
        let door = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = door.local_addr().unwrap().port();
        tokio::spawn(keep_door(door, move || std::future::ready(Some(core_port))));

        let served = tokio::spawn(async move {
            let (mut stream, _) = core.accept().await.unwrap();
            let mut request = [0; 64];
            let size = stream.read(&mut request).await.unwrap();
            stream.write_all(&request[..size]).await.unwrap();
        });
        assert!(ask(port).await.starts_with("CONNECT claude.ai:443"));
        served.await.unwrap();

        // The core is gone together with its port, the door is not.
        assert!(ask(port).await.starts_with("HTTP/1.1 503"));
    }

    async fn door_to(core_port: u16) -> u16 {
        let door = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = door.local_addr().unwrap().port();
        tokio::spawn(keep_door(door, move || std::future::ready(Some(core_port))));
        port
    }

    #[tokio::test]
    async fn the_door_is_shut_while_the_core_would_send_ai_sites_direct() {
        let door = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = door.local_addr().unwrap().port();
        tokio::spawn(keep_door(door, || std::future::ready(None)));
        assert!(ask(port).await.starts_with("HTTP/1.1 503"));
    }

    #[test]
    fn a_direct_mode_and_settings_without_servers_shut_the_door() {
        assert_eq!(way_by_mode("rule", true), ByMode::Open);
        assert_eq!(way_by_mode("direct", true), ByMode::Shut);
        assert_eq!(way_by_mode("Direct", true), ByMode::Shut);
        assert_eq!(way_by_mode("global", true), ByMode::AskCore);
        for mode in ["rule", "global", "direct"] {
            assert_eq!(way_by_mode(mode, false), ByMode::Shut);
        }
    }

    #[test]
    fn a_script_taken_out_of_the_system_is_not_called_protection() {
        assert_eq!(way_now(true, false, true), AiWay::Through);
        assert_eq!(way_now(true, false, false), AiWay::Closed);
        assert_eq!(way_now(false, false, true), AiWay::Bypassed);
        assert_eq!(way_now(false, false, false), AiWay::Bypassed);
        assert_eq!(way_now(false, true, true), AiWay::Through);
        assert_eq!(way_now(false, true, false), AiWay::Bypassed);

        let script = |enable: bool, url: &str| sysproxy::Autoproxy {
            enable,
            url: url.into(),
        };
        let ours = script_url(33331, 40001, 7897, Rest::Direct);
        assert!(is_our_script(&script(true, &ours)));
        assert!(!is_our_script(&script(false, &ours)));
        assert!(!is_our_script(&script(
            true,
            "http://proxy.example/commands/ai/1/2/vpn"
        )));
        assert!(!is_our_script(&script(true, "")));
    }

    #[test]
    fn global_leads_out_only_when_its_choice_ends_at_a_server() {
        let with_global_on = |now: &str| -> Proxies {
            serde_json::from_value(serde_json::json!({ "proxies": {
                "GLOBAL": { "type": "Selector", "now": now, "all": ["DIRECT", "Auto", "Mixed", "Straight", "Loop"] },
                "Auto": { "type": "URLTest", "now": "SE", "all": ["SE"] },
                "Straight": { "type": "Selector", "now": "DIRECT", "all": ["SE", "DIRECT"] },
                "Mixed": { "type": "LoadBalance", "all": ["SE", "DIRECT"] },
                "Loop": { "type": "Selector", "now": "Loop", "all": ["Loop"] },
                "SE": { "type": "Vless" },
                "DIRECT": { "type": "Direct" },
            }}))
            .unwrap()
        };
        for (now, leads) in [
            ("SE", true),
            ("Auto", true),
            ("DIRECT", false),
            ("Straight", false),
            ("Mixed", false),
            ("Loop", false),
            ("gone", false),
        ] {
            assert_eq!(leads_out(&with_global_on(now), "GLOBAL", 0), leads, "{now}");
        }
    }

    #[tokio::test]
    async fn a_core_that_dies_before_it_answers_is_a_closed_door_not_a_drop() {
        let core = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = door_to(core.local_addr().unwrap().port()).await;
        tokio::spawn(async move {
            let (mut stream, _) = core.accept().await.unwrap();
            let _ = stream.read(&mut [0; 256]).await;
        });
        let answer = ask(port).await;
        assert!(answer.starts_with("HTTP/1.1 503"), "the program got {answer:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn a_hung_core_is_a_closed_door_in_the_end() {
        let core = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = door_to(core.local_addr().unwrap().port()).await;
        let answer = timeout(Duration::from_secs(60), ask(port)).await;
        assert!(
            answer.is_ok_and(|text| text.starts_with("HTTP/1.1 503")),
            "it waits for ever"
        );
        drop(core);
    }

    #[test]
    fn off_unless_asked_for() {
        assert!(!is_on(&IVerge::default()));
        assert!(!is_on(&IVerge::template()));
        let on = IVerge {
            origami_ai_only: Some(true),
            ..IVerge::default()
        };
        assert_eq!(is_on(&on), !cfg!(target_os = "macos"));
    }
}
