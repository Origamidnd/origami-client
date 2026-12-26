use crate::config::{Config, IVerge};
use anyhow::Result;
use clash_verge_draft::SharedDraft;
use clash_verge_logging::{Type, logging};
use serde_yaml_ng::Mapping;
use tokio::sync::MutexGuard;

pub async fn patch_clash(patch: &Mapping) -> Result<()> {
    let config_write = Config::try_lock_config_write()?;
    super::executor::apply(
        &config_write,
        super::executor::Patch::Clash(patch),
        super::effects::clash_effects(patch),
    )
    .await
}

/// Apply a patch, then reconcile TUN when its setting changes.
///
/// TUN patches do not always produce a Run State transition, so reconciliation is explicit.
pub async fn patch_verge(patch: &IVerge, not_save_file: bool) -> Result<()> {
    let patch = &settle_waiting_tun(patch);
    let was_on = Config::verge().await.latest_arc().enable_tun_mode.unwrap_or(false);
    if patch.enable_tun_mode == Some(true) && !was_on {
        crate::core::link_watch::tun_requested().await;
    }
    // Another user has the core, and the person here asks for the VPN: that is what takes it back.
    if (patch.enable_tun_mode == Some(true) || patch.enable_system_proxy == Some(true))
        && crate::core::service::was_displaced()
        && let Err(error) = crate::core::CoreManager::global().restart_core().await
    {
        logging!(warn, Type::Core, "could not take the core back: {error:#}");
    }
    let applied = apply_verge_patch(patch, not_save_file).await;
    if patch.enable_tun_mode.is_some() {
        crate::core::link_watch::tun_switched().await;
    }
    applied?;
    if patch.enable_tun_mode.is_some() {
        super::reconcile_tun_availability().await;
    }
    Ok(())
}

/// OrigamiVPN: a switch pressed by the person replaces what the app was going to bring back.
fn settle_waiting_tun(patch: &IVerge) -> IVerge {
    let mut patch = patch.clone();
    if patch.enable_tun_mode.is_some() || patch.enable_system_proxy == Some(true) {
        patch.origami_tun_waits = Some(false);
    }
    patch
}

/// Apply a patch without post-update reconciliation.
pub(super) async fn apply_verge_patch(patch: &IVerge, not_save_file: bool) -> Result<()> {
    let config_write = Config::lock_config_write().await;
    apply_verge_patch_locked(&config_write, patch, not_save_file).await
}

/// Apply a patch with the shared configuration write lock already held.
/// Callers must pass the guard returned by [`Config::lock_config_write`].
pub(super) async fn apply_verge_patch_locked(
    _config_write: &MutexGuard<'_, ()>,
    patch: &IVerge,
    not_save_file: bool,
) -> Result<()> {
    super::executor::apply(
        _config_write,
        super::executor::Patch::Verge {
            patch,
            persist: !not_save_file,
        },
        super::effects::verge_effects(patch),
    )
    .await
}

pub async fn fetch_verge_config() -> Result<SharedDraft<IVerge>> {
    let draft = Config::verge().await;
    let data = draft.data_arc();
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::settle_waiting_tun;
    use crate::config::IVerge;

    #[test]
    fn what_the_person_switches_replaces_what_the_app_was_going_to_bring_back() {
        let waits = |patch: IVerge| settle_waiting_tun(&patch).origami_tun_waits;
        let tun = |on| IVerge {
            enable_tun_mode: Some(on),
            ..IVerge::default()
        };
        let proxy = |on| IVerge {
            enable_system_proxy: Some(on),
            ..IVerge::default()
        };
        assert_eq!(waits(tun(true)), Some(false));
        assert_eq!(waits(tun(false)), Some(false));
        assert_eq!(waits(proxy(true)), Some(false));
        assert_eq!(waits(proxy(false)), None);
        assert_eq!(waits(IVerge::default()), None);
    }
}
