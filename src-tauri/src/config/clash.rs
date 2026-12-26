use super::mihomo_yaml;
use crate::constants::{network, tun as tun_const};
use crate::utils::dirs::{path_to_str, sidecar_ipc_path};
use crate::utils::{dirs, help, spare};
use anyhow::Result;
use clash_verge_logging::{Type, logging};
use nanoid::nanoid;
use serde::{Deserialize, Serialize};
use serde_yaml_ng::{Mapping, Value};
use std::{
    borrow::Cow,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    str::FromStr as _,
};

/// The password every copy of the program came with before.
const KNOWN_SECRET: &str = "set-your-secret";
const SECRET_LENGTH: usize = 32;

#[derive(Default, Debug, Clone)]
pub struct IClashTemp(pub Mapping);

impl IClashTemp {
    pub async fn new() -> Self {
        let clash_path_result = dirs::clash_path();
        let map_result = if let Ok(path) = clash_path_result {
            spare::read_or_spare(&path, |path| async move { help::read_mapping(&path).await }).await
        } else {
            Err(anyhow::anyhow!("Failed to get clash path"))
        };

        match map_result {
            Ok(mut map) => {
                // `renew_known_secret` fills it and has it saved.
                if !map.contains_key("secret") {
                    map.insert("secret".into(), "".into());
                }
                let template_map = Self::template().0;
                for (key, value) in template_map.into_iter() {
                    if !map.contains_key(&key) {
                        map.insert(key, value);
                    }
                }

                Self(Self::guard(map))
            }
            Err(err) => {
                logging!(
                    error,
                    Type::Config,
                    "failed to load clash config, using template: {err:#}"
                );
                Self::template()
            }
        }
    }

    pub fn template() -> Self {
        let mut map = Mapping::new();
        let mut tun_config = Mapping::new();
        let mut cors_map = Mapping::new();

        tun_config.insert("enable".into(), false.into());
        tun_config.insert("stack".into(), tun_const::DEFAULT_STACK.into());
        tun_config.insert("auto-route".into(), true.into());
        tun_config.insert("strict-route".into(), tun_const::DEFAULT_STRICT_ROUTE.into());
        tun_config.insert("auto-detect-interface".into(), true.into());
        tun_config.insert("dns-hijack".into(), tun_const::DNS_HIJACK.into());

        #[cfg(not(target_os = "windows"))]
        map.insert("redir-port".into(), network::ports::DEFAULT_REDIR.into());
        #[cfg(target_os = "linux")]
        map.insert("tproxy-port".into(), network::ports::DEFAULT_TPROXY.into());

        map.insert("mixed-port".into(), network::ports::DEFAULT_MIXED.into());
        map.insert("socks-port".into(), network::ports::DEFAULT_SOCKS.into());
        map.insert("port".into(), network::ports::DEFAULT_HTTP.into());
        map.insert("log-level".into(), "info".into());
        map.insert("allow-lan".into(), false.into());
        // OrigamiVPN: IPv6 is off, the VPN servers do not route it.
        map.insert("ipv6".into(), false.into());
        map.insert("mode".into(), "rule".into());
        map.insert(
            "external-controller".into(),
            network::DEFAULT_EXTERNAL_CONTROLLER.into(),
        );
        #[cfg(unix)]
        map.insert(
            "external-controller-unix".into(),
            Self::guard_external_controller_ipc().into(),
        );
        #[cfg(windows)]
        map.insert(
            "external-controller-pipe".into(),
            Self::guard_external_controller_ipc().into(),
        );
        map.insert("tun".into(), tun_config.into());
        cors_map.insert("allow-private-network".into(), true.into());
        cors_map.insert(
            "allow-origins".into(),
            vec![
                "tauri://localhost",
                "http://tauri.localhost",
                // Only enable this in dev mode
                #[cfg(debug_assertions)]
                "http://localhost:3000",
                "https://yacd.metacubex.one",
                "https://metacubex.github.io",
                "https://board.zash.run.place",
            ]
            .into(),
        );
        map.insert("secret".into(), nanoid!(SECRET_LENGTH).into());
        map.insert("external-controller-cors".into(), cors_map.into());
        map.insert("unified-delay".into(), true.into());
        Self(map)
    }

