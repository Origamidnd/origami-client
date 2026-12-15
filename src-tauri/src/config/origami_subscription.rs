//! OrigamiVPN: what our subscription server says besides the servers themselves: a device refusal,
//! its clock and the provider's message.

use serde::Serialize;
use std::time::Duration;

/// OrigamiVPN: when this computer is over the subscription's device limit, Remnawave still answers
/// 200, with a placeholder profile ("Макс. число устройств превышено") instead of the servers, and
/// marks the answer with these headers. Saving the placeholder would replace a working
/// subscription, so the download fails instead and the saved profile stays as it is.
pub(crate) const DEVICE_LIMIT_ERROR: &str = "subscription device limit reached";
pub(crate) const DEVICE_REJECTED_ERROR: &str = "subscription refused this device";

/// True when a download failed because the subscription refused this device.
pub(crate) fn is_device_refusal(error: &anyhow::Error) -> bool {
    error
        .chain()
        .any(|cause| matches!(cause.to_string().as_str(), DEVICE_LIMIT_ERROR | DEVICE_REJECTED_ERROR))
}

/// How far the computer's clock may drift from the subscription server before TLS, DoH and Reality
/// start failing in ways that look like a dead VPN.
// Reality on our servers has no maxTimeDiff, and certificates are valid for days: a few minutes break
// nothing, and a warning that stays on screen for them would only be noise (Fable review 18.11).
const CLOCK_SKEW_LIMIT: Duration = Duration::from_secs(10 * 60);

/// Which way the computer's clock is off, for the home screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ClockSkew {
    Ahead,
    Behind,
}

/// Compares the computer's clock with the `Date` header of the subscription answer. A wrong time
/// zone with the right local time also shows here: the clock is then hours off in UTC.
pub(crate) fn clock_skew(date: &str, age_secs: u64, now: std::time::SystemTime) -> Option<ClockSkew> {
    skew_between(server_time(date, age_secs)?, now)
}

// 0 = right, 1 = ahead, 2 = behind. Kept for the run: the app often starts in the tray, and a
// message sent while there is no window goes nowhere, so the window reads this when it opens.
static CLOCK_SKEW: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);

/// What the last subscription answer said about the computer's clock.
pub fn current_clock_skew() -> Option<ClockSkew> {
    match CLOCK_SKEW.load(std::sync::atomic::Ordering::Relaxed) {
        1 => Some(ClockSkew::Ahead),
        2 => Some(ClockSkew::Behind),
        _ => None,
    }
}

/// True when the state changed.
fn store_clock_skew(skew: Option<ClockSkew>) -> bool {
    let value = match skew {
        None => 0,
        Some(ClockSkew::Ahead) => 1,
        Some(ClockSkew::Behind) => 2,
    };
    CLOCK_SKEW.swap(value, std::sync::atomic::Ordering::Relaxed) != value
}

/// Remembers how the clock compares with the subscription server and tells an open window when
/// that changes. An answer without a readable `Date` changes nothing.
/// Only an https answer: a captive portal or a provider stub on plain http sends the router's clock.
pub(super) fn judges_clock(url: &str) -> bool {
    url.starts_with("https://")
}

/// When the subscription server last told the time: its time then, and the moment by the
/// computer's steady clock, which a person setting the time does not move.
#[derive(Clone, Copy, Debug)]
pub(crate) struct ServerTime {
    pub server: std::time::SystemTime,
    pub at: std::time::Instant,
}

static LAST_SERVER_TIME: std::sync::Mutex<Option<ServerTime>> = std::sync::Mutex::new(None);

/// Whether the computer's clock is still off: the server's time then plus what has passed since,
/// against the clock now. Without it a warning stayed until the next subscription refresh, hours
/// after the person fixed the time (Windows 10 VM, 23.11).
pub(crate) fn still_off(measure: ServerTime, wall: std::time::SystemTime, steady: std::time::Instant) -> bool {
    let server_now = measure.server + steady.saturating_duration_since(measure.at);
    skew_between(server_now, wall).is_some()
}

fn skew_between(server: std::time::SystemTime, now: std::time::SystemTime) -> Option<ClockSkew> {
    match now.duration_since(server) {
        Ok(ahead) if ahead > CLOCK_SKEW_LIMIT => Some(ClockSkew::Ahead),
        Err(behind) if behind.duration() > CLOCK_SKEW_LIMIT => Some(ClockSkew::Behind),
        _ => None,
    }
}

