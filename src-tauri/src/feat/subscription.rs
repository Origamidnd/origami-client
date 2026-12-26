use crate::{
    config::{
        Config, PrfOption, download_subscription, prepare_remote_refresh, profiles::save_remote_refresh,
        subscription_proxy,
    },
    core::{
        CoreManager, handle,
        notify::{NoticeStatus, Refresh, announce},
        validate::ValidationOutcome,
    },
    utils::{
        dirs,
        help::{mask_err, mask_url},
        network::ProxyType,
    },
};
use anyhow::{Result, bail};
use clash_verge_logging::{Type, logging};
use std::time::Duration;
use tokio::time::{Instant, sleep};
use tristr::alias::String;

async fn should_update_profile(uid: &str, ignore_auto_update: bool) -> Result<Option<(String, Option<PrfOption>)>> {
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
    uid: &str,
    url: &str,
    profile_options: Option<&PrfOption>,
    overrides: Option<&PrfOption>,
) -> Result<()> {
    let options = PrfOption::merge(profile_options, overrides);
    let options = options.as_ref();
    let configured_proxy = subscription_proxy(options);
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

    let result = clash_verge_task::retry::try_strategies_until(
        Strategy::Configured,
        [Strategy::Clash, Strategy::System],
        crate::config::is_device_refusal,
        |strategy| async move {
            let (name, proxy, elapsed_field, success, failure) = match strategy {
                Strategy::Configured => (
                    "configured",
                    configured_proxy,
                    "configured_elapsed",
                    "[订阅更新] 更新订阅配置成功",
                    "[订阅更新] 直接更新失败: {}，尝试使用Clash代理更新",
                ),
                Strategy::Clash => (
                    "clash",
                    ProxyType::Localhost,
                    "clash_elapsed",
                    "[订阅更新] 使用 Clash代理 更新订阅配置成功",
                    "[订阅更新] Clash代理更新失败: {}，尝试使用系统代理更新",
                ),
                Strategy::System => (
                    "system",
                    ProxyType::System,
                    "system_elapsed",
                    "[订阅更新] 使用 系统代理 更新订阅配置成功",
                    "[订阅更新] 系统代理更新失败: {}，所有重试均已失败",
                ),
            };
            tracing::Span::current().record("strategy", name);
            let started = std::time::Instant::now();
            let result = download_subscription(url, options, proxy).await;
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
        },
    )
    .await;
    let last_err = match result {
        Ok((strategy, downloaded)) => {
            // A persistence error must not replay a successful download with another transport.
            let profiles = Config::profiles().await;
            let snapshot = profiles.latest_arc();
            let current = snapshot.get_item(uid)?;
            anyhow::ensure!(
                current.itype.as_deref() == Some("remote") && current.url.as_deref() == Some(url),
                "profile source changed during refresh"
            );
            let refresh = prepare_remote_refresh(downloaded, options).await?;
            save_remote_refresh(uid, url, refresh).await?;
            if !matches!(strategy, Strategy::Configured) {
                handle::Handle::notice(NoticeStatus::UpdateWithClashProxy, profile_name.as_str());
            }
            return Ok(());
        }
        Err(error) => error,
    };

    // OrigamiVPN: the window explains a device refusal itself; this notice would repeat it in English.
    bail!(mask_err(&last_err.to_string()))
}

// A core start holds the config, on Windows 10 for more than 15 s.
const BUSY_WAIT: Duration = Duration::from_secs(45);
const BUSY_STEP: Duration = Duration::from_millis(250);

/// OrigamiVPN: the new servers are already saved, so a busy core is waited for. Giving up at once
/// left a renewed subscription without its servers when the update met the start of the app.
pub(crate) async fn apply_when_free<F, Fut>(apply: F) -> Result<ValidationOutcome>
where
    F: Fn() -> Fut,
    Fut: Future<Output = Result<ValidationOutcome>>,
{
    let give_up_at = Instant::now() + BUSY_WAIT;
    loop {
        let outcome = apply().await?;
        if !matches!(outcome, ValidationOutcome::Busy) || Instant::now() >= give_up_at {
            return Ok(outcome);
        }
        sleep(BUSY_STEP).await;
    }
}

