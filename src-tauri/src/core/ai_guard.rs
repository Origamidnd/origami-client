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
    config::{IVerge, MixedPort},
    process::AsyncHandler,
};
use clash_verge_logging::{Type, logging};
use serde::Deserialize;
use std::{net::Ipv4Addr, sync::LazyLock, time::Duration};
use tokio::{
    io::{AsyncReadExt as _, AsyncWriteExt as _, copy_bidirectional},
    net::{TcpListener, TcpStream},
    sync::OnceCell,
    time::timeout,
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

/// The door's port; opened on the first call and kept until the app closes.
pub async fn door_port() -> std::io::Result<u16> {
    DOOR.get_or_try_init(|| async {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let port = listener.local_addr()?.port();
        AsyncHandler::spawn(move || keep_door(listener, MixedPort::desired));
        logging!(info, Type::Core, "the AI door is open on port {port}");
        Ok(port)
    })
    .await
    .copied()
}

async fn keep_door<F, Fut>(listener: TcpListener, core_port: F)
where
    F: Fn() -> Fut + Copy + Send + 'static,
    Fut: Future<Output = u16> + Send,
{
    loop {
        match listener.accept().await {
            Ok((client, _)) => {
                tokio::spawn(async move { pass_on(client, core_port().await).await });
            }
            // Out of handles, say: the next one may do.
            Err(_) => tokio::time::sleep(Duration::from_millis(200)).await,
        }
    }
}

async fn pass_on(mut client: TcpStream, core_port: u16) {
    if let Ok(mut core) = TcpStream::connect((Ipv4Addr::LOCALHOST, core_port)).await {
        let _ = copy_bidirectional(&mut client, &mut core).await;
        return;
    }
    // An answer, not a drop: a dropped connection is what sends .NET programs around.
    let _ = timeout(REQUEST_WAIT, client.read(&mut [0; 4096])).await;
    let _ = client.write_all(CLOSED).await;
    let _ = client.shutdown().await;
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
        tokio::spawn(keep_door(door, move || std::future::ready(core_port)));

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
