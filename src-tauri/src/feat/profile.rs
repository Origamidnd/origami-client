use crate::core::notify::{Refresh, announce};
use crate::{
    cmd,
    config::Config,
    core::{handle, tray},
    process::AsyncHandler,
};
use anyhow::Result;
use clash_verge_logging::{Type, logging};
use std::collections::{HashMap, HashSet};
use tauri_plugin_mihomo::models::{Proxy, ProxyType, Rule};
use tristr::alias::String;

/// Toggle proxy profile
pub async fn toggle_proxy_profile(profile_index: String) {
    if let Err(err) = cmd::patch_profiles_config_by_profile_index(profile_index.clone()).await {
        logging!(
            error,
            Type::Config,
            "toggle proxy profile {profile_index} failed: {err}"
        );
    }
}

/// First `select` group in config order that lists `group_name`.
fn parent_selector<'a>(groups: &'a [serde_yaml_ng::Value], group_name: &str) -> Option<&'a str> {
    let field = |group: &'a serde_yaml_ng::Value, key: &str| group.get(key)?.as_str();
    groups
        .iter()
        .filter(|group| field(group, "type") == Some("select"))
        .filter(|group| {
            group
                .get("proxies")
                .and_then(|members| members.as_sequence())
                .is_some_and(|members| members.iter().any(|member| member.as_str() == Some(group_name)))
        })
        .filter_map(|group| field(group, "name"))
        .find(|name| *name != "GLOBAL")
}

/// Whether rule traffic passes through `group_name`, following each group's current selection.
fn rules_reach(groups: &[Proxy], rules: &[Rule], group_name: &str) -> bool {
    let by_name: HashMap<&str, &Proxy> = groups.iter().map(|group| (group.name.as_str(), group)).collect();
    let mut seen = HashSet::new();
    rules.iter().any(|rule| {
        let mut hop = by_name.get(rule.proxy.as_str()).copied();
        while let Some(group) = hop.filter(|group| seen.insert(group.name.as_str())) {
            if group.name == group_name {
                return true;
            }
            hop = group.now.as_deref().and_then(|now| by_name.get(now).copied());
        }
        false
    })
}

/// A pick in a group no rule reaches only carries traffic once the first `select` group listing that group
/// points at it. Returns that `select` group, whose connections are then stale.
async fn follow_group_selection(group_name: &str) -> Option<std::string::String> {
    if !Config::verge()
        .await
        .data_arc()
        .auto_switch_selector_group
        .unwrap_or(false)
    {
        return None;
    }
    if Config::clash()
        .await
        .data_arc()
        .get_mode()
        .is_some_and(|mode| mode != "rule")
    {
        return None;
    }
    let selector = {
        let runtime = Config::runtime().await.latest_arc();
        let groups = runtime.config.as_ref()?.get("proxy-groups")?.as_sequence()?;
        parent_selector(groups, group_name)?.to_owned()
    };

    let mihomo = handle::Handle::mihomo();
    let groups = mihomo.get_groups().await.ok()?.proxies;
    let current = groups.iter().find(|group| group.name == selector)?;
    // The runtime config can lag the core, which alone knows what this group is now.
    if current.proxy_type != ProxyType::Selector {
        return None;
    }
    if current.now.as_deref() == Some(group_name)
        || rules_reach(&groups, &mihomo.get_rules().await.ok()?.rules, group_name)
    {
        return None;
    }
    if let Err(err) = mihomo.select_node_for_group(&selector, group_name).await {
        logging!(warn, Type::Core, "Failed to point {selector} at {group_name}: {err:#}");
        return None;
    }
    if let Err(error) = crate::config::profiles::record_selected_node(&selector, group_name).await {
        logging!(
            warn,
            Type::Config,
            "Failed to persist proxy selection for {selector}: {error:#}"
        );
    }
    Some(selector)
}

/// OrigamiVPN: whether a switch closes connections. Only a real change does, and only while
/// "close connections on switch" is on (our default).
fn closes_after_switch(enabled: bool, previous: Option<&str>, next: &str) -> bool {
    enabled && previous.is_some_and(|previous| !previous.is_empty() && previous != next)
}

/// OrigamiVPN: the connections that went through the switched groups, so they reconnect through the
/// new server. Matching the previous server instead (as upstream does) also cut every other service
/// that shared it, for example Discord when the blocked-sites group left Auto.
fn connections_through<'a>(
    groups: &'a [std::string::String],
    connections: &'a [tauri_plugin_mihomo::models::Connection],
) -> impl Iterator<Item = &'a str> {
    connections
        .iter()
        .filter(move |connection| connection.chains.iter().any(|chain| groups.contains(chain)))
        .map(|connection| connection.id.as_str())
}

async fn close_connections_through(groups: Vec<std::string::String>) {
    let mihomo = handle::Handle::mihomo();
    let connections = match mihomo.get_connections().await {
        Ok(connections) => connections.connections.unwrap_or_default(),
        Err(error) => {
            logging!(warn, Type::Core, "Failed to read connections after a switch: {error}");
            return;
        }
    };
    futures::future::join_all(connections_through(&groups, &connections).map(|id| async move {
        if let Err(error) = mihomo.close_connection(id).await {
            logging!(
                warn,
                Type::Core,
                "Failed to close connection {id} after a switch: {error}"
            );
        }
    }))
    .await;
}

