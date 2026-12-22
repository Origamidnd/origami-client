use crate::core::notify::NoticeStatus;
use anyhow::Result;
use std::time::Duration;
use tauri::Url;
use tristr::alias::String;

use crate::{
    config::{Config, FETCH_FAILED, PrfItem, build_remote_profile, profiles},
    core::{CoreManager, handle, timer::Timer},
    utils::help,
};
use clash_verge_logging::{Type, logging, logging_error};
use clash_verge_subscription::decode_subscription_link;
use parking_lot::Mutex;

const SECOND_TRY_AFTER: Duration = Duration::from_secs(4);

/// OrigamiVPN: added by a link and not yet settled by a window, which may still be opening.
static NEW_SUBSCRIPTION: Mutex<Option<String>> = Mutex::new(None);

pub(crate) fn take_new_subscription() -> Option<String> {
    NEW_SUBSCRIPTION.lock().take()
}

pub(super) async fn resolve_scheme(param: &str) -> Result<()> {
    let param_str = if param.starts_with("[") && param.len() > 4 {
        param
            .get(2..param.len() - 2)
            .ok_or_else(|| anyhow::anyhow!("Invalid string slice boundaries"))?
    } else {
        param
    };
    let masked_deep_link = help::mask_url(param_str);

    logging!(debug, Type::Config, "received deep link: {masked_deep_link}");

    let link_parsed = Url::parse(param_str)
        .map_err(|e| anyhow::anyhow!("failed to parse deep link: {e:?}, param: {masked_deep_link}"))?;

    let Some(link) = decode_subscription_link(&link_parsed) else {
        logging!(
            warn,
            Type::Config,
            "missing url parameter in deep link: {masked_deep_link}"
        );
        return Ok(());
    };

    let name = link.name.map(String::from);
    import_subscription(&link.url, name.as_ref()).await;
    Ok(())
}

/// The core that starts or restarts takes the network away for a few seconds, and the link may come right then.
async fn with_second_try<T, F>(attempt: impl Fn() -> F) -> Result<T>
where
    F: Future<Output = Result<T>>,
{
    match attempt().await {
        Err(e) if e.to_string() == FETCH_FAILED => {
            logging!(warn, Type::Config, "no answer for the link, trying once more");
            tokio::time::sleep(SECOND_TRY_AFTER).await;
            attempt().await
        }
        result => result,
    }
}

async fn import_subscription(url: &str, name: Option<&String>) {
    let had_current_profile = {
        let profiles = Config::profiles().await;
        profiles.latest_arc().current.is_some()
    };

    let Some(mut item) = fetch_profile_item(url, name).await else {
        return;
    };

    let uid = item.uid.clone().unwrap_or_default();
    if let Err(e) = profiles::append_profile(&mut item).await {
        logging!(
            error,
            Type::Config,
            "failed to import subscription url: {}",
            help::mask_err(&format!("{e:#}"))
        );
        Config::profiles().await.discard();
        handle::Handle::notice(NoticeStatus::ImportSubUrlError, help::mask_err(&e.to_string()));
        return;
    }

    if let Err(e) = profiles::save_committed_profiles().await {
        logging!(error, Type::Config, "failed to save imported subscription: {e:#}");
        handle::Handle::notice(NoticeStatus::ImportSubUrlError, e.to_string());
        return;
    }
    logging_error!(Type::Timer, Timer::global().refresh().await);
    // OrigamiVPN: the window takes it, then switches to the new subscription or asks about it.
    *NEW_SUBSCRIPTION.lock() = Some(uid.clone());
    handle::Handle::notice(NoticeStatus::ImportSubUrlOk, "");

    post_import_updates(&uid, had_current_profile).await;
}

async fn fetch_profile_item(url: &str, name: Option<&String>) -> Option<PrfItem> {
    match with_second_try(|| build_remote_profile(url, name, None, None)).await {
        Ok(item) => Some(item),
        Err(e) => {
            let message = help::mask_err(&format!("{e:#}"));
            logging!(error, Type::Config, "failed to parse profile from url: {message}");
            // With its causes: the window explains them in plain words.
            handle::Handle::notice(NoticeStatus::ImportSubUrlError, message);
            None
        }
    }
}

async fn post_import_updates(uid: &str, had_current_profile: bool) {
    handle::Handle::refresh_verge();
    handle::Handle::notify_profile_changed(uid);

    let should_update_core = if uid.is_empty() || had_current_profile {
        false
    } else {
        let profiles = Config::profiles().await;
        profiles.latest_arc().current.as_deref() == Some(uid)
    };

    if should_update_core {
        refresh_core_config().await;
    }
}

async fn refresh_core_config() {
    logging!(
        info,
        Type::Config,
        "Deep link import set current profile; refreshing core config"
    );
    match crate::feat::apply_when_free(|| CoreManager::global().update_config_forced()).await {
        Ok(outcome) if outcome.is_valid() => handle::Handle::refresh_clash(),
        Ok(outcome) => {
            let message = outcome.to_string();
            logging!(warn, Type::Config, "Apply config failed: {}", message);
            handle::Handle::notice(NoticeStatus::ConfigValidateError, message);
        }
        Err(err) => {
            logging!(error, Type::Config, "Apply config error: {err:#}");
            handle::Handle::notice(NoticeStatus::UpdateFailed, format!("{err}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{FETCH_FAILED, NEW_SUBSCRIPTION, take_new_subscription, with_second_try};
    use anyhow::anyhow;
    use std::cell::Cell;

    #[tokio::test(start_paused = true)]
    async fn no_answer_is_asked_once_more_and_a_refusal_is_not() {
        let tries = Cell::new(0);
        let late = with_second_try(|| async {
            tries.set(tries.get() + 1);
            if tries.get() == 1 {
                Err(anyhow!("dns error").context(FETCH_FAILED))
            } else {
                Ok("profile")
            }
        });
        assert_eq!(late.await.ok(), Some("profile"));
        assert_eq!(tries.get(), 2);

        tries.set(0);
        let refused = with_second_try(|| async {
            tries.set(tries.get() + 1);
            Err::<(), _>(anyhow!("{FETCH_FAILED} with status 403 Forbidden"))
        });
        assert!(refused.await.is_err());
        assert_eq!(tries.get(), 1);
    }

    #[test]
    fn a_new_subscription_waits_for_a_window_and_is_given_once() {
        *NEW_SUBSCRIPTION.lock() = Some("R1".into());
        assert_eq!(take_new_subscription().as_deref(), Some("R1"));
        assert_eq!(take_new_subscription(), None);
    }
}
