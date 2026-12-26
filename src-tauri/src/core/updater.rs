use crate::{
    config::Config,
    core::{
        handle::Handle,
        tray::{TRAY_ID, Tray},
    },
    singleton,
    utils::{dirs, window_manager::WindowManager},
};
use anyhow::{Context as _, Result};
use clash_verge_logging::{Type, logging, logging_error};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};
use tauri_plugin_updater::{Update, UpdaterExt as _};
use tokio_util::sync::CancellationToken;

pub struct SilentUpdater {
    manual_cancel: Mutex<Option<CancellationToken>>,
    background_cancel: Mutex<Option<CancellationToken>>,
    download_lock: tokio::sync::Mutex<()>,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum InstallUpdateOutcome {
    Installed,
    Cancelled,
    UpdateChanged,
}

singleton!(SilentUpdater, SILENT_UPDATER);

impl SilentUpdater {
    const fn new() -> Self {
        Self {
            manual_cancel: Mutex::new(None),
            background_cancel: Mutex::new(None),
            download_lock: tokio::sync::Mutex::const_new(()),
        }
    }
}

#[derive(Serialize, Deserialize)]
struct UpdateCacheMeta {
    version: String,
}

impl SilentUpdater {
    fn cache_dir() -> Result<PathBuf> {
        Ok(dirs::app_home_dir()?.join("update_cache"))
    }

    /// Writes the payload through a temp file so a crash leaves no partial `pending_update.bin`;
    /// installer-sized IO stays off the async runtime.
    async fn write_cache(bytes: Vec<u8>, version: &str) -> Result<()> {
        let cache_dir = Self::cache_dir()?;
        let version = version.to_owned();
        tokio::task::spawn_blocking(move || -> Result<()> {
            std::fs::create_dir_all(&cache_dir)
                .with_context(|| format!("failed to create update cache directory {}", cache_dir.display()))?;

            let bin_path = cache_dir.join("pending_update.bin");
            let tmp_path = cache_dir.join("pending_update.bin.tmp");
            std::fs::write(&tmp_path, &bytes)
                .with_context(|| format!("failed to write update cache {}", tmp_path.display()))?;
            std::fs::rename(&tmp_path, &bin_path)
                .with_context(|| format!("failed to rename update cache {}", bin_path.display()))?;

            let meta = UpdateCacheMeta { version };
            let meta_path = cache_dir.join("pending_update.json");
            std::fs::write(&meta_path, serde_json::to_string_pretty(&meta)?)
                .with_context(|| format!("failed to write update metadata {}", meta_path.display()))?;

            logging!(
                info,
                Type::System,
                "Update cache written: version={}, size={} bytes",
                meta.version,
                bytes.len()
            );
            Ok(())
        })
        .await?
    }

    async fn read_cache_bytes() -> Result<Vec<u8>> {
        let bin_path = Self::cache_dir()?.join("pending_update.bin");
        tokio::task::spawn_blocking(move || {
            std::fs::read(&bin_path).with_context(|| format!("failed to read update cache {}", bin_path.display()))
        })
        .await?
    }

    fn read_cache_meta() -> Result<UpdateCacheMeta> {
        let meta_path = Self::cache_dir()?.join("pending_update.json");
        let content = std::fs::read_to_string(meta_path)?;
        Ok(serde_json::from_str(&content)?)
    }

    fn skipped_version() -> Option<String> {
        let path = Self::cache_dir().ok()?.join("skipped_version");
        std::fs::read_to_string(path).ok().map(|v| v.trim().to_owned())
    }

    fn remember_skipped(version: &str) {
        let Ok(cache_dir) = Self::cache_dir() else {
            return;
        };
        if let Err(e) = std::fs::write(cache_dir.join("skipped_version"), version) {
            logging!(warn, Type::System, "Failed to remember the postponed update: {e}");
        }
    }

    async fn delete_cache() {
        if let Ok(cache_dir) = Self::cache_dir()
            && cache_dir.exists()
        {
            let display = cache_dir.display().to_string();
            match tokio::task::spawn_blocking(move || std::fs::remove_dir_all(&cache_dir)).await {
                Ok(Ok(())) => logging!(info, Type::System, "Update cache deleted"),
                Ok(Err(e)) => logging!(warn, Type::System, "Failed to delete update cache {display}: {e}"),
                Err(e) => logging!(warn, Type::System, "Failed to delete update cache {display}: {e}"),
            }
        }
    }

