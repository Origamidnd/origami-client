use crate::constants::files::DNS_CONFIG;
use crate::{
    config::{Config, IProfiles, IVerge},
    utils::dirs,
};
use anyhow::Error;
use arc_swap::{ArcSwap, ArcSwapOption};
use backon::{ConstantBuilder, Retryable as _};
use clash_verge_backup_archive::BackupWriter;
use clash_verge_logging::{Type, logging};
use reqwest_dav::list_cmd::{ListEntity, ListFile, ListMultiStatus};
use std::{
    collections::HashMap,
    env::consts::OS,
    fs::File,
    io::{Read, Seek, Write as _},
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
    time::Duration,
};
use tokio::{fs, time::timeout};
use tristr::alias::String;

const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

const TIMEOUT_UPLOAD: u64 = 300;
const TIMEOUT_DOWNLOAD: u64 = 300;
const TIMEOUT_LIST: u64 = 30;
const TIMEOUT_DELETE: u64 = 30;

#[derive(Clone)]
struct WebDavConfig {
    url: String,
    username: String,
    password: String,
}

#[derive(Debug, Clone, Copy, Hash, Eq, PartialEq)]
enum Operation {
    Upload,
    Download,
    List,
    Delete,
}

impl Operation {
    const fn timeout(&self) -> u64 {
        match self {
            Self::Upload => TIMEOUT_UPLOAD,
            Self::Download => TIMEOUT_DOWNLOAD,
            Self::List => TIMEOUT_LIST,
            Self::Delete => TIMEOUT_DELETE,
        }
    }
}

pub struct WebDavClient {
    config: ArcSwapOption<WebDavConfig>,
    clients: ArcSwap<HashMap<Operation, reqwest_dav::Client>>,
}

