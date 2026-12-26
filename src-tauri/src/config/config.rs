use super::{IClashTemp, IProfiles, IVerge, MixedPort, coverage, mihomo_yaml};
use crate::core::notify::NoticeStatus;
use crate::{
    config::{
        prfitem::{build_merge_profile, build_script_profile},
        profiles::{append_to_profile_index, load_profiles, save_profiles},
        runtime::IRuntime,
    },
    constants::{files, timing},
    core::{
        CoreManager,
        handle::{self, Handle},
        listener::MIXED_PORT_KEY,
        tray,
        validate::{CoreConfigValidator, ValidationOutcome},
    },
    enhance,
    process::AsyncHandler,
    utils::{
        dirs, help,
        spare::{self, StartNotice},
    },
};
use anyhow::{Result, anyhow};
use backon::{ExponentialBuilder, Retryable as _};
use clash_verge_draft::Draft;
use clash_verge_logging::{Type, logging, logging_error};
use clash_verge_runtime_bundle::resolve_provider_path_conflicts;
use serde_yaml_ng::{Mapping, Value};
use std::{collections::HashSet, path::PathBuf};
use tokio::sync::{Mutex, MutexGuard, OnceCell};
use tokio::time::sleep;
use tristr::alias::String;

pub(crate) struct Config {
    clash_config: Draft<IClashTemp>,
    verge_config: Draft<IVerge>,
    profiles_config: Draft<IProfiles>,
    runtime_config: Draft<IRuntime>,
}

static CONFIG_WRITE_LOCK: Mutex<()> = Mutex::const_new(());

static RUNTIME_YAML_CACHE: parking_lot::Mutex<Option<(u64, std::sync::Arc<std::string::String>)>> =
    parking_lot::Mutex::new(None);