    fn guard(mut config: Mapping) -> Mapping {
        #[cfg(not(target_os = "windows"))]
        let redir_port = Self::guard_redir_port(&config);
        #[cfg(target_os = "linux")]
        let tproxy_port = Self::guard_tproxy_port(&config);
        let mixed_port = Self::guard_mixed_port(&config);
        let socks_port = Self::guard_socks_port(&config);
        let port = Self::guard_port(&config);
        let ctrl = Self::guard_server_ctrl(&config);
        #[cfg(unix)]
        let external_controller_unix = Self::guard_external_controller_ipc();
        #[cfg(windows)]
        let external_controller_pipe = Self::guard_external_controller_ipc();

        #[cfg(not(target_os = "windows"))]
        config.insert("redir-port".into(), redir_port.into());
        #[cfg(target_os = "linux")]
        config.insert("tproxy-port".into(), tproxy_port.into());
        config.insert("mixed-port".into(), mixed_port.into());
        config.insert("socks-port".into(), socks_port.into());
        config.insert("port".into(), port.into());
        config.insert("external-controller".into(), ctrl.into());
        // OrigamiVPN: ping compares servers fairly only with unified delay (see the test below).
        config.insert("unified-delay".into(), true.into());

        #[cfg(unix)]
        config.insert("external-controller-unix".into(), external_controller_unix.into());
        #[cfg(windows)]
        config.insert("external-controller-pipe".into(), external_controller_pipe.into());
        config
    }

    /// OrigamiVPN: a password of its own for each computer instead of the one word every copy of the
    /// program came with, which any program and page knew; true when it was replaced.
    pub fn renew_known_secret(&mut self) -> bool {
        let is_known = match self.0.get("secret") {
            Some(Value::String(secret)) => secret.trim().is_empty() || secret == KNOWN_SECRET,
            Some(Value::Null) | None => true,
            Some(_) => false,
        };
        if is_known {
            self.0.insert("secret".into(), nanoid!(SECRET_LENGTH).into());
        }
        is_known
    }

    /// OrigamiVPN: turns TUN strict-route on; true when the value changed.
    pub fn enable_strict_route(&mut self) -> bool {
        let Some(tun) = self.0.get_mut("tun").and_then(Value::as_mapping_mut) else {
            return false;
        };
        if tun.get("strict-route").and_then(Value::as_bool) == Some(true) {
            return false;
        }
        tun.insert("strict-route".into(), true.into());
        true
    }

    pub fn patch_config(&mut self, patch: &Mapping) {
        for (key, value) in patch.iter() {
            // OrigamiVPN: a TUN key saved here overrides the subscription, so a TUN patch changes
            // only the keys it names, and a null hands that key back to the subscription.
            if key.as_str() == Some("tun")
                && let Value::Mapping(tun_patch) = value
                && let Some(Value::Mapping(tun)) = self.0.get_mut("tun")
            {
                for (tun_key, tun_value) in tun_patch {
                    if tun_value.is_null() {
                        tun.remove(tun_key);
                    } else {
                        tun.insert(tun_key.to_owned(), tun_value.to_owned());
                    }
                }
                continue;
            }
            if key.as_str() == Some("unified-delay") {
                continue;
            }
            self.0.insert(key.to_owned(), value.to_owned());
        }
    }

    pub async fn save_config(&self) -> Result<()> {
        let path = dirs::clash_path()?;
        let yaml = mihomo_yaml::serialize(&self.0)?;
        help::save_yaml_str(&path, &yaml, Some("# Generated by Clash Verge")).await?;
        spare::keep(&path).await;
        Ok(())
    }

    pub fn get_mixed_port(&self) -> u16 {
        Self::guard_mixed_port(&self.0)
    }

    pub fn get_client_info(&self) -> ClashInfo {
        let config = &self.0;

        ClashInfo {
            mixed_port: Self::guard_mixed_port(config),
            socks_port: Self::guard_socks_port(config),
            port: Self::guard_port(config),
            server: Self::guard_client_ctrl(config),
            secret: config.get("secret").and_then(|value| match value {
                Value::String(val_str) => Some(val_str.clone()),
                Value::Bool(val_bool) => Some(val_bool.to_string()),
                Value::Number(val_num) => Some(val_num.to_string()),
                _ => None,
            }),
        }
    }

    /// 容错读取当前代理模式。
    ///
    /// 仅从已保存的 clash 配置 Mapping 中提取 `mode` 字段，不依赖 mihomo `/configs`
    /// 的严格 `BaseConfig` 反序列化，因此即使核心返回的字段与插件结构体不匹配也能取到。
    pub fn get_mode(&self) -> Option<String> {
        self.0.get("mode").and_then(|value| match value {
            Value::String(val_str) => Some(val_str.clone()),
            _ => None,
        })
    }
    fn guard_port_value(config: &Mapping, key: &str, default: u16) -> u16 {
        let mut port = config
            .get(key)
            .and_then(|value| match value {
                Value::String(val_str) => val_str.parse().ok(),
                Value::Number(val_num) => val_num.as_u64().map(|u| u as u16),
                _ => None,
            })
            .unwrap_or(default);
        if port == 0 {
            port = default;
        }
        port
    }

