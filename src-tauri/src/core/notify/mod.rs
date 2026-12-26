mod announce;
pub use announce::{Refresh, announce};
pub mod desktop;
pub mod handle;
pub mod notification;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, specta::Type)]
pub enum NoticeStatus {
    /// OrigamiVPN: a plain message by its translation key (the link watch uses it).
    #[serde(rename = "info")]
    Info,
    #[serde(rename = "import_sub_url::ok")]
    ImportSubUrlOk,
    #[serde(rename = "import_sub_url::error")]
    ImportSubUrlError,
    /// OrigamiVPN: a link leads to someone else's server, and the window asks about it.
    #[serde(rename = "import_sub_url::foreign")]
    ImportSubUrlForeign,
    #[serde(rename = "set_config::error")]
    SetConfigError,
    #[serde(rename = "core_start::error")]
    CoreStartError,
    #[serde(rename = "service_core::repair_required")]
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    ServiceCoreRepairRequired,
    #[serde(rename = "service_core::app_data_not_owned")]
    ServiceCoreAppDataNotOwned,
    #[serde(rename = "service_core::sidecar_fallback")]
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    ServiceCoreSidecarFallback,
    #[serde(rename = "dns_override::auto_disabled")]
    DnsOverrideAutoDisabled,
    #[serde(rename = "enhance::discarded_keys")]
    EnhanceDiscardedKeys,
    #[serde(rename = "tun_mode::auto_disabled")]
    TunModeAutoDisabled,
    #[serde(rename = "tun_mode::auto_disable_failed")]
    TunModeAutoDisableFailed,
    #[serde(rename = "app_restart::core_stop_failed")]
    AppRestartCoreStopFailed,
    #[serde(rename = "app_quit::core_stop_failed")]
    AppQuitCoreStopFailed,
    #[serde(rename = "update_with_clash_proxy")]
    UpdateWithClashProxy,
    #[serde(rename = "update_failed_even_with_clash")]
    UpdateFailedEvenWithClash,
    #[serde(rename = "reactivate_profiles::error")]
    ReactivateProfilesError,
    #[serde(rename = "update_failed")]
    UpdateFailed,
    #[serde(rename = "config_validate::boot_error")]
    ConfigValidateBootError,
    #[serde(rename = "config_validate::error")]
    ConfigValidateError,
    #[serde(rename = "config_validate::process_terminated")]
    ConfigValidateProcessTerminated,
    #[serde(rename = "config_validate::script_error")]
    ConfigValidateScriptError,
    #[serde(rename = "config_validate::script_syntax_error")]
    ConfigValidateScriptSyntaxError,
    #[serde(rename = "config_validate::script_missing_main")]
    ConfigValidateScriptMissingMain,
    #[serde(rename = "config_validate::file_not_found")]
    ConfigValidateFileNotFound,
    #[serde(rename = "config_validate::yaml_syntax_error")]
    ConfigValidateYamlSyntaxError,
    #[serde(rename = "config_validate::yaml_read_error")]
    ConfigValidateYamlReadError,
    #[serde(rename = "config_validate::yaml_mapping_error")]
    ConfigValidateYamlMappingError,
    #[serde(rename = "config_validate::merge_syntax_error")]
    ConfigValidateMergeSyntaxError,
    #[serde(rename = "config_validate::merge_mapping_error")]
    ConfigValidateMergeMappingError,
    #[serde(rename = "config_core::change_success")]
    ConfigCoreChangeSuccess,
    #[serde(rename = "config_core::change_error")]
    ConfigCoreChangeError,
    #[serde(rename = "mixed_port::fallback")]
    MixedPortFallback,
    #[serde(rename = "mixed_port::fallback_error")]
    MixedPortFallbackError,
    /// OrigamiVPN: the core rejected a downloaded subscription, the previous file was put back.
    #[serde(rename = "origami::profile_kept")]
    OrigamiProfileKept,
    /// OrigamiVPN: the computer's clock state changed; the payload is "ahead", "behind" or "ok".
    #[serde(rename = "origami::clock_skew")]
    OrigamiClockSkew,
}