    /// Returns the cached installer for `update`, deleting a cache that does not match it.
    async fn verified_cache(update: &Update) -> Option<Vec<u8>> {
        let meta = match Self::read_cache_meta() {
            Ok(meta) => meta,
            // A bin without its meta comes from an interrupted write.
            Err(_) => {
                Self::delete_cache().await;
                return None;
            }
        };
        let bytes = if meta.version == update.version {
            Self::read_cache_bytes().await.and_then(|bytes| {
                update.verify(&bytes)?;
                Ok(bytes)
            })
        } else {
            Err(anyhow::anyhow!("server offers v{}", update.version))
        };
        match bytes {
            Ok(bytes) => Some(bytes),
            Err(e) => {
                logging!(
                    info,
                    Type::System,
                    "Update cache v{} is unusable: {e:#}, cleaning up",
                    meta.version
                );
                Self::delete_cache().await;
                None
            }
        }
    }
}

pub fn is_build_to_stable(current: &str, remote: &str) -> bool {
    let Some((base, build)) = current.trim_start_matches('v').split_once('+') else {
        return false;
    };
    !build.is_empty() && !base.contains('-') && base == remote.trim_start_matches('v')
}

/// Compares numeric version components after stripping version suffixes.
fn version_lte(a: &str, b: &str) -> bool {
    let parse = |v: &str| -> Vec<u64> {
        v.trim_start_matches('v')
            .split(['-', '+'])
            .next()
            .unwrap_or("0")
            .split('.')
            .filter_map(|part| part.parse::<u64>().ok())
            .collect()
    };

    let a_parts = parse(a);
    let b_parts = parse(b);
    let len = a_parts.len().max(b_parts.len());

    for i in 0..len {
        let av = a_parts.get(i).copied().unwrap_or(0);
        let bv = b_parts.get(i).copied().unwrap_or(0);
        if av < bv {
            return true;
        }
        if av > bv {
            return false;
        }
    }
    true // equal
}

/// Maps UI language to one of the three NSIS translations, defaulting to English.
#[cfg(target_os = "windows")]
fn nsis_language_id(app_language: &str) -> &'static str {
    match app_language {
        "zh" | "zhtw" => "2052", // SimpChinese
        "ru" => "1049",          // Russian
        "vi" => "1066",          // Vietnamese
        _ => "1033",             // English
    }
}

/// Same wire shape as the updater plugin's JS `DownloadEvent`, plus `Installing` when the
/// install starts.
#[derive(Clone, Serialize, specta::Type)]
#[serde(tag = "event", content = "data")]
pub enum DownloadEvent {
    #[serde(rename_all = "camelCase")]
    Started {
        content_length: Option<u64>,
    },
    #[serde(rename_all = "camelCase")]
    Progress {
        chunk_length: usize,
    },
    Finished,
    Installing,
}

// OrigamiVPN: GitHub first, then our own copy of the release behind the subscription host, which
// opens from Russia when GitHub is slow. The copy holds the same signed files, and the updater
// checks the signature against our key, so the mirror cannot swap them.
const GITHUB_RELEASES: &str = "https://github.com/Origamidnd/origami-client/releases/download/";
const MIRROR: &str = "https://sub.origamivpn.pro/client/";
/// A source delivering less than this per window is dropped for the next one.
const MIN_PROGRESS: u64 = 1024 * 1024;
const PROGRESS_WINDOW: Duration = Duration::from_secs(30);
// The Windows prompt waits for the person.
#[cfg(target_os = "windows")]
const INSTALL_TIMEOUT: Duration = Duration::from_secs(600);
#[cfg(not(target_os = "windows"))]
const INSTALL_TIMEOUT: Duration = Duration::from_secs(120);

/// The manifest's URL, then the same file on the mirror (`<tag>/<file>`).
fn download_sources(url: &tauri::Url) -> Vec<tauri::Url> {
    let mut sources = vec![url.clone()];
    if let Some(rest) = url.as_str().strip_prefix(GITHUB_RELEASES)
        && let Ok(mirror) = tauri::Url::parse(&format!("{MIRROR}{rest}"))
    {
        sources.push(mirror);
    }
    sources
}

/// Tries every source with a throughput floor, then again stopping only on a stall, so a link
/// that is slow everywhere still finishes.
async fn download(update: &Update, on_event: impl Fn(DownloadEvent) + Sync) -> Result<Vec<u8>> {
    let sources = download_sources(&update.download_url);
    let mut last_error = None;
    for floor in [MIN_PROGRESS, 1] {
        for url in &sources {
            logging!(info, Type::System, "Downloading update v{} from {url}", update.version);
            match download_from(update, url, floor, &on_event).await {
                Ok(bytes) => {
                    on_event(DownloadEvent::Finished);
                    return Ok(bytes);
                }
                Err(e) => {
                    logging!(warn, Type::System, "Update download from {url} failed: {e:#}");
                    last_error = Some(e);
                }
            }
        }
    }
    Err(last_error.unwrap_or_else(|| anyhow::anyhow!("no update download source")))
}

