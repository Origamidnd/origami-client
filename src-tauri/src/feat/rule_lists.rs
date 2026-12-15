//! OrigamiVPN: rule lists (blocked sites, games, RU addresses) follow a subscription update.
//!
//! The core re-downloads an HTTP rule list only when its interval (a day in our subscription) runs
//! out, so a site added to a list reached people up to a day later, even after "Update". After a
//! subscription update the client asks the core to recheck every HTTP list. The core sends the
//! list's ETag (etag-support is on by default), so an unchanged list costs a 304 and no download.

use clash_verge_logging::{Type, logging};
use futures::{StreamExt as _, stream};
use tauri_plugin_mihomo::models::{RuleProviders, VehicleType};

use crate::{core::handle, process::AsyncHandler};

/// How many lists the core rechecks at once: 42 lists take about a second.
const AT_ONCE: usize = 6;

/// Names of the rule lists the core downloads over HTTP, in a stable order.
pub(crate) fn http_rule_lists(providers: &RuleProviders) -> Vec<String> {
    let mut names: Vec<String> = providers
        .providers
        .iter()
        .filter(|(_, provider)| provider.vehicle_type == VehicleType::HTTP)
        .map(|(name, _)| name.clone())
        .collect();
    names.sort();
    names
}

/// Rechecks the HTTP rule lists in the background; a failure only goes to the log, the update
/// itself has already succeeded.
pub(crate) fn recheck_after_subscription_update() {
    AsyncHandler::spawn(|| async {
        let mihomo = handle::Handle::mihomo();
        let names = match mihomo.get_rule_providers().await {
            Ok(providers) => http_rule_lists(&providers),
            Err(err) => {
                logging!(
                    warn,
                    Type::Config,
                    "rule lists: could not read them from the core: {err}"
                );
                return;
            }
        };
        let total = names.len();
        let failed: Vec<String> = stream::iter(names)
            .map(|name| async move {
                match handle::Handle::mihomo().update_rule_provider(&name).await {
                    Ok(()) => None,
                    Err(err) => Some(format!("{name}: {err}")),
                }
            })
            .buffer_unordered(AT_ONCE)
            .filter_map(|result| async move { result })
            .collect()
            .await;
        if failed.is_empty() {
            logging!(
                info,
                Type::Config,
                "rule lists: {total} rechecked after the subscription update"
            );
        } else {
            logging!(
                warn,
                Type::Config,
                "rule lists: {} of {total} not rechecked: {}",
                failed.len(),
                failed.join("; ")
            );
        }
    });
}

#[cfg(test)]
#[allow(clippy::expect_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;

    #[test]
    fn only_http_lists_are_rechecked() {
        let providers: RuleProviders = serde_json::from_value(serde_json::json!({
            "providers": {
                "youtube": {"behavior": "Domain", "format": "MrsRule", "name": "youtube", "ruleCount": 10,
                    "type": "Rule", "updatedAt": "2026-12-05T06:44:26+01:00", "vehicleType": "HTTP"},
                "own-direct": {"behavior": "Classical", "format": "YamlRule", "name": "own-direct", "ruleCount": 2,
                    "type": "Rule", "updatedAt": "2026-12-05T06:44:26+01:00", "vehicleType": "Inline"},
                "ai": {"behavior": "Domain", "format": "MrsRule", "name": "ai", "ruleCount": 5,
                    "type": "Rule", "updatedAt": "2026-12-05T06:44:26+01:00", "vehicleType": "HTTP"},
                "local": {"behavior": "Classical", "format": "YamlRule", "name": "local", "ruleCount": 1,
                    "type": "Rule", "updatedAt": "2026-12-05T06:44:26+01:00", "vehicleType": "File"}
            }
        }))
        .expect("providers");
        assert_eq!(http_rule_lists(&providers), vec!["ai".to_owned(), "youtube".to_owned()]);
    }
}