// The network may only be coming up right after the start.
const CURE_FIRST: Duration = Duration::from_secs(10);
const CURE_LONGEST: Duration = Duration::from_secs(5 * 60);

/// OrigamiVPN: the app has started on a subscription file that could not be read or was cut, and no
/// good copy was there. Downloads it again until the core has servers.
pub async fn cure_broken_subscription() {
    if Config::is_subscription_whole().await {
        return;
    }
    let Some(uid) = Config::profiles().await.latest_arc().current.clone() else {
        return;
    };
    logging!(
        warn,
        Type::Config,
        "the subscription file is damaged, downloading it again"
    );
    cure(
        || async {
            let is_current = Config::profiles().await.latest_arc().current.as_ref() == Some(&uid);
            !is_current || handle::Handle::global().is_exiting() || Config::is_subscription_whole().await
        },
        || update_profile(&uid, None, false),
        || async {
            let runtime = Config::runtime().await.latest_arc();
            runtime
                .config
                .as_ref()
                .is_some_and(crate::config::coverage::can_protect)
        },
    )
    .await;
}

async fn cure<O, OF, D, DF, W, WF>(is_over: O, download: D, works: W)
where
    O: Fn() -> OF,
    OF: Future<Output = bool>,
    D: Fn() -> DF,
    DF: Future<Output = Result<()>>,
    W: Fn() -> WF,
    WF: Future<Output = bool>,
{
    let mut pause = CURE_FIRST;
    loop {
        sleep(pause).await;
        if is_over().await {
            return;
        }
        match download().await {
            // A subscription may have no rule for everything else by design: then it is as it should be.
            Ok(()) if works().await => return,
            Ok(()) => {}
            Err(error) => logging!(
                warn,
                Type::Config,
                "the damaged subscription is not downloaded yet: {}",
                mask_err(&format!("{error:#}"))
            ),
        }
        pause = (pause * 2).min(CURE_LONGEST);
    }
}

/// OrigamiVPN: the current profile's file before an update, so a subscription the core rejects
/// (a broken template or a panel error page) cannot replace the last working one.
async fn snapshot_profile_file(uid: &str) -> Option<(std::path::PathBuf, Vec<u8>)> {
    let file = Config::profiles().await.latest_arc().get_item(uid).ok()?.file.clone()?;
    let path = dirs::app_profiles_dir().ok()?.join(file.as_str());
    let bytes = tokio::fs::read(&path).await.ok()?;
    Some((path, bytes))
}

/// The window knows this text (src/origami/errors.ts).
pub const PREVIOUS_KEPT: &str = "subscription rejected, the previous one is kept";