async fn download_from(
    update: &Update,
    url: &tauri::Url,
    floor: u64,
    on_event: &(impl Fn(DownloadEvent) + Sync),
) -> Result<Vec<u8>> {
    let mut source = update.clone();
    source.download_url = url.clone();
    let received = AtomicU64::new(0);
    let mut started = false;
    let fetch = source.download(
        |chunk_length, content_length| {
            if !std::mem::replace(&mut started, true) {
                on_event(DownloadEvent::Started { content_length });
            }
            received.fetch_add(chunk_length as u64, Ordering::Relaxed);
            on_event(DownloadEvent::Progress { chunk_length });
        },
        || {},
    );
    tokio::pin!(fetch);
    let mut seen = 0;
    loop {
        tokio::select! {
            result = &mut fetch => return Ok(result?),
            () = tokio::time::sleep(PROGRESS_WINDOW) => {
                let total = received.load(Ordering::Relaxed);
                anyhow::ensure!(total - seen >= floor, "only {} bytes in {PROGRESS_WINDOW:?}", total - seen);
                seen = total;
            }
        }
    }
}

/// The whole check, every address included. A connection that opens and then goes silent would
/// otherwise keep the startup splash on screen and stop the background loop until the next launch.
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);

/// OrigamiVPN: the limit for each update address in turn (GitHub, then our mirror). The plugin
/// applies its builder timeout to each check request only; the download it returns has none.
const ENDPOINT_TIMEOUT: Duration = Duration::from_secs(12);

/// OrigamiVPN: right after launch the core can come up dead until the link watch restarts it
/// (seen in the VM 18.11: 1-2 minutes). The check before a startup install waits that out.
const STARTUP_CHECK_ATTEMPTS: u32 = 4;
const STARTUP_CHECK_PAUSE: Duration = Duration::from_secs(20);

/// Runs `attempt` until it succeeds, at most `attempts` times, pausing between tries.
async fn with_retries<T, F, Fut>(attempts: u32, pause: Duration, mut attempt: F) -> Result<T>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<T>>,
{
    let mut tried = 1;
    loop {
        match attempt().await {
            Ok(value) => return Ok(value),
            Err(e) if tried >= attempts => return Err(e),
            Err(e) => {
                logging!(
                    info,
                    Type::System,
                    "Update check {tried}/{attempts} failed: {e:#}, retrying in {}s",
                    pause.as_secs()
                );
                tried += 1;
                tokio::time::sleep(pause).await;
            }
        }
    }
}

async fn within_check_timeout<T, E>(check: impl std::future::Future<Output = std::result::Result<T, E>>) -> Result<T>
where
    E: std::error::Error + Send + Sync + 'static,
{
    Ok(tokio::time::timeout(CHECK_TIMEOUT, check)
        .await
        .context("update check timed out")??)
}

/// The person answered "No" to the Windows prompt for administrator rights, or an antivirus stopped
/// the installer: Windows gives the same answer.
pub fn was_refused(error: &anyhow::Error) -> bool {
    const ERROR_CANCELLED: i32 = 1223;
    const SE_ERR_ACCESSDENIED: i32 = 5;
    error.chain().any(|cause| {
        cause
            .downcast_ref::<std::io::Error>()
            .is_some_and(|error| matches!(error.raw_os_error(), Some(ERROR_CANCELLED | SE_ERR_ACCESSDENIED)))
            || matches!(
                cause.downcast_ref::<tauri_plugin_updater::Error>(),
                Some(tauri_plugin_updater::Error::Io(error))
                    if error.kind() == std::io::ErrorKind::PermissionDenied
                        || matches!(error.raw_os_error(), Some(ERROR_CANCELLED | SE_ERR_ACCESSDENIED))
            )
    })
}

impl SilentUpdater {
    /// Checks the server; Windows receives `/LANG` to suppress the NSIS language dialog,
    /// see `packages/windows/installer.nsi`.
    async fn check(app_handle: &tauri::AppHandle) -> Result<Option<Update>> {
        let updater_builder = app_handle.updater_builder().timeout(ENDPOINT_TIMEOUT);
        #[cfg(target_os = "windows")]
        let updater_builder = {
            let verge_lang = Config::verge().await.latest_arc().language.clone();
            let lang_id = nsis_language_id(&clash_verge_i18n::current_language(verge_lang.as_deref()));
            updater_builder.installer_arg(format!("/LANG={lang_id}"))
        };
        #[cfg(target_os = "windows")]
        let updater_builder = {
            // Takes the place of the plugin's own hook, which only does the second line.
            let app = app_handle.clone();
            updater_builder.on_before_exit(move || {
                crate::feat::release_the_proxy_before_installer();
                app.cleanup_before_exit();
            })
        };
        within_check_timeout(updater_builder.build()?.check()).await
    }