/// Clears a clock warning once the clock is right again. It never raises one: the steady clock may
/// stop while the computer sleeps, and only the server's own answer says the clock is wrong.
pub fn recheck_clock_skew() {
    if current_clock_skew().is_none() {
        return;
    }
    let Some(measure) = *LAST_SERVER_TIME
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
    else {
        return;
    };
    if still_off(measure, std::time::SystemTime::now(), std::time::Instant::now()) || !store_clock_skew(None) {
        return;
    }
    clash_verge_logging::logging!(
        info,
        clash_verge_logging::Type::Config,
        "computer clock vs the subscription server: ok again"
    );
    crate::core::handle::Handle::notice(crate::core::notify::NoticeStatus::OrigamiClockSkew, "ok");
}

/// The server's time from a `Date` header and its `Age`.
fn server_time(date: &str, age_secs: u64) -> Option<std::time::SystemTime> {
    let server = chrono::DateTime::parse_from_rfc2822(date.trim()).ok()?;
    // A cached copy keeps the original Date; Age says how long ago that was.
    let server = u64::try_from(server.timestamp()).ok()?.checked_add(age_secs)?;
    std::time::SystemTime::UNIX_EPOCH.checked_add(Duration::from_secs(server))
}

pub(super) fn check_clock(headers: &reqwest::header::HeaderMap) {
    let Some(date) = headers.get(reqwest::header::DATE).and_then(|value| value.to_str().ok()) else {
        return;
    };
    let age = headers
        .get(reqwest::header::AGE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok())
        .unwrap_or(0);
    let Some(server) = server_time(date, age) else {
        return;
    };
    *LAST_SERVER_TIME
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(ServerTime {
        server,
        at: std::time::Instant::now(),
    });
    let skew = clock_skew(date, age, std::time::SystemTime::now());
    if !store_clock_skew(skew) {
        return;
    }
    let side = match skew {
        Some(ClockSkew::Ahead) => "ahead",
        Some(ClockSkew::Behind) => "behind",
        None => "ok",
    };
    clash_verge_logging::logging!(
        warn,
        clash_verge_logging::Type::Config,
        "computer clock vs the subscription server: {side}"
    );
    crate::core::handle::Handle::notice(crate::core::notify::NoticeStatus::OrigamiClockSkew, side);
}

pub(crate) fn device_refusal(headers: &reqwest::header::HeaderMap) -> Option<&'static str> {
    let is_true = |name: &str| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.trim().eq_ignore_ascii_case("true"))
    };
    if is_true("x-hwid-max-devices-reached") {
        Some(DEVICE_LIMIT_ERROR)
    } else if is_true("x-hwid-limit") || is_true("x-hwid-not-supported") {
        Some(DEVICE_REJECTED_ERROR)
    } else {
        None
    }
}

const ANNOUNCE_MAX_CHARS: usize = 500;

/// Decodes the `announce` header: plain text or `base64:<utf-8 text>`.
pub(super) fn decode_announce(raw: &str) -> Option<String> {
    use base64::{Engine as _, engine::general_purpose::STANDARD};

    let raw = raw.trim();
    let text = match raw.strip_prefix("base64:") {
        Some(encoded) => String::from_utf8(STANDARD.decode(encoded.trim()).ok()?).ok()?,
        None => raw.to_owned(),
    };
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    Some(text.chars().take(ANNOUNCE_MAX_CHARS).collect())
}

#[cfg(test)]
mod announce_tests {
    use super::decode_announce;

    #[test]
    fn decodes_plain_and_base64_announce() {
        assert_eq!(decode_announce(" Plain text ").as_deref(), Some("Plain text"));
        assert_eq!(
            decode_announce("base64:0J/RgNC40LLQtdGC").as_deref(),
            Some("\u{41f}\u{440}\u{438}\u{432}\u{435}\u{442}")
        );
        assert_eq!(decode_announce("base64:%%%"), None);
        assert_eq!(decode_announce("   "), None);
    }
}

#[cfg(test)]
mod device_refusal_tests {
    use super::{DEVICE_LIMIT_ERROR, DEVICE_REJECTED_ERROR, device_refusal};
    use reqwest::header::{HeaderMap, HeaderValue};

