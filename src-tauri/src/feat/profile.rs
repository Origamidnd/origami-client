use crate::core::notify::NoticeStatus;
use crate::core::notify::{Refresh, announce};
use crate::{
    cmd,
    config::{Config, PrfItem, PrfOption, profiles::profiles_update_item_safe},
    core::{CoreManager, handle, tray, validate::ValidationOutcome},
    utils::{
        dirs,
        help::{mask_err, mask_url},
    },
};
use anyhow::{Result, bail};
use clash_verge_logging::{Type, logging};
use smartstring::alias::String;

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

/// OrigamiVPN: whether a switch closes connections. Only a real change does, and only while
/// "close connections on switch" is on (our default).
fn closes_after_switch(enabled: bool, previous: Option<&str>, next: &str) -> bool {
    enabled && previous.is_some_and(|previous| !previous.is_empty() && previous != next)
}

/// OrigamiVPN: the connections that went through the switched group, so they reconnect through the
/// new server. Matching the previous server instead (as upstream does) also cut every other service
/// that shared it, for example Discord when the blocked-sites group left Auto.
fn connections_through<'a>(
    group_name: &'a str,
    connections: &'a [tauri_plugin_mihomo::models::Connection],
) -> impl Iterator<Item = &'a str> {
    connections
        .iter()
        .filter(move |connection| connection.chains.iter().any(|chain| chain == group_name))
        .map(|connection| connection.id.as_str())
}