    /// Installs verified bytes. The download is dropped after a failure, so it does not trigger again,
    /// but not when the person only declined the Windows prompt. A timeout abandons the await, not the
    /// detached install task; a successful Windows install exits the process inside the plugin (#2558),
    /// and the next start drops a download that is no longer newer.
    async fn install(update: Update, bytes: Vec<u8>) -> Result<()> {
        let had_window = WindowManager::is_main_window_visible(WindowManager::get_main_window().as_ref());
        let install = tokio::task::spawn_blocking(move || update.install(&bytes));
        let result = match tokio::time::timeout(INSTALL_TIMEOUT, install).await {
            Ok(result) => result.map_err(anyhow::Error::from).and_then(|done| Ok(done?)),
            Err(_) => Err(anyhow::anyhow!(
                "install timed out after {INSTALL_TIMEOUT:?}; it may still finish in the background"
            )),
        };
        if !result.as_ref().is_err_and(was_refused) {
            Self::delete_cache().await;
        }
        if cfg!(target_os = "windows") && result.is_err() {
            crate::feat::put_the_proxy_back().await;
            Self::come_back(had_window).await;
        }
        result
    }

    /// Before the installer the app takes its tray icon away and hides its windows for good. When the
    /// installer did not start after all, the app goes on, and has to be seen again.
    async fn come_back(had_window: bool) {
        if Handle::app_handle().tray_by_id(TRAY_ID).is_none() {
            logging_error!(Type::Tray, Tray::global().init().await);
            logging_error!(Type::Tray, Tray::global().update_part().await);
        }
        if had_window {
            WindowManager::show_main_window().await;
        }
    }

    /// OrigamiVPN: installs a newer downloaded update at startup, if the user confirms. Upstream
    /// dropped this in favour of its update dialog; here an update installs on the next launch.
    pub async fn try_install_on_startup(&self, app_handle: &tauri::AppHandle) -> bool {
        if let Some(manager) = crate::utils::package::system_package_manager() {
            logging!(
                info,
                Type::System,
                "Updates come from {manager}, skipping the built-in updater"
            );
            Self::delete_cache().await;
            return false;
        }
        if !Config::verge().await.latest_arc().auto_check_update.unwrap_or(true) {
            Self::delete_cache().await;
            return false;
        }

        let current_version = env!("CARGO_PKG_VERSION");

        let meta = match Self::read_cache_meta() {
            Ok(meta) => meta,
            Err(_) => return false, // No cache, nothing to do
        };

        let cached_version = &meta.version;

        if !is_build_to_stable(current_version, cached_version) && version_lte(cached_version, current_version) {
            logging!(
                info,
                Type::System,
                "Update cache version ({}) <= current ({}), cleaning up",
                cached_version,
                current_version
            );
            Self::delete_cache().await;
            return false;
        }

        logging!(
            info,
            Type::System,
            "Update cache version ({}) > current ({}), asking user to install",
            cached_version,
            current_version
        );

        // OrigamiVPN: "Later" postpones this version for good; a newer download asks again,
        // and Settings can still install it.
        if Self::skipped_version().as_deref() == Some(cached_version.as_str()) {
            logging!(
                info,
                Type::System,
                "Update v{cached_version} was postponed, not asking again"
            );
            return false;
        }

        // Preserve the cache when skipped so Settings can install it without downloading again.
        if !Self::ask_user_to_install(app_handle, cached_version).await {
            logging!(info, Type::System, "User skipped update install, starting normally");
            Self::remember_skipped(cached_version);
            return false;
        }

        // The same slot as the dialog's install, so the two cannot run together.
        {
            let mut slot = self.manual_cancel.lock();
            if slot.is_some() {
                return false;
            }
            *slot = Some(CancellationToken::new());
        }
        // Shown right after the click, so the check and the UAC prompt do not look like nothing
        // happened.
        Self::show_update_splash(app_handle, cached_version);
        let installed = self.install_cached(app_handle).await;
        self.manual_cancel.lock().take();
        if installed != AtStart::Installing {
            Self::close_update_splash(app_handle);
        }
        match installed {
            AtStart::Refused => {
                Self::say_not_installed(app_handle, &clash_verge_i18n::t!("notifications.updateRefused.body"));
            }
            AtStart::Failed => {
                Self::say_not_installed(app_handle, &clash_verge_i18n::t!("notifications.updateFailed.body"));
            }
            AtStart::Installing | AtStart::NotNeeded => {}
        }
        installed == AtStart::Installing
    }

    async fn install_cached(&self, app_handle: &tauri::AppHandle) -> AtStart {
        let update = match with_retries(STARTUP_CHECK_ATTEMPTS, STARTUP_CHECK_PAUSE, || Self::check(app_handle)).await {
            Ok(Some(update)) => update,
            Ok(None) => {
                logging!(
                    info,
                    Type::System,
                    "No update available from server, cache may be stale, cleaning up"
                );
                Self::delete_cache().await;
                return AtStart::NotNeeded;
            }
            Err(e) => {
                logging!(
                    warn,
                    Type::System,
                    "Failed to check for update at startup: {e:#}, will retry next launch"
                );
                return AtStart::Failed; // Keep cache for next attempt
            }
        };

        let Some(bytes) = Self::verified_cache(&update).await else {
            return AtStart::Failed;
        };
        let version = update.version.clone();
        logging!(info, Type::System, "Installing cached update v{version} at startup...");
        match Self::install(update, bytes).await {
            Ok(()) => {
                logging!(info, Type::System, "Update v{version} install triggered at startup");
                AtStart::Installing
            }
            Err(e) => {
                logging!(warn, Type::System, "Startup install failed: {e:#}");
                if was_refused(&e) {
                    AtStart::Refused
                } else {
                    AtStart::Failed
                }
            }
        }
    }