    fn headers(pairs: &[(&'static str, &'static str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (name, value) in pairs {
            map.insert(*name, HeaderValue::from_static(value));
        }
        map
    }

    #[test]
    fn device_limit_from_panel_headers() {
        // What Remnawave 3.4.10 sends with the placeholder profile when the limit is full.
        let map = headers(&[("x-hwid-max-devices-reached", "true"), ("x-hwid-limit", "true")]);
        assert_eq!(device_refusal(&map), Some(DEVICE_LIMIT_ERROR));
    }

    #[test]
    fn other_device_refusal() {
        let map = headers(&[("x-hwid-not-supported", "true"), ("x-hwid-limit", "true")]);
        assert_eq!(device_refusal(&map), Some(DEVICE_REJECTED_ERROR));
    }

    #[test]
    fn normal_subscription_is_not_refused() {
        // x-hwid-active marks every answer while the limit is on, also successful ones.
        let map = headers(&[("x-hwid-active", "true"), ("subscription-userinfo", "upload=0")]);
        assert_eq!(device_refusal(&map), None);
        assert_eq!(device_refusal(&headers(&[("x-hwid-limit", "false")])), None);
    }

    #[test]
    fn refusal_is_recognised_through_context() {
        let err = anyhow::anyhow!(DEVICE_LIMIT_ERROR).context("update");
        assert!(super::is_device_refusal(&err));
        assert!(!super::is_device_refusal(&anyhow::anyhow!("status 404")));
    }
}

#[cfg(test)]
mod clock_skew_tests {
    use super::{ClockSkew, clock_skew};
    use std::time::{Duration, SystemTime};

    const SERVER: &str = "Mon, 16 Nov 2026 01:00:00 GMT";
    const SERVER_SECS: u64 = 1_794_790_800;

    fn at(secs: u64) -> SystemTime {
        SystemTime::UNIX_EPOCH + Duration::from_secs(secs)
    }

    #[test]
    fn a_minute_or_two_is_fine() {
        assert_eq!(clock_skew(SERVER, 0, at(SERVER_SECS)), None);
        assert_eq!(clock_skew(SERVER, 0, at(SERVER_SECS + 300)), None);
        assert_eq!(clock_skew(SERVER, 0, at(SERVER_SECS - 300)), None);
    }

    #[test]
    fn a_wrong_time_zone_shows_as_hours() {
        // The clock shows the right local time, but the zone is wrong: UTC is 3 hours behind.
        assert_eq!(
            clock_skew(SERVER, 0, at(SERVER_SECS - 3 * 3600)),
            Some(ClockSkew::Behind)
        );
        assert_eq!(clock_skew(SERVER, 0, at(SERVER_SECS + 15 * 60)), Some(ClockSkew::Ahead));
    }

    #[test]
    fn the_state_stays_until_the_clock_is_right_again() {
        // A window that opens later reads the state; only a change is announced.
        assert!(super::store_clock_skew(Some(ClockSkew::Behind)));
        assert_eq!(super::current_clock_skew(), Some(ClockSkew::Behind));
        assert!(!super::store_clock_skew(Some(ClockSkew::Behind)));
        assert_eq!(super::current_clock_skew(), Some(ClockSkew::Behind));
        assert!(super::store_clock_skew(None));
        assert_eq!(super::current_clock_skew(), None);
    }

    #[test]
    fn an_unreadable_date_says_nothing() {
        assert_eq!(clock_skew("yesterday", 0, at(SERVER_SECS - 3 * 3600)), None);
        assert_eq!(clock_skew("", 0, at(SERVER_SECS)), None);
    }

    #[test]
    fn a_cached_answer_counts_its_age() {
        // A cache on the way keeps the original Date and adds Age: an hour-old copy is not a clock
        // that runs an hour ahead.
        assert_eq!(clock_skew(SERVER, 3600, at(SERVER_SECS + 3600)), None);
        assert_eq!(clock_skew(SERVER, 0, at(SERVER_SECS + 3600)), Some(ClockSkew::Ahead));
    }

    #[test]
    fn a_clock_set_right_after_the_warning_is_seen_without_a_new_answer() {
        // Windows 10 VM, 23.11: the clock was 2 hours behind, the person fixed it, and the warning
        // stayed until the subscription was refreshed by hand.
        let steady = std::time::Instant::now();
        let measure = super::ServerTime {
            server: at(SERVER_SECS),
            at: steady,
        };
        let later = steady + Duration::from_secs(90);
        // Still 2 hours behind a minute and a half later.
        assert!(super::still_off(measure, at(SERVER_SECS + 90 - 2 * 3600), later));
        // Set right: the server's time then plus the 90 s since.
        assert!(!super::still_off(measure, at(SERVER_SECS + 90), later));
        // A few minutes off is fine, as for an answer.
        assert!(!super::still_off(measure, at(SERVER_SECS + 90 + 300), later));
        // Set the wrong way round counts as off too.
        assert!(super::still_off(measure, at(SERVER_SECS + 90 + 3600), later));
    }

    #[test]
    fn only_a_secure_answer_judges_the_clock() {
        // A captive portal or a provider stub on plain http sends the router's clock.
        assert!(super::judges_clock("https://sub.example.com/abc"));
        assert!(!super::judges_clock("http://sub.example.com/abc"));
    }
}