#[tracing::instrument(skip_all, level = "info", fields(uid = %uid, manual = is_manual_trigger))]
pub async fn update_profile(uid: &str, option: Option<&PrfOption>, is_manual_trigger: bool) -> Result<()> {
    let subscription = should_update_profile(uid, is_manual_trigger).await?;
    let was_current = Config::profiles().await.latest_arc().current.as_deref() == Some(uid);
    let previous = if was_current && subscription.is_some() {
        snapshot_profile_file(uid).await
    } else {
        None
    };

    let profile_persisted = match subscription {
        Some((url, profile_options)) => {
            perform_profile_update(uid, &url, profile_options.as_ref(), option).await?;
            true
        }
        None => false,
    };
    let profiles = Config::profiles().await;
    let is_current = profiles.latest_arc().current.as_deref() == Some(uid);
    let should_refresh = is_current || (!profile_persisted && is_manual_trigger);

    if should_refresh {
        logging!(debug, Type::Config, "[订阅更新] 更新内核配置");
        match apply_when_free(|| CoreManager::global().update_config_with_force(is_manual_trigger)).await {
            Ok(outcome) if outcome.is_valid() => {
                announce(Refresh::Clash);
                if profile_persisted {
                    super::rule_lists::recheck_after_subscription_update();
                }
            }
            Ok(outcome @ (ValidationOutcome::Skipped { .. } | ValidationOutcome::Busy)) if !is_manual_trigger => {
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
                    if let Err(err) = crate::utils::help::write_atomic(&path, &bytes).await {
                        let failed = format!("{message}; the previous file could not be put back: {err}");
                        logging!(error, Type::Config, "[订阅更新] {}", failed);
                        handle::Handle::notice(NoticeStatus::UpdateFailed, failed.as_str());
                        bail!(failed);
                    }
                    logging!(info, Type::Config, "[订阅更新] previous subscription file back");
                    announce(Refresh::Clash);
                }
                // The window says it itself to a person who pressed the button (src/origami/errors.ts).
                if is_manual_trigger {
                    bail!("{PREVIOUS_KEPT}: {message}");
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
                logging!(
                    error,
                    Type::Config,
                    "[订阅更新] 更新失败, saved: {}: {}",
                    profile_persisted,
                    message
                );
                let notice = if profile_persisted {
                    clash_verge_i18n::t!("subscription.savedNotApplied").into_owned()
                } else {
                    message.to_string()
                };
                if is_manual_trigger {
                    bail!(notice);
                }
                handle::Handle::notice(NoticeStatus::UpdateFailed, notice);
                bail!(message);
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test(start_paused = true)]
    async fn an_update_waits_for_the_core_that_is_still_starting() -> Result<()> {
        let asked = AtomicUsize::new(0);
        let outcome = apply_when_free(|| async {
            Ok(if asked.fetch_add(1, Ordering::Relaxed) < 20 {
                ValidationOutcome::Busy
            } else {
                ValidationOutcome::Valid
            })
        })
        .await?;
        assert!(outcome.is_valid());
        Ok(())
    }

    #[tokio::test(start_paused = true)]
    async fn a_damaged_subscription_is_downloaded_until_it_works() {
        let asked = AtomicUsize::new(0);
        let started = Instant::now();
        cure(
            || async { false },
            || async {
                match asked.fetch_add(1, Ordering::Relaxed) {
                    0..3 => bail!("no internet yet"),
                    _ => Ok(()),
                }
            },
            // The first download brings nothing useful.
            || async { asked.load(Ordering::Relaxed) > 4 },
        )
        .await;
        assert_eq!(asked.load(Ordering::Relaxed), 5);
        assert_eq!(started.elapsed(), CURE_FIRST * (1 + 2 + 4 + 8 + 16));
    }

    #[tokio::test(start_paused = true)]
    async fn a_subscription_cured_by_the_person_is_left_alone() {
        let asked = AtomicUsize::new(0);
        cure(
            || async { true },
            || async {
                asked.fetch_add(1, Ordering::Relaxed);
                Ok(())
            },
            || async { false },
        )
        .await;
        assert_eq!(asked.load(Ordering::Relaxed), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn an_update_does_not_wait_forever() -> Result<()> {
        let started = Instant::now();
        let outcome = apply_when_free(|| async { Ok(ValidationOutcome::Busy) }).await?;
        assert!(matches!(outcome, ValidationOutcome::Busy));
        assert!(started.elapsed() >= BUSY_WAIT);
        Ok(())
    }

    #[tokio::test(start_paused = true)]
    async fn a_refused_config_is_reported_at_once() -> Result<()> {
        let started = Instant::now();
        let outcome = apply_when_free(|| async { Ok(ValidationOutcome::invalid_from_message("bad config")) }).await?;
        assert!(matches!(outcome, ValidationOutcome::Invalid { .. }));
        assert!(started.elapsed().is_zero());
        Ok(())
    }
}