    /// Installs `version` for the update dialog, reusing the cache when it holds that version;
    /// A changed offer must be confirmed again before downloading or installing it.
    pub async fn install_update(
        &self,
        app_handle: &tauri::AppHandle,
        version: &str,
        on_event: impl Fn(DownloadEvent) + Sync,
    ) -> Result<InstallUpdateOutcome> {
        let cancel = CancellationToken::new();
        {
            let mut slot = self.manual_cancel.lock();
            anyhow::ensure!(slot.is_none(), "an update install is already in progress");
            *slot = Some(cancel.clone());
        }
        let prepared = tokio::select! {
            prepared = self.prepare_install(app_handle, version, &on_event) => Some(prepared),
            () = cancel.cancelled() => None,
        };
        // `cancel_download` cancels under the lock, so once the token is taken back its state is
        // final; a cancel during the last synchronous poll of `prepare_install` still wins.
        self.manual_cancel.lock().take();
        let Some(prepared) = prepared.filter(|_| !cancel.is_cancelled()).transpose()? else {
            logging!(info, Type::System, "Update v{version} cancelled");
            return Ok(InstallUpdateOutcome::Cancelled);
        };
        let Some((update, bytes)) = prepared else {
            return Ok(InstallUpdateOutcome::UpdateChanged);
        };

        logging!(info, Type::System, "Installing update v{version}...");
        on_event(DownloadEvent::Installing);
        Self::install(update, bytes).await?;
        Ok(InstallUpdateOutcome::Installed)
    }

    async fn prepare_install(
        &self,
        app_handle: &tauri::AppHandle,
        version: &str,
        on_event: &(impl Fn(DownloadEvent) + Sync),
    ) -> Result<Option<(Update, Vec<u8>)>> {
        let Some(update) = Self::check(app_handle)
            .await?
            .filter(|update| update.version == version)
        else {
            return Ok(None);
        };
        let _download_guard = self.download_lock.lock().await;
        let bytes = match Self::verified_cache(&update).await {
            Some(bytes) => bytes,
            None => download(&update, on_event).await?,
        };
        Ok(Some((update, bytes)))
    }

    pub fn cancel_download(&self) {
        let mut slot = self.manual_cancel.lock();
        if let Some(cancel) = slot.take() {
            cancel.cancel();
        }
    }

    /// Drops the downloaded update and aborts a background download in flight.
    pub async fn discard_pending(&self) {
        let cancel = self.background_cancel.lock().take();
        if let Some(cancel) = cancel {
            cancel.cancel();
        }
        Self::delete_cache().await;
    }
}

/// How the install a person agreed to at start went.
#[derive(Clone, Copy, PartialEq, Eq)]
enum AtStart {
    Installing,
    /// There is nothing to install any more.
    NotNeeded,
    Refused,
    Failed,
}

impl SilentUpdater {
    fn say_not_installed(app_handle: &tauri::AppHandle, why: &str) {
        use tauri_plugin_dialog::{DialogExt as _, MessageDialogKind};

        app_handle
            .dialog()
            .message(why)
            .title(clash_verge_i18n::t!("notifications.updateFailed.title"))
            .kind(MessageDialogKind::Warning)
            .show(|_| {});
    }

    async fn ask_user_to_install(app_handle: &tauri::AppHandle, version: &str) -> bool {
        use tauri_plugin_dialog::{DialogExt as _, MessageDialogButtons, MessageDialogKind};

        let title = clash_verge_i18n::t!("notifications.updateReady.title");
        let mut body = clash_verge_i18n::t!("notifications.updateReady.body").replace("{version}", version);
        // The script and the door live in this process, so nothing holds AI sites while it is replaced.
        if crate::core::ai_guard::is_on(&Config::verge().await.latest_arc()) {
            body.push_str("\n\n");
            body.push_str(&clash_verge_i18n::t!("notifications.updateReady.aiOnly"));
        }
        let install_now = clash_verge_i18n::t!("notifications.updateReady.installNow").into_owned();
        let later = clash_verge_i18n::t!("notifications.updateReady.later").into_owned();

        let (tx, rx) = tokio::sync::oneshot::channel();

        let mut dialog = app_handle
            .dialog()
            .message(body)
            .title(title)
            .buttons(MessageDialogButtons::OkCancelCustom(install_now, later))
            .kind(MessageDialogKind::Info);
        // OrigamiVPN: owned by the main window, so a click on the app cannot bury the prompt
        // under it (the window is disabled while the prompt is open).
        if let Some(window) = crate::utils::window_manager::WindowManager::get_main_window() {
            dialog = dialog.parent(&window);
        }
        dialog.show(move |confirmed| {
            let _ = tx.send(confirmed);
        });

        rx.await.unwrap_or(false)
    }
}