impl NoticeStatus {
    /// Every variant in golden order. The wire-contract export and the golden
    /// test both derive their variant list from here; expected strings stay
    /// hand-written in the test so renames cannot slip through.
    #[cfg(test)]
    pub const ALL: [Self; 37] = [
        Self::Info,
        Self::ImportSubUrlOk,
        Self::ImportSubUrlError,
        Self::ImportSubUrlForeign,
        Self::SetConfigError,
        Self::CoreStartError,
        Self::ServiceCoreRepairRequired,
        Self::ServiceCoreAppDataNotOwned,
        Self::ServiceCoreSidecarFallback,
        Self::DnsOverrideAutoDisabled,
        Self::EnhanceDiscardedKeys,
        Self::TunModeAutoDisabled,
        Self::TunModeAutoDisableFailed,
        Self::AppRestartCoreStopFailed,
        Self::AppQuitCoreStopFailed,
        Self::UpdateWithClashProxy,
        Self::UpdateFailedEvenWithClash,
        Self::ReactivateProfilesError,
        Self::UpdateFailed,
        Self::ConfigValidateBootError,
        Self::ConfigValidateError,
        Self::ConfigValidateProcessTerminated,
        Self::ConfigValidateScriptError,
        Self::ConfigValidateScriptSyntaxError,
        Self::ConfigValidateScriptMissingMain,
        Self::ConfigValidateFileNotFound,
        Self::ConfigValidateYamlSyntaxError,
        Self::ConfigValidateYamlReadError,
        Self::ConfigValidateYamlMappingError,
        Self::ConfigValidateMergeSyntaxError,
        Self::ConfigValidateMergeMappingError,
        Self::ConfigCoreChangeSuccess,
        Self::ConfigCoreChangeError,
        Self::MixedPortFallback,
        Self::MixedPortFallbackError,
        Self::OrigamiProfileKept,
        Self::OrigamiClockSkew,
    ];
}

#[cfg(test)]
mod tests {
    use super::NoticeStatus;

    #[test]
    fn notice_status_wire_contract() -> Result<(), serde_json::Error> {
        let statuses = NoticeStatus::ALL;
        let expected = [
            "info",
            "import_sub_url::ok",
            "import_sub_url::error",
            "import_sub_url::foreign",
            "set_config::error",
            "core_start::error",
            "service_core::repair_required",
            "service_core::app_data_not_owned",
            "service_core::sidecar_fallback",
            "dns_override::auto_disabled",
            "enhance::discarded_keys",
            "tun_mode::auto_disabled",
            "tun_mode::auto_disable_failed",
            "app_restart::core_stop_failed",
            "app_quit::core_stop_failed",
            "update_with_clash_proxy",
            "update_failed_even_with_clash",
            "reactivate_profiles::error",
            "update_failed",
            "config_validate::boot_error",
            "config_validate::error",
            "config_validate::process_terminated",
            "config_validate::script_error",
            "config_validate::script_syntax_error",
            "config_validate::script_missing_main",
            "config_validate::file_not_found",
            "config_validate::yaml_syntax_error",
            "config_validate::yaml_read_error",
            "config_validate::yaml_mapping_error",
            "config_validate::merge_syntax_error",
            "config_validate::merge_mapping_error",
            "config_core::change_success",
            "config_core::change_error",
            "mixed_port::fallback",
            "mixed_port::fallback_error",
            "origami::profile_kept",
            "origami::clock_skew",
        ];
        let actual: Vec<_> = statuses
            .into_iter()
            .map(serde_json::to_value)
            .collect::<Result<_, _>>()?;
        assert_eq!(actual, expected.map(serde_json::Value::from));
        Ok(())
    }
}