impl Config {
    async fn global() -> &'static Self {
        static CONFIG: OnceCell<Config> = OnceCell::const_new();
        CONFIG
            .get_or_init(|| async {
                Self {
                    clash_config: Draft::new(IClashTemp::new().await),
                    verge_config: Draft::new(IVerge::new().await),
                    profiles_config: Draft::new(load_profiles().await),
                    runtime_config: Draft::new(IRuntime::default()),
                }
            })
            .await
    }

    pub async fn clash() -> Draft<IClashTemp> {
        Self::global().await.clash_config.clone()
    }

    pub async fn verge() -> Draft<IVerge> {
        Self::global().await.verge_config.clone()
    }

    pub async fn profiles() -> Draft<IProfiles> {
        Self::global().await.profiles_config.clone()
    }

    pub async fn runtime() -> Draft<IRuntime> {
        Self::global().await.runtime_config.clone()
    }

    /// Serializes transactions sharing configuration draft layers.
    pub(crate) async fn lock_config_write() -> MutexGuard<'static, ()> {
        CONFIG_WRITE_LOCK.lock().await
    }

    pub(crate) fn try_lock_config_write() -> Result<MutexGuard<'static, ()>> {
        CONFIG_WRITE_LOCK
            .try_lock()
            .map_err(|_| anyhow!("configuration update is already running"))
    }

    pub async fn init_config_before_window() -> Result<()> {
        Self::ensure_default_profile_items().await?;

        let verge = Self::verge().await.latest_arc();
        clash_verge_i18n::sync_locale(verge.language.as_deref());

        Ok(())
    }

    /// The person decided to do without the service: nothing is to come back with it.
    pub(crate) async fn forget_waiting_tun() -> Result<()> {
        let verge = Self::verge().await;
        if !verge.latest_arc().origami_tun_waits.unwrap_or(false) {
            return Ok(());
        }
        verge.edit_draft(|draft| draft.origami_tun_waits = Some(false));
        verge.apply();
        verge.data_arc().save_file().await
    }

    /// `waits`: nobody asked for it, and the TUN is to come back together with its service.
    pub(crate) async fn disable_tun_and_persist(waits: bool) -> Result<()> {
        let verge = Self::verge().await;
        verge.edit_draft(|draft| {
            draft.enable_tun_mode = Some(false);
            draft.origami_tun_waits = Some(waits);
        });
        verge.apply();
        verge.data_arc().save_file().await?;
        Handle::refresh_verge();
        let _ = tray::Tray::global().update_menu().await;
        Ok(())
    }

    pub async fn init_runtime_config() -> Result<()> {
        let fallback_applied = match Self::resolve_startup_mixed_port().await {
            Ok(applied) => applied,
            Err(error) => {
                Self::block_startup_core(&error);
                return Err(error);
            }
        };
        let validation_result = if fallback_applied {
            None
        } else {
            Self::generate_and_validate().await?
        };

        if let Some((msg_type, msg_content)) = validation_result {
            sleep(timing::STARTUP_ERROR_DELAY).await;
            handle::Handle::notice(msg_type, msg_content.as_str());
        }

        Self::runtime().await.apply();
        logging_error!(Type::Config, Self::sync_dns_override().await);

        Ok(())
    }

    async fn ensure_default_profile_items() -> Result<()> {
        let profiles = Self::profiles().await;
        if profiles.latest_arc().items.is_none() {
            logging!(
                warn,
                Type::Config,
                "Profile items 无法加载，跳过默认项初始化以保留现有配置文件"
            );
            return Ok(());
        }

        if profiles.latest_arc().get_item("Merge").is_err() {
            let merge_item = &mut build_merge_profile(Some("Merge".into()));
            append_to_profile_index(&profiles, merge_item).await?;
        }
        if profiles.latest_arc().get_item("Script").is_err() {
            let script_item = &mut build_script_profile(Some("Script".into()));
            append_to_profile_index(&profiles, script_item).await?;
        }
        Ok(())
    }

    pub(crate) async fn generate_and_validate() -> Result<Option<(NoticeStatus, String)>> {
        let file = match super::profiles::current_file(&Self::profiles().await.latest_arc()) {
            Ok(file) => file,
            Err(error) => {
                logging!(warn, Type::Config, "no file of the current subscription: {error:#}");
                None
            }
        };
        let start = start_with_a_copy(
            Self::try_start_config,
            || async {
                match &file {
                    Some(file) => spare::put_back(file).await,
                    None => false,
                }
            },
            || async {
                if let Some(file) = &file {
                    spare::undo_put_back(file).await;
                }
            },
        )
        .await;
        match start {
            Start::Fresh => {
                Self::keep_whole_file(&Self::profiles().await.latest_arc()).await;
                Ok(None)
            }
            Start::Copy => {
                logging!(
                    warn,
                    Type::Config,
                    "the subscription file is damaged, its last good copy is used"
                );
                spare::add_notice(StartNotice::SubscriptionRestored);
                Ok(None)
            }
            Start::Refused((status, message)) => {
                logging!(warn, Type::Config, "[首次启动] 使用默认最小配置启动: {message}");
                CoreManager::global().use_default_config(status, &message).await?;
                Ok(Some((status, message)))
            }
        }
    }

    /// Remembers the subscription file the core has just taken, as the copy to go back to.
    ///
    /// One that is fine and has no servers is what the server sends now (the subscription ended):
    /// the older copy would come back at every start in its place.
    pub(crate) async fn keep_whole_file(profiles: &IProfiles) {
        let is_whole = Self::is_subscription_whole().await;
        if let Ok(Some(file)) = super::profiles::current_file(profiles) {
            if is_whole {
                Box::pin(spare::keep(&file)).await;
            } else {
                Box::pin(spare::forget_good(&file)).await;
            }
        }
    }

    /// A file cut in the middle may still start the core, with everything going direct.
    pub(crate) async fn is_subscription_whole() -> bool {
        Self::runtime()
            .await
            .latest_arc()
            .config
            .as_ref()
            .is_some_and(coverage::is_whole)
    }

    /// Builds the core's settings from the subscription and checks them; the refusal says what to show.
    /// Ok(false): the core takes them, but something is missing in them.
    async fn try_start_config() -> std::result::Result<bool, Refusal> {
        if let Err(err) = Self::generate().await {
            let error_msg: String = err.to_string().into();
            logging!(error, Type::Config, "生成运行时配置失败: {}", error_msg);
            return Err((NoticeStatus::ConfigValidateBootError, error_msg));
        }
        logging!(debug, Type::Config, "生成运行时配置成功");

        // Run file first: startup rewrites it via use_default_config when validation fails.
        let config_result = match Self::runtime_config_yaml().await {
            Ok(yaml) => Self::write_runtime_file(&yaml).await.map(|_| yaml),
            Err(error) => Err(error),
        };

        let yaml = config_result.map_err(|error| {
            logging!(warn, Type::Config, "生成配置文件失败: {error:#}");
            (NoticeStatus::ConfigValidateError, String::new())
        })?;
        logging!(debug, Type::Config, "开始验证配置");
        match check_patiently(|| CoreConfigValidator::global().validate_config_outcome_with(&yaml)).await {
            Ok(outcome) if outcome.is_valid() => {
                logging!(debug, Type::Config, "配置验证成功");
                Ok(Self::is_subscription_whole().await)
            }
            Ok(outcome) => Err((NoticeStatus::ConfigValidateBootError, outcome.to_string().into())),
            Err(err) => {
                logging!(warn, Type::Config, "验证过程执行失败: {err:#}");
                Err((NoticeStatus::ConfigValidateProcessTerminated, String::new()))
            }
        }
    }

    pub async fn generate_file() -> Result<PathBuf> {
        let yaml = Self::runtime_config_yaml().await?;
        Self::write_runtime_file(&yaml).await
    }

    pub(crate) async fn runtime_config_yaml() -> Result<std::sync::Arc<std::string::String>> {
        let runtime = Self::runtime().await;
        AsyncHandler::spawn_blocking(move || {
            let runtime_lastest = runtime.latest_arc();
            let runtime_data = runtime.data_arc();
            let config = runtime_lastest
                .config
                .as_ref()
                .or_else(|| runtime_data.config.as_ref())
                .ok_or_else(|| anyhow!("failed to generate runtime config, might need to restart application"))?;
            let mut hasher = std::collections::hash_map::DefaultHasher::new();
            std::hash::Hash::hash(config, &mut hasher);
            let key = std::hash::Hasher::finish(&hasher);
            if let Some((cached_key, cached)) = RUNTIME_YAML_CACHE.lock().as_ref()
                && *cached_key == key
            {
                return Ok(std::sync::Arc::clone(cached));
            }
            let yaml_str = std::sync::Arc::new(mihomo_yaml::serialize(config)?);
            *RUNTIME_YAML_CACHE.lock() = Some((key, std::sync::Arc::clone(&yaml_str)));
            Ok(yaml_str)
        })
        .await
        .map_err(|join| anyhow!("runtime serialization task failed: {join}"))?
    }

    pub(crate) async fn write_runtime_file(yaml: &str) -> Result<PathBuf> {
        let path = dirs::app_home_dir()?.join(files::RUNTIME_CONFIG);
        help::save_yaml_str(&path, yaml, Some("# Generated by Clash Verge")).await?;
        Ok(path)
    }

    pub async fn generate() -> Result<()> {
        let profiles = Self::profiles().await.latest_arc();
        Self::generate_with_profiles(&profiles).await
    }

    pub(crate) async fn generate_with_profiles(profiles: &IProfiles) -> Result<()> {
        let (mut config, exists_keys, logs, dns_override) = enhance::render_runtime_config(profiles).await?;

        resolve_provider_path_conflicts(&mut config, &dirs::app_home_dir()?)?;
        sanitize_tunnels_proxy(&mut config);
        // Apply only to generated core config so the saved choice survives the next launch.
        if let Some(port) = MixedPort::session_fallback() {
            config.insert(MIXED_PORT_KEY.into(), port.into());
        }

        Self::runtime().await.edit_draft(|d| {
            *d = IRuntime {
                config: Some(config),
                dns_override: Some(dns_override),
                exists_keys,
                chain_logs: logs,
            }
        });

        Ok(())
    }

    pub async fn verify_config_initialization() {
        if Self::startup_core_block_reason().is_some() {
            return;
        }

        let backoff = ExponentialBuilder::default()
            .with_min_delay(std::time::Duration::from_millis(100))
            .with_max_delay(std::time::Duration::from_secs(2))
            .with_factor(2.0)
            .with_max_times(10);

        if let Err(e) = (|| async {
            if Self::runtime().await.latest_arc().config.is_some() {
                return Ok::<(), anyhow::Error>(());
            }
            Self::generate().await
        })
        .retry(backoff)
        .await
        {
            logging!(error, Type::Setup, "Config init verification failed: {e:#}");
        }
    }

    /// Commits drafts during exit/restart/shutdown so user changes are not lost.
    /// A config with nothing staged keeps its file, so its timestamps stay put.
    pub async fn apply_all_and_save_file() {
        logging!(debug, Type::Config, "save all draft data");
        let save_clash_task = AsyncHandler::spawn(|| async {
            let clash = Self::clash().await;
            if clash.apply() {
                logging_error!(Type::Config, clash.data_arc().save_config().await);
            }
        });

        let save_verge_task = AsyncHandler::spawn(|| async {
            let verge = Self::verge().await;
            if verge.apply() {
                logging_error!(Type::Config, verge.data_arc().save_file().await);
            }
        });

        let save_profiles_task = AsyncHandler::spawn(|| async {
            let _profile_write = super::profiles::PROFILE_WRITE_LOCK.lock().await;
            let profiles = Self::profiles().await;
            if profiles.apply() {
                logging_error!(Type::Config, save_profiles(&profiles.data_arc()).await);
            }
        });

        let _ = tokio::join!(save_clash_task, save_verge_task, save_profiles_task);
        logging!(info, Type::Config, "save all draft data finished");
    }
}