impl SilentUpdater {
    /// Uses injected HTML so the splash has no bundled-file dependency.
    /// OrigamiVPN: paper look of the app, the crane inline, text in the app language.
    fn show_update_splash(app_handle: &tauri::AppHandle, version: &str) {
        use base64::Engine as _;
        use tauri::{WebviewUrl, WebviewWindowBuilder};

        let title = clash_verge_i18n::t!("notifications.updateInstalling.title");
        let body = clash_verge_i18n::t!("notifications.updateInstalling.body").replace("{version}", version);

        let window = match WebviewWindowBuilder::new(app_handle, "update-splash", WebviewUrl::App("index.html".into()))
            .title(title.as_ref())
            // With its title bar: without the internet it stays for minutes, and may be closed.
            .inner_size(360.0, 220.0)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .center()
            .visible(true)
            .build()
        {
            Ok(w) => w,
            Err(e) => {
                logging!(warn, Type::System, "Failed to create update splash: {e}");
                return;
            }
        };

        let crane = base64::engine::general_purpose::STANDARD.encode(include_bytes!("../../icons/128x128@2x.png"));
        let js = format!(
            r#"
            document.documentElement.innerHTML = `
            <head><meta charset="utf-8"/><style>
              *{{margin:0;padding:0;box-sizing:border-box}}
              html,body{{height:100%;overflow:hidden;user-select:none;-webkit-user-select:none;
                font-family:"Segoe UI Variable Text","Segoe UI",system-ui,sans-serif}}
              body{{background:#F2F2EF;color:#16203C;padding:10px}}
              .sheet{{height:100%;border:1.5px dashed #A9ABB3;border-radius:14px;display:flex;flex-direction:column;
                align-items:center;justify-content:center;text-align:center;padding:0 24px}}
              .crane{{width:72px;height:72px;margin-bottom:12px;animation:float 2.4s ease-in-out infinite}}
              .title{{font-size:17px;font-weight:700;margin-bottom:6px}}
              .sub{{font-size:12.5px;line-height:1.4;color:#5B6078;margin-bottom:16px}}
              .bar{{width:180px;height:4px;background:#ECECE8;border-radius:2px;overflow:hidden}}
              .fill{{height:100%;width:30%;background:#EE7C34;border-radius:2px;animation:ind 1.5s ease-in-out infinite}}
              @media(prefers-color-scheme:dark){{
                body{{background:#0E1530;color:#F2F2EF}}.sheet{{border-color:#4A5379}}
                .sub{{color:#9EA4BF}}.bar{{background:#222C4D}}
              }}
              @keyframes ind{{0%{{width:0;margin-left:0}}50%{{width:40%;margin-left:30%}}100%{{width:0;margin-left:100%}}}}
              @keyframes float{{0%,100%{{transform:translateY(0)}}50%{{transform:translateY(-4px)}}}}
            </style></head>
            <body><div class="sheet">
              <img class="crane" src="data:image/png;base64,{crane}" alt=""/>
              <div class="title">{title}</div>
              <div class="sub">{body}</div>
              <div class="bar"><div class="fill"></div></div>
            </div></body>`;
            "#
        );

        // The new webview may not accept evaluation immediately.
        std::thread::spawn(move || {
            for attempt in 1..=10 {
                std::thread::sleep(Duration::from_millis(100 * attempt));
                if window.eval(&js).is_ok() {
                    return;
                }
            }
            logging!(
                warn,
                Type::System,
                "Update splash stayed empty: the window refused its content"
            );
        });

        logging!(info, Type::System, "Update splash window shown");
    }

    fn close_update_splash(app_handle: &tauri::AppHandle) {
        use tauri::Manager as _;
        if let Some(window) = app_handle.get_webview_window("update-splash") {
            let _ = window.close();
            logging!(info, Type::System, "Update splash window closed");
        }
    }
}