/// One path for every server switch, from the window and from the tray: select (or unfix) in the
/// core, remember it in the profile, refresh the window and the tray, and close the connections
/// that went through the group.
pub async fn switch_proxy_node(group_name: &str, proxy_name: &str, unfix: bool) -> Result<()> {
    let mihomo = handle::Handle::mihomo();
    let close_enabled = Config::verge().await.data_arc().auto_close_connection.unwrap_or(true);
    // Read before switching: afterwards the core already reports the new choice.
    let previous = if close_enabled {
        match mihomo.get_proxy_by_name(group_name).await {
            Ok(group) => group.now,
            Err(error) => {
                logging!(
                    warn,
                    Type::Core,
                    "Failed to read the current choice of {group_name}: {error}"
                );
                None
            }
        }
    } else {
        None
    };

    if unfix {
        mihomo.unfixed_proxy(group_name).await?;
    } else {
        mihomo.select_node_for_group(group_name, proxy_name).await?;
    }

    let saved = if unfix {
        crate::config::profiles::forget_selected_node(group_name).await
    } else {
        crate::config::profiles::record_selected_node(group_name, proxy_name).await
    };
    // The core selection is already applied; persistence failure must not report it as failed.
    if let Err(error) = saved {
        logging!(
            warn,
            Type::Config,
            "Failed to remember the choice of {group_name}: {error:#}"
        );
    }

    let mut stale_groups = Vec::new();
    if closes_after_switch(close_enabled, previous.as_deref(), proxy_name) {
        stale_groups.push(std::string::String::from(group_name));
    }
    if !unfix
        && let Some(followed) = follow_group_selection(group_name).await
        && close_enabled
    {
        stale_groups.push(followed);
    }
    announce(Refresh::Proxies);

    if !stale_groups.is_empty() {
        AsyncHandler::spawn(move || close_connections_through(stale_groups));
    }
    if let Err(error) = tray::Tray::global().update_menu().await {
        logging!(warn, Type::Tray, "Failed to refresh the tray after a switch: {error:#}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_first_select_group_follows_a_group() -> Result<()> {
        let groups: Vec<serde_yaml_ng::Value> = serde_yaml_ng::from_str(
            "
- { name: GLOBAL, type: select, proxies: [Auto, Proxy, Direct] }
- { name: Auto, type: url-test, proxies: [Node] }
- { name: Proxy, type: select, proxies: [Auto, Node] }
- { name: Direct, type: select, proxies: [DIRECT, Auto] }
",
        )?;

        assert_eq!(parent_selector(&groups, "Auto"), Some("Proxy"));
        assert_eq!(parent_selector(&groups, "Proxy"), None);
        Ok(())
    }

    #[test]
    fn rules_reach_the_groups_on_their_current_path() -> Result<()> {
        let groups: Vec<Proxy> = serde_yaml_ng::from_str(
            "
- { name: Proxy, type: Selector, now: Auto }
- { name: Auto, type: URLTest, now: Node }
- { name: Spare, type: Selector, now: Node }
",
        )?;
        let rules: Vec<Rule> = serde_yaml_ng::from_str("[{ proxy: DIRECT }, { proxy: Proxy }]")?;

        assert!(rules_reach(&groups, &rules, "Auto"));
        assert!(!rules_reach(&groups, &rules, "Spare"));
        Ok(())
    }
}

#[cfg(test)]
mod switch_tests {
    use super::{closes_after_switch, connections_through};
    use tauri_plugin_mihomo::models::Connection;

    fn connection(id: &str, chains: &[&str]) -> anyhow::Result<Connection> {
        Ok(serde_json::from_value(serde_json::json!({
            "id": id,
            "chains": chains,
            "metadata": {},
            "upload": 0,
            "download": 0,
            "start": "2026-11-13T00:00:00Z",
            "rule": "",
            "rulePayload": "",
        }))?)
    }

    #[test]
    fn closes_only_the_connections_of_the_switched_group() -> anyhow::Result<()> {
        let connections = [
            connection("site", &["🇫🇮 Finland", "🎲 Auto", "🚫 Blocked"])?,
            connection("voice", &["🇫🇮 Finland", "🎲 Auto", "💬 Discord"])?,
        ];
        let groups = ["🚫 Blocked".to_owned()];
        let closed: Vec<&str> = connections_through(&groups, &connections).collect();
        assert_eq!(closed, vec!["site"]);
        Ok(())
    }

    #[test]
    fn closes_only_after_a_real_change_and_when_enabled() {
        assert!(closes_after_switch(true, Some("🎲 Auto"), "🇩🇪 Germany"));
        assert!(!closes_after_switch(true, Some("🇩🇪 Germany"), "🇩🇪 Germany"));
        assert!(!closes_after_switch(true, None, "🇩🇪 Germany"));
        assert!(!closes_after_switch(true, Some(""), "🇩🇪 Germany"));
        assert!(!closes_after_switch(false, Some("🎲 Auto"), "🇩🇪 Germany"));
    }
}