type Refusal = (NoticeStatus, String);

#[derive(Debug, PartialEq, Eq)]
enum Start {
    /// The subscription file as it is.
    Fresh,
    /// The last good copy of it.
    Copy,
    /// Neither: nothing to run but the bare settings.
    Refused(Refusal),
}

/// OrigamiVPN: a damaged subscription file must not leave the core without a single server while its
/// last good copy lies next to it.
async fn start_with_a_copy<T, TF, P, PF, U, UF>(try_start: T, put_back: P, undo: U) -> Start
where
    T: Fn() -> TF,
    TF: Future<Output = std::result::Result<bool, Refusal>>,
    P: FnOnce() -> PF,
    PF: Future<Output = bool>,
    U: FnOnce() -> UF,
    UF: Future<Output = ()>,
{
    let first = try_start().await;
    if first == Ok(true) || !put_back().await {
        return first.map_or_else(Start::Refused, |_| Start::Fresh);
    }
    if try_start().await == Ok(true) {
        return Start::Copy;
    }
    // The file is not to blame, and it is the newer one.
    undo().await;
    match first {
        Ok(_) => try_start().await.map_or_else(Start::Refused, |_| Start::Fresh),
        Err(refusal) => Start::Refused(refusal),
    }
}

const CHECK_TRIES: u32 = 4;
const CHECK_PAUSE: std::time::Duration = std::time::Duration::from_millis(500);

