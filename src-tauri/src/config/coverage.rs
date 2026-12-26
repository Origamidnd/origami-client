//! OrigamiVPN: whether the core's settings lead anywhere but straight out.
//!
//! A subscription file cut in the middle can still be valid YAML, and the core starts with it: no
//! groups, no rules, everything direct, while every check of the core itself passes.
use crate::enhance::origami_routes::outbounds;
use serde_yaml_ng::{Mapping, Value};

/// Targets that are not a way through the VPN.
const NOWHERE: [&str; 6] = ["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "no-resolve"];

fn has_servers(config: &Mapping) -> bool {
    let has_providers = config
        .get("proxy-providers")
        .and_then(Value::as_mapping)
        .is_some_and(|providers| !providers.is_empty());
    has_providers || outbounds(config).any(|(_, is_server)| is_server)
}

fn rules(config: &Mapping) -> impl Iterator<Item = Vec<&str>> {
    config
        .get("rules")
        .and_then(Value::as_sequence)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|rule| rule.split(',').map(str::trim).collect())
}

/// False: nothing can go through the VPN with these settings, whatever the core answers.
pub fn can_protect(config: &Mapping) -> bool {
    let by_rules = config
        .get("mode")
        .and_then(Value::as_str)
        .is_none_or(|mode| mode.eq_ignore_ascii_case("rule"));
    has_servers(config)
        && (!by_rules || rules(config).any(|rule| rule.iter().skip(1).any(|part| leads_to_vpn(part, &rule))))
}

fn leads_to_vpn(part: &str, rule: &[&str]) -> bool {
    let target = rule.iter().rev().find(|part| **part != "no-resolve");
    target == Some(&part) && !NOWHERE.contains(&part)
}

/// The last rule, the one for everything else, is there: the file was not cut before its end.
pub fn is_whole(config: &Mapping) -> bool {
    has_servers(config) && rules(config).any(|rule| rule.first().is_some_and(|kind| kind.eq_ignore_ascii_case("MATCH")))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;

    const SERVER: &str = "proxies:\n- {name: SE, type: vless}\n";

    fn config(text: &str) -> Mapping {
        serde_yaml_ng::from_str(text).unwrap()
    }

    #[test]
    fn settings_without_a_way_through_the_vpn_do_not_protect() {
        for text in [
            "mode: rule\nmixed-port: 7897\n".to_owned(),
            "proxies: []\nrules: ['MATCH,VPN']\n".to_owned(),
            "proxies:\n- {name: straight, type: direct}\nrules: ['MATCH,VPN']\n".to_owned(),
            // Cut after the servers: only the lines of "AI only through the VPN" are there.
            format!("{SERVER}rules: ['DOMAIN-KEYWORD,claude,REJECT']\n"),
            format!("{SERVER}rules: ['IP-CIDR,10.0.0.0/8,DIRECT,no-resolve', 'MATCH,DIRECT']\n"),
            SERVER.to_owned(),
        ] {
            assert!(!can_protect(&config(&text)), "{text}");
        }
    }

    #[test]
    fn settings_with_a_server_behind_the_rules_protect() {
        for text in [
            format!("{SERVER}rules: ['MATCH,VPN']\n"),
            format!("{SERVER}rules: ['IP-CIDR,1.1.1.1/32,VPN,no-resolve']\n"),
            format!("{SERVER}mode: global\n"),
            "proxy-providers: {mine: {type: http}}\nrules: ['MATCH,VPN']\n".to_owned(),
        ] {
            assert!(can_protect(&config(&text)), "{text}");
        }
    }

    #[test]
    fn a_file_cut_before_its_last_rule_is_not_whole() {
        assert!(is_whole(&config(&format!(
            "{SERVER}rules: ['DOMAIN,a.b,VPN', 'MATCH,VPN']\n"
        ))));
        assert!(!is_whole(&config(&format!("{SERVER}rules: ['DOMAIN,a.b,VPN']\n"))));
        assert!(!is_whole(&config(SERVER)));
    }
}