impl WebDavClient {
    pub fn global() -> &'static Self {
        static WEBDAV_CLIENT: OnceLock<WebDavClient> = OnceLock::new();
        WEBDAV_CLIENT.get_or_init(|| Self {
            config: ArcSwapOption::new(None),
            clients: ArcSwap::new(Arc::new(HashMap::new())),
        })
    }

    async fn get_client(&self, op: Operation) -> Result<reqwest_dav::Client, Error> {
        {
            let clients_map = self.clients.load();
            if let Some(client) = clients_map.get(&op) {
                return Ok(client.clone());
            }
        }

        let config = {
            let existing_config = self.config.load();

            if let Some(cfg_arc) = existing_config.clone() {
                (*cfg_arc).clone()
            } else {
                let verge = Config::verge().await.data_arc();
                if verge.webdav_url.is_none() || verge.webdav_username.is_none() || verge.webdav_password.is_none() {
                    let msg: String =
                        "Unable to create web dav client, please make sure the webdav config is correct".into();
                    return Err(anyhow::Error::msg(msg));
                }

                let config = WebDavConfig {
                    url: verge
                        .webdav_url
                        .clone()
                        .unwrap_or_default()
                        .trim_end_matches('/')
                        .into(),
                    username: verge.webdav_username.clone().unwrap_or_default(),
                    password: verge.webdav_password.clone().unwrap_or_default(),
                };

                self.config.store(Some(Arc::new(config.clone())));
                config
            }
        };

        let client = reqwest_dav::ClientBuilder::new()
            .set_agent(
                reqwest::Client::builder()
                    .use_rustls_tls()
                    .timeout(Duration::from_secs(op.timeout()))
                    .user_agent(format!("clash-verge/{APP_VERSION} ({OS} WebDAV-Client)"))
                    .redirect(reqwest::redirect::Policy::custom(|attempt| {
                        if attempt.previous().len() >= 5 {
                            attempt.error("重定向次数过多")
                        } else {
                            attempt.follow()
                        }
                    }))
                    .build()?,
            )
            .set_host(config.url.into())
            .set_auth(reqwest_dav::Auth::Basic(config.username.into(), config.password.into()))
            .build()?;

        // 直接使用 MKCOL；部分服务器的 depth-0 PROPFIND 会误报解码错误。
        if let Err(e) = client.mkcol(dirs::BACKUP_DIR).await {
            let (status_code, message) = match &e {
                reqwest_dav::Error::Decode(reqwest_dav::DecodeError::Server(server_err)) => {
                    (Some(server_err.response_code), Some(server_err.message.as_str()))
                }
                reqwest_dav::Error::Decode(reqwest_dav::DecodeError::StatusMismatched(status_err)) => {
                    (Some(status_err.response_code), None)
                }
                reqwest_dav::Error::Reqwest(http_err) => (http_err.status().map(|s| s.as_u16()), None),
                _ => (None, None),
            };

            // 409 表示父目录不存在，不能按消息启发式处理。
            if status_code == Some(409) {
                logging!(
                    warn,
                    Type::Backup,
                    "Backup directory cannot be created because its parent folder does not exist"
                );
                self.reset();
                return Err(anyhow::Error::msg(
                    "Failed to create backup directory: parent directory does not exist",
                ));
            }

            // 405 是标准的已存在响应；部分服务器只在消息里说明。
            let already_exists = status_code == Some(405)
                || message.is_some_and(|m| {
                    let m = m.to_ascii_lowercase();
                    m.contains("already exist") || m.contains("already taken")
                });

            if already_exists {
                logging!(info, Type::Backup, "Backup directory already exists");
            } else {
                logging!(warn, Type::Backup, "Failed to create backup directory: {}", e);
                self.reset();
                return Err(anyhow::Error::msg(format!("Failed to create backup directory: {}", e)));
            }
        } else {
            logging!(info, Type::Backup, "Successfully created backup directory");
        }

        {
            self.clients.rcu(|clients_map| {
                let mut new_map = (**clients_map).clone();
                new_map.insert(op, client.clone());
                Arc::new(new_map)
            });
        }

        Ok(client)
    }

    pub fn reset(&self) {
        self.config.store(None);
        self.clients.store(Arc::new(HashMap::new()));
    }

    pub async fn upload(&self, file_path: PathBuf, file_name: String) -> Result<(), Error> {
        let client = self.get_client(Operation::Upload).await?;
        let webdav_path: String = format!("{}/{}", dirs::BACKUP_DIR, file_name).into();

        let file_content = fs::read(&file_path).await?;

        let backoff = ConstantBuilder::default()
            .with_delay(Duration::from_millis(500))
            .with_max_times(1);

        (|| async {
            timeout(
                Duration::from_secs(TIMEOUT_UPLOAD),
                client.put(&webdav_path, file_content.clone()),
            )
            .await??;
            Ok::<(), Error>(())
        })
        .retry(backoff)
        .notify(|err, dur| {
            logging!(warn, Type::Backup, "Upload failed: {err}, retrying in {dur:?}");
        })
        .await
    }

    pub async fn download(&self, filename: String, passing: &Passing) -> Result<(), Error> {
        let client = self.get_client(Operation::Download).await?;
        let path = format!("{}/{}", dirs::BACKUP_DIR, filename);

        let fut = async {
            let response = client.get(path.as_str()).await?;
            let content = response.bytes().await?;
            passing.create()?.write_all(&content)?;
            Ok::<(), Error>(())
        };

        timeout(Duration::from_secs(TIMEOUT_DOWNLOAD), fut).await??;
        Ok(())
    }

    pub async fn list(&self) -> Result<Vec<ListFile>, Error> {
        let client = self.get_client(Operation::List).await?;
        let path = format!("{}/", dirs::BACKUP_DIR);

        let fut = async {
            let response = client.list_raw(path.as_str(), reqwest_dav::Depth::Number(1)).await?;
            let status = response.status();
            if !status.is_success() {
                return Err(reqwest_dav::Error::Decode(reqwest_dav::DecodeError::StatusMismatched(
                    reqwest_dav::StatusMismatchedError {
                        response_code: status.as_u16(),
                        expected_code: 207,
                    },
                )));
            }

            let xml = response.text().await?;
            let files = parse_webdav_list(&xml)?;
            let mut final_files = Vec::new();
            for file in files {
                if let ListEntity::File(file) = file {
                    final_files.push(file);
                }
            }
            Ok::<Vec<ListFile>, reqwest_dav::Error>(final_files)
        };

        Ok(timeout(Duration::from_secs(TIMEOUT_LIST), fut).await??)
    }

    pub async fn delete(&self, file_name: String) -> Result<(), Error> {
        let client = self.get_client(Operation::Delete).await?;
        let path = format!("{}/{}", dirs::BACKUP_DIR, file_name);

        let fut = client.delete(&path);
        timeout(Duration::from_secs(TIMEOUT_DELETE), fut).await??;
        Ok(())
    }
}