impl SilentUpdater {
    async fn check_and_download(&self, app_handle: &tauri::AppHandle) -> Result<()> {
        // Registered before reading the switch, so `discard_pending` either cancels it or ran first.
        let cancel = CancellationToken::new();
        *self.background_cancel.lock() = Some(cancel.clone());
        let auto_check = Config::verge().await.latest_arc().auto_check_update.unwrap_or(true)
            && crate::utils::package::system_package_manager().is_none();
        if !auto_check {
            logging!(debug, Type::System, "Silent update skipped: auto_check_update is false");
            return Ok(());
        }

        logging!(info, Type::System, "Silent updater: checking for updates...");

        let updater = app_handle.updater_builder().timeout(ENDPOINT_TIMEOUT).build()?;
        let update = match within_check_timeout(updater.check()).await {
            Ok(Some(update)) => update,
            Ok(None) => {
                logging!(info, Type::System, "Silent updater: no update available");
                return Ok(());
            }
            Err(e) => {
                logging!(warn, Type::System, "Silent updater: check failed: {e}");
                return Err(e);
            }
        };

        let version = update.version.as_str();
        logging!(info, Type::System, "Silent updater: update available: v{version}");

        let download_guard = self.download_lock.lock().await;
        // A discard that arrived while waiting for the lock must not start a doomed download.
        if cancel.is_cancelled() {
            return Ok(());
        }

        if Self::verified_cache(&update).await.is_some() {
            logging!(info, Type::System, "Silent updater: v{version} already cached");
        } else {
            logging!(info, Type::System, "Silent updater: downloading v{version}...");
            let downloaded = tokio::select! {
                bytes = download(&update, |_| {}) => Some(bytes),
                () = cancel.cancelled() => None,
            };
            let Some(bytes) = downloaded else {
                logging!(info, Type::System, "Silent updater: download cancelled");
                return Ok(());
            };
            let bytes = bytes?;
            logging!(info, Type::System, "Silent updater: download complete");
            Self::write_cache(bytes, version).await?;
        }
        drop(download_guard);

        // Serialized with `discard_pending` in the verge patch, which holds the same lock;
        // the deletion itself is idempotent, so it runs after the lock.
        let discard = {
            let _config_write = Config::lock_config_write().await;
            cancel.is_cancelled() || !Config::verge().await.latest_arc().auto_check_update.unwrap_or(true)
        };
        if discard {
            logging!(
                info,
                Type::System,
                "Silent updater: auto check was disabled, discarding v{version}"
            );
            Self::delete_cache().await;
            return Ok(());
        }

        logging!(
            info,
            Type::System,
            "Silent updater: v{version} ready for startup install on next launch"
        );
        Ok(())
    }

    pub async fn start_background_check(&self, app_handle: tauri::AppHandle) {
        // Permanent watcher: daily update cycles for the lifetime of the app.
        logging!(info, Type::System, "Silent updater: background task started");

        tokio::time::sleep(std::time::Duration::from_secs(10)).await;

        loop {
            let cycle_ok = match self.check_and_download(&app_handle).await {
                Ok(()) => true,
                Err(e) => {
                    logging!(warn, Type::System, "Silent updater: cycle error: {e}");
                    false
                }
            };

            tokio::time::sleep(next_cycle_delay(cycle_ok)).await;
        }
    }
}

/// OrigamiVPN: daily after a good cycle; after a failed one (GitHub unreachable through the
/// current server, a slow network at start) a day is too long to wait for the next try.
const fn next_cycle_delay(cycle_ok: bool) -> Duration {
    if cycle_ok {
        Duration::from_secs(24 * 60 * 60)
    } else {
        Duration::from_secs(30 * 60)
    }
}

#[cfg(test)]
mod cycle_delay_tests {
    use super::next_cycle_delay;
    use std::time::Duration;

    #[test]
    fn a_failed_check_is_retried_within_half_an_hour() {
        assert!(next_cycle_delay(false) <= Duration::from_secs(30 * 60));
    }

    #[test]
    fn a_good_check_waits_a_day() {
        assert_eq!(next_cycle_delay(true), Duration::from_secs(24 * 60 * 60));
    }
}

#[cfg(test)]
mod origami_mirror_tests {
    use super::download_sources;

    #[test]
    fn github_release_files_fall_back_to_the_mirror() -> Result<(), tauri::Error> {
        let url = tauri::Url::parse(
            "https://github.com/Origamidnd/origami-client/releases/download/v0.1.7/OrigamiVPN_0.1.7_x64-setup.exe",
        )
        .map_err(|e| tauri::Error::Anyhow(e.into()))?;
        let sources: Vec<String> = download_sources(&url).iter().map(ToString::to_string).collect();
        assert_eq!(
            sources,
            [
                "https://github.com/Origamidnd/origami-client/releases/download/v0.1.7/OrigamiVPN_0.1.7_x64-setup.exe",
                "https://sub.origamivpn.pro/client/v0.1.7/OrigamiVPN_0.1.7_x64-setup.exe",
            ]
        );
        Ok(())
    }

    #[test]
    fn other_urls_have_no_mirror() -> Result<(), tauri::Error> {
        let url = tauri::Url::parse("https://example.com/file.exe").map_err(|e| tauri::Error::Anyhow(e.into()))?;
        assert_eq!(download_sources(&url).len(), 1);
        Ok(())
    }
}

/// Structural: the relaunch happens inside the NSIS installer on Windows, which tests cannot run.
#[cfg(test)]
#[allow(clippy::expect_used, reason = "tests assert by panicking")]
mod installer_relaunch_tests {
    const INSTALLER: &str = include_str!("../../packages/windows/installer.nsi");