    #[cfg(not(target_os = "windows"))]
    fn guard_redir_port(config: &Mapping) -> u16 {
        Self::guard_port_value(config, "redir-port", network::ports::DEFAULT_REDIR)
    }

    #[cfg(target_os = "linux")]
    fn guard_tproxy_port(config: &Mapping) -> u16 {
        Self::guard_port_value(config, "tproxy-port", network::ports::DEFAULT_TPROXY)
    }

    fn guard_mixed_port(config: &Mapping) -> u16 {
        Self::guard_port_value(config, "mixed-port", network::ports::DEFAULT_MIXED)
    }

    fn guard_socks_port(config: &Mapping) -> u16 {
        Self::guard_port_value(config, "socks-port", network::ports::DEFAULT_SOCKS)
    }

    fn guard_port(config: &Mapping) -> u16 {
        Self::guard_port_value(config, "port", network::ports::DEFAULT_HTTP)
    }

    pub(super) fn guard_server_ctrl(config: &Mapping) -> String {
        config
            .get("external-controller")
            .and_then(|value| match value.as_str() {
                Some(val_str) => {
                    let val_str = val_str.trim();

                    let val = match val_str.starts_with(':') {
                        true => Cow::Owned(format!("127.0.0.1{val_str}")),
                        false => Cow::Borrowed(val_str),
                    };

                    SocketAddr::from_str(&val).ok().map(|s| s.to_string())
                }
                None => None,
            })
            .unwrap_or_else(|| "127.0.0.1:9097".into())
    }

    fn guard_client_ctrl(config: &Mapping) -> String {
        let value = Self::guard_server_ctrl(config);
        match SocketAddr::from_str(value.as_str()) {
            Ok(mut socket) => {
                if socket.ip().is_unspecified() {
                    socket.set_ip(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1)));
                }
                socket.to_string()
            }
            Err(_) => "127.0.0.1:9097".into(),
        }
    }

    pub(crate) fn guard_external_controller_ipc() -> String {
        // 总是使用当前的 IPC 路径，确保配置文件与运行时路径一致
        sidecar_ipc_path()
            .ok()
            .and_then(|path| path_to_str(&path).ok().map(|s| s.into()))
            .unwrap_or_else(|| {
                logging!(error, Type::Config, "Failed to get IPC path");
                crate::constants::network::DEFAULT_EXTERNAL_CONTROLLER.into()
            })
    }
}

#[derive(Default, Debug, Clone, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
pub struct ClashInfo {
    /// clash core port
    pub mixed_port: u16,
    pub socks_port: u16,
    pub port: u16,
    /// same as `external-controller`
    pub server: String,
    /// clash secret
    pub secret: Option<String>,
}

#[test]
fn test_clash_info() {
    fn get_case<T: Into<Value>, D: Into<Value>>(mp: T, ec: D) -> ClashInfo {
        let mut map = Mapping::new();
        map.insert("mixed-port".into(), mp.into());
        map.insert("external-controller".into(), ec.into());

        IClashTemp(IClashTemp::guard(map)).get_client_info()
    }

    fn get_result<S: Into<String>>(port: u16, server: S) -> ClashInfo {
        ClashInfo {
            mixed_port: port,
            socks_port: 7898,
            port: 7899,
            server: server.into(),
            secret: None,
        }
    }

    assert_eq!(
        IClashTemp(IClashTemp::guard(Mapping::new())).get_client_info(),
        get_result(7897, "127.0.0.1:9097")
    );

    assert_eq!(get_case("", ""), get_result(7897, "127.0.0.1:9097"));

    assert_eq!(get_case(65537, ""), get_result(1, "127.0.0.1:9097"));

    assert_eq!(get_case(8888, "127.0.0.1:8888"), get_result(8888, "127.0.0.1:8888"));

    assert_eq!(get_case(8888, "   :98888 "), get_result(8888, "127.0.0.1:9097"));

    assert_eq!(get_case(8888, "0.0.0.0:8080  "), get_result(8888, "127.0.0.1:8080"));

    assert_eq!(get_case(8888, "0.0.0.0:8080"), get_result(8888, "127.0.0.1:8080"));

    assert_eq!(get_case(8888, "[::]:8080"), get_result(8888, "127.0.0.1:8080"));

    assert_eq!(get_case(8888, "192.168.1.1:8080"), get_result(8888, "192.168.1.1:8080"));

    assert_eq!(get_case(8888, "192.168.1.1:80800"), get_result(8888, "127.0.0.1:9097"));
}

#[cfg(test)]
mod secret_tests {
    use super::{IClashTemp, KNOWN_SECRET};
    use serde_yaml_ng::Mapping;