fn parse_webdav_list(xml: &str) -> Result<Vec<ListEntity>, reqwest_dav::Error> {
    // Some WebDAV servers emit RFC 2822's numeric UTC offset instead of HTTP-date's `GMT`.
    let normalized_xml = xml.replace(" +0000</", " GMT</");
    let multi_status: ListMultiStatus = reqwest_dav::re_exports::serde_xml_rs::from_str(&normalized_xml)?;
    multi_status.responses.into_iter().map(ListEntity::try_from).collect()
}

/// OrigamiVPN: a copy on its way somewhere. It holds the link of the subscription, so it lies in the
/// app's own folder, only its owner can read it, and it goes away however the way ends.
pub struct Passing(PathBuf);

impl Passing {
    pub fn new() -> Result<Self, Error> {
        Ok(Self(
            dirs::app_home_dir()?.join(format!(".backup-{}", nanoid::nanoid!())),
        ))
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    pub fn create(&self) -> std::io::Result<File> {
        let mut options = File::options();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options.open(&self.0)
    }
}

impl Drop for Passing {
    fn drop(&mut self) {
        if let Err(err) = std::fs::remove_file(&self.0)
            && err.kind() != std::io::ErrorKind::NotFound
        {
            logging!(warn, Type::Backup, "Failed to remove a passing backup file: {err}");
        }
    }
}

const RESTORED_FILES: [&str; 4] = [dirs::PROFILE_YAML, dirs::VERGE_CONFIG, dirs::CLASH_CONFIG, DNS_CONFIG];
const PROFILES_FOLDER: &str = "profiles";

/// OrigamiVPN: puts the files of a backup in place, all of them or none: the archive is unpacked and
/// read next to them first, and the files it replaces come back when something fails halfway.
/// Only what a backup is made of is taken from it.
pub fn restore_archive(archive: impl Read + Seek, home: &Path) -> Result<(), Error> {
    let stage = home.join(format!(".restore-{}", nanoid::nanoid!()));
    let result = unpack(archive, &stage.join("new"))
        .map_err(|err| {
            if is_full_disk(&err) {
                err
            } else {
                err.context(DamagedBackup)
            }
        })
        .and_then(|names| swap_in(&names, &stage, home));
    if let Err(err) = std::fs::remove_dir_all(&stage)
        && err.kind() != std::io::ErrorKind::NotFound
    {
        logging!(warn, Type::Backup, "Failed to remove the restore folder: {err}");
    }
    result
}

/// The archive cannot be read, or it is not a backup of this app. Nothing was changed.
#[derive(Debug)]
pub struct DamagedBackup;

impl std::fmt::Display for DamagedBackup {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the backup cannot be used")
    }
}

fn is_full_disk(error: &Error) -> bool {
    error.chain().any(|cause| {
        cause
            .downcast_ref::<std::io::Error>()
            .is_some_and(|error| error.kind() == std::io::ErrorKind::StorageFull)
    })
}

fn unpack(archive: impl Read + Seek, stage: &Path) -> Result<Vec<PathBuf>, Error> {
    std::fs::create_dir_all(stage.join(PROFILES_FOLDER))?;
    let mut zip = zip::ZipArchive::new(archive)?;
    let mut names = Vec::new();
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index)?;
        let Some(name) = entry.enclosed_name().filter(|name| entry.is_file() && is_ours(name)) else {
            continue;
        };
        std::io::copy(&mut entry, &mut File::create(stage.join(&name))?)?;
        names.push(name);
    }
    for required in [dirs::PROFILE_YAML, dirs::VERGE_CONFIG] {
        anyhow::ensure!(
            names.iter().any(|name| name == Path::new(required)),
            "this is not a backup: there is no {required} in it"
        );
    }
    for name in names.iter().filter(|name| name.components().count() == 1) {
        let text = std::fs::read_to_string(stage.join(name))?;
        is_readable(name, &text)
            .map_err(|err| anyhow::anyhow!("{} of the backup is damaged: {err}", name.display()))?;
    }
    Ok(names)
}

/// Read the way the app reads it afterwards: a value of another type is found out before anything
/// is replaced.
fn is_readable(name: &Path, text: &str) -> serde_yaml_ng::Result<()> {
    match name.to_str() {
        Some(dirs::VERGE_CONFIG) => serde_yaml_ng::from_str::<IVerge>(text).map(drop),
        Some(dirs::PROFILE_YAML) => serde_yaml_ng::from_str::<IProfiles>(text).map(drop),
        _ => serde_yaml_ng::from_str::<serde_yaml_ng::Mapping>(text).map(drop),
    }
}