/// A check that did not run (another one is running, the core's file is held by an antivirus) says
/// nothing about the settings, so it is asked again; a refusal is final at once.
async fn check_patiently<F, Fut>(check: F) -> Result<ValidationOutcome>
where
    F: Fn() -> Fut,
    Fut: Future<Output = Result<ValidationOutcome>>,
{
    let mut tries = 1;
    loop {
        let outcome = check().await;
        let is_answer = matches!(
            outcome,
            Ok(ValidationOutcome::Valid | ValidationOutcome::Invalid { .. })
        );
        if is_answer || tries >= CHECK_TRIES {
            return outcome;
        }
        tries += 1;
        sleep(CHECK_PAUSE).await;
    }
}

fn sanitize_tunnels_proxy(config: &mut Mapping) {
    if !config
        .get("tunnels")
        .and_then(|v| v.as_sequence())
        .is_some_and(|t| tunnels_need_validation(t))
    {
        return;
    }

    let mut valid: HashSet<String> = HashSet::with_capacity(64);
    collect_names(config, "proxies", &mut valid);
    collect_names(config, "proxy-groups", &mut valid);

    valid.insert("DIRECT".into());
    valid.insert("REJECT".into());

    let Some(tunnels) = config.get_mut("tunnels").and_then(|v| v.as_sequence_mut()) else {
        return;
    };

    for item in tunnels {
        let Some(tunnel) = item.as_mapping_mut() else { continue };

        let Some(proxy_name) = tunnel.get("proxy").and_then(|v| v.as_str()) else {
            continue;
        };

        if proxy_name == "DIRECT" || proxy_name == "REJECT" {
            continue;
        }

        if !valid.contains(proxy_name) {
            tunnel.remove("proxy");
        }
    }
}

