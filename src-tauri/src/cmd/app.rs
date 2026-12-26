use super::CmdResult;
use crate::{
    cmd::StringifyErr as _,
    core::{
        SilentUpdater,
        updater::{DownloadEvent, InstallUpdateOutcome, was_refused},
    },
    feat,
    utils::dirs,
};
use clash_verge_logging::{Type, logging};
use tauri::{AppHandle, Manager as _, ipc::Channel};
use tristr::alias::String;

#[tauri::command]
#[specta::specta]
pub async fn open_app_dir() -> CmdResult<()> {
    let app_dir = dirs::app_home_dir().stringify_err()?;
    open::that(app_dir).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub async fn open_core_dir() -> CmdResult<()> {
    let core_dir = tauri::utils::platform::current_exe().stringify_err()?;
    let core_dir = core_dir.parent().ok_or("failed to get core dir")?;
    open::that(core_dir).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub async fn open_logs_dir() -> CmdResult<()> {
    let log_dir = dirs::app_logs_dir().stringify_err()?;
    open::that(log_dir).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn open_devtools(app_handle: AppHandle) {
    if let Some(window) = app_handle.get_webview_window("main") {
        if !window.is_devtools_open() {
            window.open_devtools();
        } else {
            window.close_devtools();
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn exit_app() {
    feat::quit().await;
}

#[tauri::command]
#[specta::specta]
pub async fn restart_app() -> CmdResult<()> {
    feat::restart_app().await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn install_update(
    app_handle: AppHandle,
    version: std::string::String,
    on_event: Channel<DownloadEvent>,
) -> CmdResult<InstallUpdateOutcome> {
    SilentUpdater::global()
        .install_update(&app_handle, &version, |event| {
            let _ = on_event.send(event);
        })
        .await
        .map_err(|error| install_failure(&error))
}

/// OrigamiVPN: Windows answers the same when the person says "No" and when an antivirus stops the installer.
fn install_failure(error: &anyhow::Error) -> super::CommandFailure {
    logging!(warn, Type::System, "Failed to install the update: {error:#}");
    if was_refused(error) {
        return super::coded_error("UPDATE_REFUSED", "");
    }
    super::CommandFailure::plain(format_args!("{error:#}"))
}

#[tauri::command]
#[specta::specta]
pub fn cancel_update_download() {
    SilentUpdater::global().cancel_download();
}

#[tauri::command]
#[specta::specta]
pub fn get_app_dir() -> CmdResult<std::string::String> {
    let app_home_dir = dirs::app_home_dir().stringify_err()?.to_string_lossy().into();
    Ok(app_home_dir)
}

#[tauri::command]
#[specta::specta]
pub async fn download_icon_cache(
    url: std::string::String,
    name: std::string::String,
) -> CmdResult<std::string::String> {
    let url: String = url.into();
    let name: String = name.into();
    feat::download_icon_cache(url, name).await.map(Into::into)
}

#[tauri::command]
#[specta::specta]
pub async fn copy_icon_file(path: std::string::String, icon_info: feat::IconInfo) -> CmdResult<std::string::String> {
    let path: String = path.into();
    feat::copy_icon_file(path, icon_info).await.map(Into::into)
}

#[cfg(test)]
mod tests {
    use super::install_failure;

    #[test]
    fn a_refused_installer_is_told_in_plain_words() {
        // "Access is denied" and "the operation was cancelled by the user".
        for code in [5, 1223] {
            let refused = anyhow::Error::from(std::io::Error::from_raw_os_error(code)).context("install");
            assert_eq!(install_failure(&refused).code.as_deref(), Some("UPDATE_REFUSED"));
        }
        let failure = install_failure(&anyhow::anyhow!("no route").context("download"));
        assert_eq!(failure.code, None);
        assert_eq!(failure.detail, "download: no route");
    }
}