fn is_ours(name: &Path) -> bool {
    match (
        name.parent().and_then(Path::to_str),
        name.file_name().and_then(|name| name.to_str()),
    ) {
        (Some(""), Some(file)) => RESTORED_FILES.contains(&file),
        (Some(PROFILES_FOLDER), Some(_)) => true,
        _ => false,
    }
}

fn swap_in(names: &[PathBuf], stage: &Path, home: &Path) -> Result<(), Error> {
    let old = stage.join("old");
    std::fs::create_dir_all(old.join(PROFILES_FOLDER))?;
    std::fs::create_dir_all(home.join(PROFILES_FOLDER))?;
    for name in names {
        if home.join(name).is_file() {
            std::fs::copy(home.join(name), old.join(name))?;
        }
    }
    for (done, name) in names.iter().enumerate() {
        let Err(error) = std::fs::rename(stage.join("new").join(name), home.join(name)) else {
            continue;
        };
        for name in &names[..done] {
            let back = if old.join(name).is_file() {
                std::fs::rename(old.join(name), home.join(name))
            } else {
                std::fs::remove_file(home.join(name))
            };
            if let Err(err) = back {
                logging!(error, Type::Backup, "{} is not put back: {err}", name.display());
            }
        }
        return Err(error.into());
    }
    Ok(())
}

pub async fn create_backup() -> Result<(String, Passing), Error> {
    let now = chrono::Local::now().format("%Y-%m-%d_%H-%M-%S").to_string();
    let zip_file_name: String = format!("{OS}-backup-{now}.zip").into();
    let passing = Passing::new()?;
    let mut archive = BackupWriter::new(passing.create()?)?;

    if let Ok(mut entries) = fs::read_dir(dirs::app_profiles_dir()?).await {
        while let Some(entry) = entries.next_entry().await? {
            let path = entry.path();
            if path.is_file() {
                let file_name_os = entry.file_name();
                let file_name = file_name_os
                    .to_str()
                    .ok_or_else(|| anyhow::Error::msg("Invalid file name encoding"))?;
                if crate::utils::spare::is_spare(file_name) {
                    continue;
                }
                let mut entry = archive.start_profile(file_name)?;
                let file_content = fs::read(&path).await?;
                entry.write_all(&file_content)?;
            }
        }
    }

    archive
        .start_file(dirs::CLASH_CONFIG)?
        .write_all(&fs::read(dirs::clash_path()?).await?)?;

    let verge_text = fs::read_to_string(dirs::verge_path()?).await?;
    let mut verge_config: serde_json::Value = serde_yaml_ng::from_str(&verge_text)?;
    if let Some(obj) = verge_config.as_object_mut() {
        obj.remove("webdav_username");
        obj.remove("webdav_password");
        obj.remove("webdav_url");
    }
    archive
        .start_file(dirs::VERGE_CONFIG)?
        .write_all(serde_yaml_ng::to_string(&verge_config)?.as_bytes())?;

    let dns_config_path = dirs::app_home_dir()?.join(DNS_CONFIG);
    if dns_config_path.exists() {
        archive
            .start_file(DNS_CONFIG)?
            .write_all(&fs::read(&dns_config_path).await?)?;
    }

    archive
        .start_file(dirs::PROFILE_YAML)?
        .write_all(&fs::read(dirs::profiles_path()?).await?)?;
    archive.finish()?;
    Ok((zip_file_name, passing))
}

#[cfg(test)]
mod restore_tests {
    use super::*;
    use std::io::Cursor;

    struct Home(PathBuf);

    impl Home {
        fn new() -> Result<Self, Error> {
            let home = std::env::temp_dir().join(format!("origami-restore-{}", nanoid::nanoid!()));
            std::fs::create_dir_all(home.join("profiles"))?;
            for (name, text) in [
                ("profiles.yaml", "current: old"),
                ("verge.yaml", "language: ru"),
                ("config.yaml", "mode: rule"),
                ("profiles/a.yaml", "proxies: [old]"),
            ] {
                std::fs::write(home.join(name), text)?;
            }
            Ok(Self(home))
        }

        fn read(&self, name: &str) -> String {
            std::fs::read_to_string(self.0.join(name)).unwrap_or_default().into()
        }