    /// The updater plugin hands the installer the old process arguments (`/ARGS`). Passing them
    /// on would start an autostarted session hidden again and re-run a launch deep link import.
    #[test]
    fn installer_relaunches_without_the_previous_arguments() {
        let on_success = INSTALLER
            .split("Function .onInstSuccess")
            .nth(1)
            .and_then(|rest| rest.split("FunctionEnd").next())
            .expect(".onInstSuccess");
        assert!(on_success.contains("RunAsUser"), "{on_success}");
        assert!(!on_success.contains("\"/ARGS\""), "{on_success}");
        assert!(!on_success.contains("\"$R0\""), "{on_success}");
    }
}

#[cfg(test)]
mod check_timeout_tests {
    use super::within_check_timeout;
    use std::time::Duration;

    /// A connection that opens and then goes silent: the check future never resolves.
    #[tokio::test(start_paused = true)]
    async fn a_silent_update_server_does_not_hang_the_check() {
        let silent = std::future::pending::<Result<(), std::io::Error>>();
        let outcome = tokio::time::timeout(Duration::from_secs(3600), within_check_timeout(silent)).await;
        assert!(matches!(outcome, Ok(Err(_))), "the check must give up on its own");
    }
}

/// Structural: the flag lives in `tauri.conf.json`, which the plugin reads at startup.
#[cfg(test)]
#[allow(clippy::expect_used, reason = "tests assert by panicking")]
mod signed_version_tests {
    /// `latest.json` is not signed, so without the flag an old signature that carries no version
    /// could be paired with a new version number. Every published signature carries one.
    #[test]
    fn updates_must_be_signed_for_the_announced_version() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).expect("tauri.conf.json");
        assert_eq!(
            config["plugins"]["updater"]["requireSignedVersion"],
            serde_json::json!(true)
        );
    }
}

/// The plugin asks the addresses one after another. A GitHub that hangs instead of refusing must
/// leave time for the mirror inside the overall limit.
#[cfg(test)]
#[allow(clippy::expect_used, reason = "tests assert by panicking")]
mod endpoint_timeout_tests {
    use super::{CHECK_TIMEOUT, ENDPOINT_TIMEOUT};

    const SOURCE: &str = include_str!("updater.rs");
    const CONFIG: &str = include_str!("../../tauri.conf.json");

    #[test]
    fn every_address_gets_its_turn_within_the_overall_limit() {
        let config: serde_json::Value = serde_json::from_str(CONFIG).expect("tauri.conf.json");
        let endpoints = config["plugins"]["updater"]["endpoints"]
            .as_array()
            .expect("endpoints")
            .len();
        assert!(endpoints >= 2, "GitHub and the mirror");
        let all = ENDPOINT_TIMEOUT
            .checked_mul(u32::try_from(endpoints).expect("count"))
            .expect("sum");
        assert!(all < CHECK_TIMEOUT, "{all:?} must fit in {CHECK_TIMEOUT:?}");
    }

    /// Both checks (the startup prompt and the background loop) must limit each address.
    #[test]
    fn both_checks_limit_each_address() {
        let code = SOURCE.split("mod endpoint_timeout_tests").next().expect("code");
        assert_eq!(code.matches(".timeout(ENDPOINT_TIMEOUT)").count(), 2, "one per check");
        assert!(
            !code.contains("app_handle.updater()?"),
            "the default updater has no limit"
        );
    }
}

#[cfg(test)]
mod startup_retry_tests {
    use super::{STARTUP_CHECK_ATTEMPTS, STARTUP_CHECK_PAUSE, with_retries};
    use std::sync::atomic::{AtomicU32, Ordering};
    use tokio::time::Instant;

    #[tokio::test(start_paused = true)]
    async fn a_core_that_wakes_up_late_still_gets_the_update_installed() {
        // Right after launch the core can be dead until the link watch restarts it: the first
        // checks time out, a later one passes.
        let calls = AtomicU32::new(0);
        let start = Instant::now();
        let result: anyhow::Result<u32> = with_retries(STARTUP_CHECK_ATTEMPTS, STARTUP_CHECK_PAUSE, || async {
            let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
            if n < STARTUP_CHECK_ATTEMPTS {
                Err(anyhow::anyhow!("timed out"))
            } else {
                Ok(n)
            }
        })
        .await;
        assert_eq!(result.ok(), Some(STARTUP_CHECK_ATTEMPTS));
        assert_eq!(start.elapsed(), STARTUP_CHECK_PAUSE * (STARTUP_CHECK_ATTEMPTS - 1));
    }

    #[tokio::test(start_paused = true)]
    async fn gives_up_after_the_last_attempt() {
        let calls = AtomicU32::new(0);
        let result: anyhow::Result<()> = with_retries(STARTUP_CHECK_ATTEMPTS, STARTUP_CHECK_PAUSE, || async {
            calls.fetch_add(1, Ordering::SeqCst);
            Err(anyhow::anyhow!("timed out"))
        })
        .await;
        assert!(result.is_err());
        assert_eq!(calls.load(Ordering::SeqCst), STARTUP_CHECK_ATTEMPTS);
    }
}