async fn close_connections_through(group_name: std::string::String) {
    let mihomo = handle::Handle::mihomo();
    let connections = match mihomo.get_connections().await {
        Ok(connections) => connections.connections.unwrap_or_default(),
        Err(error) => {
            logging!(warn, Type::Core, "Failed to read connections after a switch: {error}");
            return;
        }
    };
    futures::future::join_all(connections_through(&group_name, &connections).map(|id| async move {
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
/// that went through the group (from upstream 05a6e9a6, with our closing rule).
pub async fn switch_proxy_node(group_name: &str, proxy_name: &str, unfix: bool) -> Result<()> {
    let mihomo = handle::Handle::mihomo();
    let close_enabled = Config::verge().await.latest_arc().auto_close_connection.unwrap_or(true);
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
    // The core is already switched: what the profile holds only matters for the next core start.
    if let Err(error) = saved {
        logging!(
            warn,
            Type::Config,
            "Failed to remember the choice of {group_name}: {error:#}"
        );
    }
    announce(Refresh::Proxies);

    if closes_after_switch(close_enabled, previous.as_deref(), proxy_name) {
        let group_name = std::string::String::from(group_name);
        crate::process::AsyncHandler::spawn(move || close_connections_through(group_name));
    }
    if let Err(error) = tray::Tray::global().update_menu().await {
        logging!(warn, Type::Tray, "Failed to refresh the tray after a switch: {error:#}");
    }
    Ok(())
}

async fn should_update_profile(uid: &String, ignore_auto_update: bool) -> Result<Option<(String, Option<PrfOption>)>> {
    let profiles = Config::profiles().await;
    let profiles = profiles.latest_arc();
    let item = profiles.get_item(uid)?;
    let is_remote = item.itype.as_ref().is_some_and(|s| s == "remote");

    if !is_remote {
        logging!(info, Type::Config, "[订阅更新] 不是远程订阅，跳过更新");
        Ok(None)
    } else if item.url.is_none() {
        logging!(warn, Type::Config, "[订阅更新] 缺少URL，无法更新");
        bail!("failed to get the profile item url");
    } else if !ignore_auto_update && !item.option.as_ref().and_then(|o| o.allow_auto_update).unwrap_or(true) {
        logging!(info, Type::Config, "[订阅更新] 禁止自动更新，跳过更新");
        Ok(None)
    } else {
        logging!(
            info,
            Type::Config,
            "[订阅更新] 远程订阅，URL: {}",
            mask_url(
                item.url
                    .as_ref()
                    .ok_or_else(|| anyhow::anyhow!("Profile URL is None"))?
            )
        );
        Ok(Some((
            item.url.clone().ok_or_else(|| anyhow::anyhow!("Profile URL is None"))?,
            item.option.clone(),
        )))
    }
}

#[tracing::instrument(skip_all, level = "info", fields(uid = %uid, strategy = tracing::field::Empty, configured_elapsed = tracing::field::Empty, clash_elapsed = tracing::field::Empty, system_elapsed = tracing::field::Empty))]
async fn perform_profile_update(
    uid: &String,
    url: &String,
    opt: Option<&PrfOption>,
    option: Option<&PrfOption>,
    is_mannual_trigger: bool,
) -> Result<()> {
    let merged_opt = PrfOption::merge(opt, option);
    let profiles = Config::profiles().await;
    let profiles_arc = profiles.latest_arc();
    let profile_name = profiles_arc
        .get_item(uid)
        .ok()
        .and_then(|item| item.name.clone())
        .unwrap_or_else(|| String::from("UnKnown Profile"));

    #[derive(Clone, Copy)]
    enum Strategy {
        Configured,
        Clash,
        System,
    }

    let result = crate::utils::retry::try_strategies_until(
        Strategy::Configured,
        [Strategy::Clash, Strategy::System],
        crate::config::is_device_refusal,
        |strategy| {
            let mut options = merged_opt.clone();
            async move {
                let (name, success, failure) = match strategy {
                    Strategy::Configured => (
                        "configured",
                        "[订阅更新] 更新订阅配置成功",
                        "[订阅更新] 直接更新失败: {}，尝试使用Clash代理更新",
                    ),
                    Strategy::Clash => (
                        "clash",
                        "[订阅更新] 使用 Clash代理 更新订阅配置成功",
                        "[订阅更新] Clash代理更新失败: {}，尝试使用系统代理更新",
                    ),
                    Strategy::System => (
                        "system",
                        "[订阅更新] 使用 系统代理 更新订阅配置成功",
                        "[订阅更新] 系统代理更新失败: {}，所有重试均已失败",
                    ),
                };
                match strategy {
                    Strategy::Configured => {}
                    Strategy::Clash | Strategy::System => {
                        let option = options.get_or_insert_with(PrfOption::default);
                        option.self_proxy = Some(matches!(strategy, Strategy::Clash));
                        option.with_proxy = Some(matches!(strategy, Strategy::System));
                    }
                }
                tracing::Span::current().record("strategy", name);
                let started = std::time::Instant::now();
                let result = PrfItem::from_url(url, None, None, options.as_ref()).await;
                let elapsed_field = match strategy {
                    Strategy::Configured => "configured_elapsed",
                    Strategy::Clash => "clash_elapsed",
                    Strategy::System => "system_elapsed",
                };
                tracing::Span::current().record(elapsed_field, tracing::field::debug(started.elapsed()));
                match &result {
                    Ok(_) => logging!(info, Type::Config, "{success}"),
                    Err(error) => logging!(
                        warn,
                        Type::Config,
                        "{}",
                        failure.replace("{}", &mask_err(&format!("{error:#}")))
                    ),
                }
                result
            }
        },
    )
    .await;
    let last_err = match result {
        Ok((strategy, mut item)) => {
            // A persistence error must not replay a successful download with another transport.
            profiles_update_item_safe(uid, &mut item).await?;
            if !matches!(strategy, Strategy::Configured) {
                handle::Handle::notice(NoticeStatus::UpdateWithClashProxy, profile_name.as_str());
            }
            return Ok(());
        }
        Err(error) => error,
    };

    // OrigamiVPN: the window explains a device refusal itself; this notice would repeat it in English.
    let device_refused = crate::config::is_device_refusal(&last_err);
    let last_err = mask_err(&last_err.to_string());
    if is_mannual_trigger && !device_refused {
        handle::Handle::notice(
            NoticeStatus::UpdateFailedEvenWithClash,
            format!("{profile_name} - {last_err}"),
        );
    }
    bail!(last_err)
}

/// OrigamiVPN: the current profile's file before an update, so a subscription the core rejects
/// (a broken template or a panel error page) cannot replace the last working one.
async fn snapshot_profile_file(uid: &String) -> Option<(std::path::PathBuf, Vec<u8>)> {
    let file = Config::profiles().await.latest_arc().get_item(uid).ok()?.file.clone()?;
    let path = dirs::app_profiles_dir().ok()?.join(file.as_str());
    let bytes = tokio::fs::read(&path).await.ok()?;
    Some((path, bytes))
}

#[tracing::instrument(skip_all, level = "info", fields(uid = %uid, manual = is_mannual_trigger))]
pub async fn update_profile(uid: &String, option: Option<&PrfOption>, is_mannual_trigger: bool) -> Result<()> {
    let url_opt = should_update_profile(uid, is_mannual_trigger).await?;
    let was_current = Config::profiles().await.latest_arc().current.as_ref() == Some(uid);
    let previous = if was_current && url_opt.is_some() {
        snapshot_profile_file(uid).await
    } else {
        None
    };

    let profile_persisted = match url_opt {
        Some((url, opt)) => {
            perform_profile_update(uid, &url, opt.as_ref(), option, is_mannual_trigger).await?;
            true
        }
        None => false,
    };
    let profiles = Config::profiles().await;
    let is_current = profiles.latest_arc().current.as_ref() == Some(uid);
    let should_refresh = is_current || (!profile_persisted && is_mannual_trigger);

    if should_refresh {
        logging!(debug, Type::Config, "[订阅更新] 更新内核配置");
        match CoreManager::global().update_config_with_force(is_mannual_trigger).await {
            Ok(outcome) if outcome.is_valid() => {
                announce(Refresh::Clash);
                if profile_persisted {
                    super::rule_lists::recheck_after_subscription_update();
                }
            }
            Ok(outcome @ (ValidationOutcome::Skipped { .. } | ValidationOutcome::Busy)) if !is_mannual_trigger => {
                logging!(info, Type::Config, "[订阅更新] 本次配置刷新已跳过: {}", outcome);
            }
            Ok(outcome @ ValidationOutcome::Invalid { .. }) if profile_persisted && previous.is_some() => {
                let message = mask_err(&outcome.to_string());
                if let Some((path, bytes)) = previous {
                    logging!(
                        warn,
                        Type::Config,
                        "[订阅更新] core rejected the new subscription, restoring the previous file: {}",
                        message
                    );
                    // The core never applied the rejected config (the validation draft was rolled
                    // back), so it still runs the previous one: putting the file back is enough. A
                    // reload here would cut connections and reset Auto on every scheduled update
                    // for as long as the panel serves the broken subscription.
                    if let Err(err) = tokio::fs::write(&path, bytes).await {
                        let failed = format!("{message}; the previous file could not be put back: {err}");
                        logging!(error, Type::Config, "[订阅更新] {}", failed);
                        handle::Handle::notice(NoticeStatus::UpdateFailed, failed.as_str());
                        bail!(failed);
                    }
                    logging!(info, Type::Config, "[订阅更新] previous subscription file back");
                    announce(Refresh::Clash);
                }
                handle::Handle::notice(NoticeStatus::OrigamiProfileKept, message.as_str());
                bail!(message);
            }
            result => {
                let message = match result {
                    Ok(outcome) => outcome.to_string(),
                    Err(err) => err.to_string(),
                };
                let message = mask_err(&message);
                let message = if profile_persisted {
                    format!("订阅已保存，但未能确认已应用到内核: {message}")
                } else {
                    message
                };
                logging!(error, Type::Config, "[订阅更新] 更新失败: {}", message);
                handle::Handle::notice(NoticeStatus::UpdateFailed, message.as_str());
                bail!(message);
            }
        }
    }

    Ok(())
}

/// 增强配置
pub async fn enhance_profiles() -> Result<ValidationOutcome> {
    CoreManager::global().update_config_forced().await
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
        let closed: Vec<&str> = connections_through("🚫 Blocked", &connections).collect();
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
