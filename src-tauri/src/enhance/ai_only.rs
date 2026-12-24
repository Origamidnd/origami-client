//! OrigamiVPN: with "AI only through the VPN" on, nothing in the rules may send an AI site direct:
//! neither the direct choice in the AI group nor the user's own route for a browser.
use super::origami_routes::{LAN_LINES, OWN_GROUP, outbounds};
use crate::core::ai_guard::{AI_SITES, AiSites};
use serde_yaml_ng::{Mapping, Sequence, Value};
use std::collections::HashSet;

/// The group of the subscription that carries AI sites.
const AI_GROUP: &str = "🤖 Нейросети (AI)";
const DIRECT_BUILTINS: [&str; 3] = ["DIRECT", "PASS", "COMPATIBLE"];

pub fn use_ai_only(mut config: Mapping) -> Mapping {
    let target = if keep_servers_only(&mut config, AI_GROUP) {
        AI_GROUP
    } else if keep_servers_only(&mut config, OWN_GROUP) {
        OWN_GROUP
    } else {
        // No server at all: closed is what was asked for.
        "REJECT"
    };

    let key = Value::from("rules");
    let mut rules = config
        .get(&key)
        .and_then(Value::as_sequence)
        .cloned()
        .unwrap_or_default();
    // Behind the user's own "through the VPN" routes, so that the server picked there still counts.
    let at = rules
        .iter()
        .take_while(|rule| rule.as_str().is_some_and(stays_ahead))
        .count();
    rules.splice(at..at, ai_lines(&AI_SITES, target));
    config.insert(key, Value::Sequence(rules));
    config
}

fn stays_ahead(rule: &str) -> bool {
    LAN_LINES.contains(&rule) || rule.split(',').any(|part| part == OWN_GROUP)
}

fn ai_lines(list: &AiSites, target: &str) -> Vec<Value> {
    let words = list
        .keywords
        .iter()
        .map(|word| format!("DOMAIN-KEYWORD,{word},{target}"));
    let sites = list.sites.iter().map(|site| format!("DOMAIN-SUFFIX,{site},{target}"));
    words.chain(sites).map(Value::from).collect()
}