    fn with_secret(secret: &str) -> IClashTemp {
        IClashTemp(Mapping::from_iter([("secret".into(), secret.into())]))
    }

    #[test]
    fn a_known_password_is_replaced_once_and_the_persons_own_stays() {
        for known in [KNOWN_SECRET, "", " "] {
            let mut config = with_secret(known);
            assert!(config.renew_known_secret(), "{known:?} is known to everybody");
            let secret = config.get_client_info().secret.unwrap_or_default();
            assert_eq!(secret.len(), super::SECRET_LENGTH);
            assert!(!config.renew_known_secret());
        }
        assert!(IClashTemp(Mapping::new()).renew_known_secret());
        assert!(!with_secret("my own").renew_known_secret());
    }

    #[test]
    fn each_new_install_gets_a_password_of_its_own() {
        let secret = |config: IClashTemp| config.get_client_info().secret;
        assert_ne!(secret(IClashTemp::template()), secret(IClashTemp::template()));
        assert!(!IClashTemp::template().renew_known_secret());
    }
}

#[cfg(test)]
mod strict_route_tests {
    use super::IClashTemp;
    use serde_yaml_ng::{Mapping, Value};

    fn strict_route(config: &IClashTemp) -> Option<bool> {
        config.0.get("tun")?.get("strict-route")?.as_bool()
    }

    #[test]
    fn template_turns_strict_route_on_only_for_windows() {
        assert_eq!(strict_route(&IClashTemp::template()), Some(cfg!(target_os = "windows")));
    }

    #[test]
    fn enabling_strict_route_reports_a_change_once() {
        let mut config = IClashTemp::template();
        if let Some(tun) = config.0.get_mut("tun").and_then(Value::as_mapping_mut) {
            tun.insert("strict-route".into(), false.into());
        }

        assert!(config.enable_strict_route());
        assert_eq!(strict_route(&config), Some(true));
        assert!(!config.enable_strict_route());
    }

    #[test]
    fn a_tun_patch_changes_only_its_own_keys() {
        let mut config = IClashTemp::template();
        if let Some(tun) = config.0.get_mut("tun").and_then(Value::as_mapping_mut) {
            tun.insert("route-exclude-address".into(), vec!["10.0.0.0/8"].into());
        }

        let mut tun_patch = Mapping::new();
        tun_patch.insert("strict-route".into(), false.into());
        let mut patch = Mapping::new();
        patch.insert("tun".into(), tun_patch.into());
        config.patch_config(&patch);

        let tun = config.0.get("tun").and_then(Value::as_mapping);
        assert_eq!(strict_route(&config), Some(false));
        assert_eq!(
            tun.and_then(|tun| tun.get("route-exclude-address")),
            Some(&Value::from(vec!["10.0.0.0/8"]))
        );
        assert_eq!(tun.and_then(|tun| tun.get("auto-route")), Some(&Value::from(true)));
    }

    #[test]
    fn a_null_in_a_tun_patch_hands_the_key_back_to_the_subscription() {
        let mut config = IClashTemp::template();
        if let Some(tun) = config.0.get_mut("tun").and_then(Value::as_mapping_mut) {
            tun.insert("route-exclude-address".into(), Value::Sequence(vec![]));
        }

        let mut tun_patch = Mapping::new();
        tun_patch.insert("route-exclude-address".into(), Value::Null);
        let mut patch = Mapping::new();
        patch.insert("tun".into(), tun_patch.into());
        config.patch_config(&patch);

        let tun = config.0.get("tun").and_then(Value::as_mapping);
        assert!(tun.is_some_and(|tun| !tun.contains_key("route-exclude-address")));
    }

    #[test]
    fn a_config_without_tun_is_left_alone() {
        let mut config = IClashTemp(Mapping::new());
        assert!(!config.enable_strict_route());
        assert!(config.0.is_empty());
    }
}

/// OrigamiVPN: unified-delay stays on. Without it a TCP Reality server's ping includes its own
/// handshake while xHTTP and Hysteria2 reuse an open connection, so TCP looks 2-3 times slower than
/// it is (Finland 220-330 ms against 85 ms) and Auto passes it over.
#[test]
fn unified_delay_is_always_on() {
    let unified = |clash: &IClashTemp| clash.0.get("unified-delay").and_then(Value::as_bool);

    let mut saved = Mapping::new();
    saved.insert("unified-delay".into(), false.into());
    let mut clash = IClashTemp(IClashTemp::guard(saved));
    assert_eq!(unified(&clash), Some(true), "a saved false is turned back on at load");

    let mut patch = Mapping::new();
    patch.insert("unified-delay".into(), false.into());
    clash.patch_config(&patch);
    assert_eq!(unified(&clash), Some(true), "a patch cannot turn it off");
}