        fn has_no_traces(&self) -> Result<bool, Error> {
            Ok(std::fs::read_dir(&self.0)?.count() == 4)
        }
    }

    impl Drop for Home {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn archive(files: &[(&str, &str)]) -> Result<Cursor<Vec<u8>>, Error> {
        let mut archive = BackupWriter::new(Cursor::new(Vec::new()))?;
        for (name, text) in files {
            archive.start_file(name)?.write_all(text.as_bytes())?;
        }
        Ok(archive.finish()?)
    }

    #[test]
    fn a_backup_replaces_the_files_and_leaves_no_traces() -> Result<(), Error> {
        let home = Home::new()?;
        let source = archive(&[
            ("profiles/a.yaml", "proxies: [new]"),
            ("profiles/b.yaml", "proxies: []"),
            ("config.yaml", "mode: global"),
            ("verge.yaml", "language: en"),
            ("profiles.yaml", "current: new"),
        ])?;
        restore_archive(source, &home.0)?;
        assert_eq!(home.read("profiles/a.yaml"), "proxies: [new]");
        assert_eq!(home.read("profiles/b.yaml"), "proxies: []");
        assert_eq!(home.read("profiles.yaml"), "current: new");
        assert!(home.has_no_traces()?);
        Ok(())
    }

    #[test]
    fn a_damaged_backup_changes_nothing() -> Result<(), Error> {
        let good = [("profiles/a.yaml", "proxies: [new]"), ("profiles.yaml", "current: new")];
        let mut cut = archive(&[good[0], good[1], ("verge.yaml", "language: en")])?.into_inner();
        cut.truncate(cut.len() / 2);
        let sources = [
            Cursor::new(cut),
            archive(&[good[0], good[1], ("verge.yaml", "language: [en")])?,
            // Whole, but not what the app keeps in these files.
            archive(&[good[0], good[1], ("verge.yaml", "enable_tun_mode: maybe")])?,
            archive(&[
                good[0],
                ("profiles.yaml", "items: all of them"),
                ("verge.yaml", "language: en"),
            ])?,
            // Made by something else.
            archive(&good)?,
        ];
        for source in sources {
            let home = Home::new()?;
            let refused = restore_archive(source, &home.0);
            assert!(refused.is_err_and(|error| error.is::<DamagedBackup>()));
            assert_eq!(home.read("profiles/a.yaml"), "proxies: [old]");
            assert_eq!(home.read("profiles.yaml"), "current: old");
            assert_eq!(home.read("verge.yaml"), "language: ru");
            assert!(home.has_no_traces()?);
        }
        Ok(())
    }

    #[test]
    fn files_come_back_when_one_of_them_cannot_be_replaced() -> Result<(), Error> {
        let home = Home::new()?;
        // A folder in the place of the file: it cannot be renamed over.
        std::fs::remove_file(home.0.join("config.yaml"))?;
        std::fs::create_dir_all(home.0.join("config.yaml/x"))?;
        let source = archive(&[
            ("profiles/a.yaml", "proxies: [new]"),
            ("profiles.yaml", "current: new"),
            ("verge.yaml", "language: en"),
            ("config.yaml", "mode: global"),
        ])?;
        assert!(restore_archive(source, &home.0).is_err());
        assert_eq!(home.read("profiles/a.yaml"), "proxies: [old]");
        assert_eq!(home.read("profiles.yaml"), "current: old");
        assert_eq!(home.read("verge.yaml"), "language: ru");
        Ok(())
    }

    #[test]
    fn only_the_files_of_a_backup_are_taken() -> Result<(), Error> {
        let home = Home::new()?;
        let source = archive(&[
            ("profiles.yaml", "current: new"),
            ("verge.yaml", "language: en"),
            ("start.sh", "echo"),
            ("icons/tray.png", "x"),
            ("profiles/deep/c.yaml", "x"),
            ("../outside.yaml", "x"),
        ])?;
        restore_archive(source, &home.0)?;
        assert!(home.has_no_traces()?);
        assert!(!home.0.join("profiles/deep").exists());
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn a_passing_copy_is_private_and_goes_away() -> Result<(), Error> {
        use std::os::unix::fs::PermissionsExt as _;
        let path = std::env::temp_dir().join(format!("origami-passing-{}", nanoid::nanoid!()));
        let passing = Passing(path.clone());
        let mode = passing.create()?.metadata()?.permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        drop(passing);
        assert!(!path.exists());
        Ok(())
    }
}