/// Takes the direct outbounds out of a group; false when there is no such group or nothing is left in it.
fn keep_servers_only(config: &mut Mapping, group: &str) -> bool {
    let direct: HashSet<String> = outbounds(config)
        .filter(|(_, is_server)| !is_server)
        .map(|(name, _)| name.to_owned())
        .chain(DIRECT_BUILTINS.map(str::to_owned))
        .collect();
    let Some(group) = config
        .get_mut("proxy-groups")
        .and_then(Value::as_sequence_mut)
        .and_then(|groups| {
            groups
                .iter_mut()
                .find(|item| item.get("name").and_then(Value::as_str) == Some(group))
        })
    else {
        return false;
    };
    let from_providers = group
        .get("use")
        .and_then(Value::as_sequence)
        .is_some_and(|providers| !providers.is_empty());
    let Some(members) = group.get_mut("proxies").and_then(Value::as_sequence_mut) else {
        return from_providers;
    };
    let kept: Sequence = members
        .iter()
        .filter(|name| name.as_str().is_some_and(|name| !direct.contains(name)))
        .cloned()
        .collect();
    if kept.is_empty() && !from_providers {
        return false;
    }
    *members = kept;
    true
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;
    use crate::{config::IOrigamiRoute, enhance::origami_routes::use_origami_routes};

    fn config() -> Mapping {
        serde_yaml_ng::from_str(
            r#"
proxies:
  - {name: "🇫🇮 Финляндия", type: vless, server: a.example, port: 443}
  - {name: "🔓 БЕЗ ПРОКСИ", type: direct}
proxy-groups:
  - {name: "🎲 Авто", type: url-test, proxies: ["🇫🇮 Финляндия"]}
  - {name: "🚫 Заблокированные сервисы", type: select, proxies: ["🎲 Авто", "🇫🇮 Финляндия"]}
  - {name: "🤖 Нейросети (AI)", type: select, proxies: ["🔓 БЕЗ ПРОКСИ", "DIRECT", "🎲 Авто"]}
rules:
  - "DOMAIN-SUFFIX,example.ru,DIRECT"
  - "DOMAIN-KEYWORD,openai,🤖 Нейросети (AI)"
  - "MATCH,🔓 БЕЗ ПРОКСИ"
"#,
        )
        .unwrap()
    }

    fn rules(config: &Mapping) -> Vec<&str> {
        let rules = config.get("rules").and_then(Value::as_sequence).unwrap();
        rules.iter().filter_map(Value::as_str).collect()
    }

    fn at(rules: &[&str], rule: &str) -> usize {
        let found = rules.iter().position(|item| *item == rule);
        assert!(found.is_some(), "no {rule}");
        found.unwrap()
    }

    fn members(config: &Mapping, name: &str) -> Vec<String> {
        let groups = config.get("proxy-groups").and_then(Value::as_sequence).unwrap();
        let group = groups
            .iter()
            .find(|group| group.get("name").and_then(Value::as_str) == Some(name))
            .unwrap();
        let members = group.get("proxies").and_then(Value::as_sequence).unwrap();
        members.iter().filter_map(Value::as_str).map(str::to_owned).collect()
    }

    fn route(kind: &str, value: &str, via: &str) -> IOrigamiRoute {
        IOrigamiRoute {
            kind: kind.into(),
            value: value.into(),
            via: via.into(),
            ..IOrigamiRoute::default()
        }
    }

    #[test]
    fn the_ai_group_loses_its_direct_choice_and_the_others_keep_theirs() {
        let out = use_ai_only(config());
        assert_eq!(members(&out, AI_GROUP), ["🎲 Авто"]);
        assert_eq!(members(&out, "🚫 Заблокированные сервисы").len(), 2);
    }

    #[test]
    fn ai_sites_go_before_what_the_subscription_sends_direct() {
        let out = use_ai_only(config());
        let rules = rules(&out);
        assert!(
            at(&rules, "DOMAIN-SUFFIX,oaistatic.com,🤖 Нейросети (AI)") < at(&rules, "DOMAIN-SUFFIX,example.ru,DIRECT")
        );
        assert_eq!(rules.last(), Some(&"MATCH,🔓 БЕЗ ПРОКСИ"));
    }

    #[test]
    fn a_browser_sent_direct_still_opens_ai_through_the_vpn() {
        let routes = [
            route("site", "claude.ai", "vpn"),
            route("app", "chrome.exe", "direct"),
            route("site", "chatgpt.com", "direct"),
        ];
        let out = use_ai_only(use_origami_routes(config(), &routes));
        let rules = rules(&out);
        let ai = at(&rules, "DOMAIN-KEYWORD,chatgpt,🤖 Нейросети (AI)");
        assert!(ai < at(&rules, "PROCESS-NAME,chrome.exe,DIRECT"));
        assert!(ai < at(&rules, "DOMAIN-SUFFIX,chatgpt.com,DIRECT"));
        // The server picked for the user's own route still counts.
        assert!(at(&rules, "DOMAIN-SUFFIX,claude.ai,⭐ Свои правила") < ai);
    }

    #[test]
    fn another_subscription_uses_all_its_servers() {
        let other: Mapping = serde_yaml_ng::from_str(
            r#"{proxies: [{name: a, type: ss, server: a.example, port: 1}], rules: ["MATCH,DIRECT"]}"#,
        )
        .unwrap();
        let out = use_ai_only(use_origami_routes(other, &[]));
        assert!(rules(&out).contains(&"DOMAIN-KEYWORD,openai,⭐ Свои правила"));
    }

    #[test]
    fn without_a_server_ai_sites_are_closed() {
        let empty: Mapping = serde_yaml_ng::from_str("rules: [\"MATCH,DIRECT\"]").unwrap();
        let out = use_ai_only(use_origami_routes(empty, &[]));
        let rules = rules(&out);
        assert!(at(&rules, "DOMAIN-KEYWORD,openai,REJECT") < at(&rules, "MATCH,DIRECT"));
    }
}
