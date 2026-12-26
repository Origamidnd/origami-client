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

    let profiles = Config::profiles().await.latest_arc();
    match step_for(&link.url, profiles.items.as_deref().unwrap_or_default()) {
        Step::Add => {
            let name = link.name.map(String::from);
            import_subscription(&link.url, name.as_ref()).await;
        }
        Step::Update(uid) => update_known(&uid).await,
        Step::Ask(host) => {
            logging!(info, Type::Config, "the link leads to another server, asking about it");
            *FOREIGN_LINK.lock() = Some(ForeignLink {
                host,
                url: link.url.into_owned(),
            });
            crate::utils::server::restore_window();
            handle::Handle::notice(NoticeStatus::ImportSubUrlForeign, "");
        }
        Step::Refuse => {
            handle::Handle::notice(NoticeStatus::ImportSubUrlError, "invalid subscription url");
        }
    }
    Ok(())
}

/// A link of someone else's server. Any web page can open one, so nothing is asked of that server
/// and nothing is added before the person agrees.
struct ForeignLink {
    host: std::string::String,
    url: std::string::String,
}

static FOREIGN_LINK: Mutex<Option<ForeignLink>> = Mutex::new(None);

#[derive(Debug, PartialEq, Eq)]
enum Step {
    Add,
    /// It is in the list already: the same entry gets fresh data, not a twin.
    Update(String),
    Ask(std::string::String),
    Refuse,
}

fn step_for(link: &str, items: &[PrfItem]) -> Step {
    let Some(url) = subscription_url(link) else {
        return Step::Refuse;
    };
    let known = items.iter().find(|item| {
        let same = item
            .url
            .as_deref()
            .and_then(subscription_url)
            .is_some_and(|it| it == url);
        same && item.itype.as_deref() == Some("remote")
    });
    if let Some(uid) = known.and_then(|item| item.uid.clone()) {
        return Step::Update(uid);
    }
    if crate::utils::device::is_subscription_host(&url) {
        return Step::Add;
    }
    let Some(host) = url.host_str() else {
        return Step::Refuse;
    };
    Step::Ask(
        url.port()
            .map_or_else(|| host.to_owned(), |port| format!("{host}:{port}")),
    )
}

/// Without what makes no difference to the server.
fn subscription_url(link: &str) -> Option<Url> {
    let mut url = Url::parse(link)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"))?;
    url.set_fragment(None);
    let path = url.path().trim_end_matches('/').to_owned();
    url.set_path(&path);
    Some(url)
}

/// The host as it is, not a name the link may carry: that one can say anything.
pub(crate) fn foreign_link_host() -> Option<std::string::String> {
    FOREIGN_LINK.lock().as_ref().map(|link| link.host.clone())
}

/// The answer is about the host the person saw: another link may have come meanwhile.
fn take_foreign_link(host: &str) -> Option<std::string::String> {
    FOREIGN_LINK
        .lock()
        .take_if(|link| link.host == host)
        .map(|link| link.url)
}

pub(crate) async fn answer_foreign_link(host: &str, accept: bool) {
    if let Some(url) = take_foreign_link(host).filter(|_| accept) {
        import_subscription(&url, None).await;
    }
}

async fn update_known(uid: &String) {
    match crate::feat::update_profile(uid, None, true).await {
        Ok(()) => {
            *NEW_SUBSCRIPTION.lock() = Some(uid.clone());
            handle::Handle::notify_profile_changed(uid);
            handle::Handle::notice(NoticeStatus::ImportSubUrlOk, "");
        }
        Err(e) => {
            let message = help::mask_err(&format!("{e:#}"));
            logging!(
                error,
                Type::Config,
                "failed to update the subscription of a link: {message}"
            );
            handle::Handle::notice(NoticeStatus::ImportSubUrlError, message);
        }
    }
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
    use super::{
        FETCH_FAILED, FOREIGN_LINK, ForeignLink, NEW_SUBSCRIPTION, Step, foreign_link_host, step_for,
        take_foreign_link, take_new_subscription, with_second_try,
    };
    use crate::config::PrfItem;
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

    fn entry(uid: &str, url: &str) -> PrfItem {
        PrfItem {
            uid: Some(uid.into()),
            itype: Some("remote".into()),
            url: Some(url.into()),
            ..PrfItem::default()
        }
    }

    #[test]
    fn a_link_to_another_server_is_asked_about_first() {
        assert_eq!(step_for("https://sub.origamivpn.pro/abc", &[]), Step::Add);
        assert_eq!(step_for("https://sub.origamivpn.pro:2096/abc", &[]), Step::Add);
        for (link, host) in [
            ("https://evil.example/sub", "evil.example"),
            ("https://evil.example:8443/sub", "evil.example:8443"),
            ("https://sub.origamivpn.pro@evil.example/abc", "evil.example"),
            (
                "https://sub.origamivpn.pro.evil.example/abc",
                "sub.origamivpn.pro.evil.example",
            ),
            // Ours, but in the clear: anyone on the way can answer instead.
            ("http://sub.origamivpn.pro/abc", "sub.origamivpn.pro"),
        ] {
            assert_eq!(step_for(link, &[]), Step::Ask(host.into()), "{link}");
        }
        for link in ["file:///etc/passwd", "data:text/plain,a", "abc", ""] {
            assert_eq!(step_for(link, &[]), Step::Refuse, "{link}");
        }
    }

    #[test]
    fn a_link_that_is_in_the_list_updates_its_entry() {
        let items = [
            entry("own", "https://sub.origamivpn.pro/abc"),
            entry("other", "https://friend.example/sub?token=1"),
        ];
        for (link, uid) in [
            ("https://sub.origamivpn.pro/abc", "own"),
            ("https://sub.origamivpn.pro/abc/", "own"),
            ("https://sub.origamivpn.pro/abc#name", "own"),
            // Agreed to once already.
            ("https://friend.example/sub?token=1", "other"),
        ] {
            assert_eq!(step_for(link, &items), Step::Update(uid.into()), "{link}");
        }
        assert_eq!(step_for("https://sub.origamivpn.pro/other", &items), Step::Add);
        assert_eq!(
            step_for("https://friend.example/sub?token=2", &items),
            Step::Ask("friend.example".into())
        );
    }

    #[test]
    fn the_answer_counts_only_for_the_server_the_person_saw() {
        *FOREIGN_LINK.lock() = Some(ForeignLink {
            host: "b.example".into(),
            url: "https://b.example/sub".into(),
        });
        assert_eq!(foreign_link_host().as_deref(), Some("b.example"));
        assert_eq!(take_foreign_link("a.example"), None);
        assert_eq!(take_foreign_link("b.example").as_deref(), Some("https://b.example/sub"));
        assert_eq!(foreign_link_host(), None);
    }

    #[test]
    fn a_new_subscription_waits_for_a_window_and_is_given_once() {
        *NEW_SUBSCRIPTION.lock() = Some("R1".into());
        assert_eq!(take_new_subscription().as_deref(), Some("R1"));
        assert_eq!(take_new_subscription(), None);
    }
}
