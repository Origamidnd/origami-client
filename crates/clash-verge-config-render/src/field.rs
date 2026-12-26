use serde_yaml_ng::{Mapping, Value};
use tristr::alias::String;

const HANDLE_FIELDS: [&str; 12] = [
    "mode",
    "redir-port",
    "tproxy-port",
    "mixed-port",
    "socks-port",
    "port",
    "allow-lan",
    "log-level",
    "ipv6",
    "external-controller",
    "secret",
    "unified-delay",
];

const DEFAULT_FIELDS: [&str; 5] = ["proxies", "proxy-providers", "proxy-groups", "rule-providers", "rules"];

/// OrigamiVPN: what a subscription may set in the core. The core runs with administrator rights, so
/// the rest (more open ports, tunnels, a web panel, other people's certificates) is not taken from a
/// server. The person's own extensions are not limited.
const SUBSCRIPTION_FIELDS: [&str; 39] = [
    "allow-lan",
    "disable-keep-alive",
    "dns",
    "etag-support",
    "experimental",
    "find-process-mode",
    "geo-auto-update",
    "geo-update-interval",
    "geodata-loader",
    "geodata-mode",
    "geosite-matcher",
    "geox-url",
    "global-client-fingerprint",
    "global-ua",
    "hosts",
    "interface-name",
    "ipv6",
    "keep-alive-idle",
    "keep-alive-interval",
    "log-level",
    "mixed-port",
    "mode",
    "port",
    "profile",
    "proxies",
    "proxy-groups",
    "proxy-providers",
    "redir-port",
    "routing-mark",
    "rule-providers",
    "rules",
    "sniffer",
    "socks-port",
    "sub-rules",
    "tcp-concurrent",
    "tproxy-port",
    "tun",
    "unified-delay",
    "x-anchors",
];

/// Leaves in a downloaded subscription only what a server has a say in.
pub fn keep_subscription_fields(config: Mapping) -> Mapping {
    config
        .into_iter()
        .filter_map(|(key, mut value)| {
            let name = key.as_str()?.to_ascii_lowercase();
            if !SUBSCRIPTION_FIELDS.contains(&name.as_str()) {
                return None;
            }
            if name == "dns"
                && let Value::Mapping(dns) = &mut value
            {
                dns.retain(|key, value| {
                    let is_listen = key.as_str().is_some_and(|key| key.eq_ignore_ascii_case("listen"));
                    !is_listen || value.as_str().is_some_and(is_for_this_computer)
                });
            }
            Some((key, value))
        })
        .collect()
}

fn is_for_this_computer(address: &str) -> bool {
    address
        .parse::<std::net::SocketAddr>()
        .is_ok_and(|address| address.ip().is_loopback())
}

pub(crate) fn use_lowercase(config: Mapping) -> Mapping {
    let mut lowercased = Mapping::new();

    for (key, value) in config {
        let mut key = match key {
            Value::String(key) => key,
            key => {
                let Some(key) = key.as_str() else {
                    continue;
                };
                key.to_owned()
            }
        };
        key.make_ascii_lowercase();
        lowercased.insert(Value::String(key), value);
    }
    lowercased
}

pub(crate) fn use_sort(mut config: Mapping) -> Mapping {
    let mut sorted = Mapping::new();
    HANDLE_FIELDS.into_iter().for_each(|key| {
        let key = Value::from(key);
        if let Some(value) = config.shift_remove(&key) {
            sorted.insert(key, value);
        }
    });

    let mut default_field_values = Mapping::new();
    for (key, value) in config {
        if let Some(key_str) = key.as_str() {
            if DEFAULT_FIELDS.contains(&key_str) {
                default_field_values.insert(key, value);
            } else if !HANDLE_FIELDS.contains(&key_str) {
                sorted.insert(key, value);
            }
        }
    }

    DEFAULT_FIELDS.into_iter().for_each(|key| {
        let key = Value::from(key);
        if let Some(value) = default_field_values.remove(&key) {
            sorted.insert(key, value);
        }
    });

    sorted
}

#[inline]
pub(super) fn lowercase_config_keys(config: &Mapping) -> impl Iterator<Item = String> {
    config.keys().filter_map(Value::as_str).map(|s: &str| {
        let mut s: String = s.into();
        s.make_ascii_lowercase();
        s
    })
}