fn tunnels_need_validation(tunnels: &[Value]) -> bool {
    tunnels.iter().any(|item| {
        item.as_mapping()
            .and_then(|t| t.get("proxy"))
            .and_then(|p| p.as_str())
            .is_some_and(|name| name != "DIRECT" && name != "REJECT")
    })
}

fn collect_names(config: &Mapping, list_key: &str, out: &mut HashSet<String>) {
    let Some(Value::Sequence(seq)) = config.get(list_key) else {
        return;
    };

    for item in seq {
        let Value::Mapping(map) = item else {
            continue;
        };
        if let Some(Value::String(n)) = map.get("name")
            && !n.is_empty()
        {
            out.insert(n.into());
        }
    }
}

#[cfg(test)]
mod start_tests {
    use super::*;
    use parking_lot::Mutex;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn refused() -> Refusal {
        (NoticeStatus::ConfigValidateBootError, "bad file".into())
    }

    type Tried = std::result::Result<bool, Refusal>;

    async fn start(try_file: fn(&str) -> Tried, has_copy: bool) -> (Start, std::string::String) {
        let file = Mutex::new("cut".to_owned());
        let start = start_with_a_copy(
            || async { try_file(&file.lock()) },
            || async {
                if has_copy {
                    *file.lock() = "copy".to_owned();
                }
                has_copy
            },
            || async { *file.lock() = "cut".to_owned() },
        )
        .await;
        (start, file.into_inner())
    }

    #[tokio::test]
    async fn a_damaged_subscription_starts_from_its_copy() {
        let cut = || "cut".to_owned();
        let copy = || "copy".to_owned();
        assert_eq!(start(|_| Ok(true), true).await, (Start::Fresh, cut()));
        let only_copy = |file: &str| if file == "copy" { Ok(true) } else { Err(refused()) };
        assert_eq!(start(only_copy, true).await, (Start::Copy, copy()));
        // Valid YAML, but cut before the rules: the core would send everything direct.
        assert_eq!(start(|file| Ok(file == "copy"), true).await, (Start::Copy, copy()));
        assert_eq!(start(|_| Ok(false), true).await, (Start::Fresh, cut()));
        assert_eq!(start(|_| Ok(false), false).await, (Start::Fresh, cut()));
        // Something else is broken: the newer file stays.
        for has_copy in [true, false] {
            assert_eq!(
                start(|_| Err(refused()), has_copy).await,
                (Start::Refused(refused()), cut())
            );
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_check_that_did_not_run_is_asked_again() {
        let asked = AtomicU32::new(0);
        let outcome = check_patiently(|| async {
            match asked.fetch_add(1, Ordering::Relaxed) {
                0 => Ok(ValidationOutcome::Busy),
                1 => Err(anyhow!("the core's file is held")),
                _ => Ok(ValidationOutcome::Valid),
            }
        })
        .await;
        assert!(outcome.is_ok_and(|outcome| outcome.is_valid()));

        let asked = AtomicU32::new(0);
        let outcome = check_patiently(|| async {
            asked.fetch_add(1, Ordering::Relaxed);
            Ok(ValidationOutcome::invalid_from_message("bad file"))
        })
        .await;
        assert!(outcome.is_ok_and(|outcome| !outcome.is_valid()));
        assert_eq!(asked.load(Ordering::Relaxed), 1);
    }
}
