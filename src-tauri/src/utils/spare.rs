//! OrigamiVPN: a spare copy next to each settings file.
//!
//! A computer that loses power, a full disk or another program can leave a file cut or unreadable.
//! The last copy that could be read then takes its place, and the damaged file stays on the disk
//! under its own name with ".bad": the next save would otherwise wipe the subscription link for good.
use super::help;
use anyhow::{Result, bail};
use clash_verge_logging::{Type, logging};
use parking_lot::Mutex;
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    pin::Pin,
    time::Duration,
};

const GOOD: &str = ".good";
const BAD: &str = ".bad";
/// Another program (an antivirus, a backup) may hold the file for a moment.
const TRIES: u32 = 5;
const PAUSE: Duration = Duration::from_millis(200);

/// What the start did about damaged files: said once a window can say it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum StartNotice {
    /// The settings came from the spare copy.
    SettingsRestored,
    /// There was no copy either: the settings are the default ones.
    SettingsLost,
    /// The subscription file came from the spare copy.
    SubscriptionRestored,
}

static NOTICES: Mutex<Vec<StartNotice>> = Mutex::new(Vec::new());

pub fn add_notice(notice: StartNotice) {
    let mut notices = NOTICES.lock();
    if !notices.contains(&notice) {
        notices.push(notice);
    }
}

pub fn take_notices() -> Vec<StartNotice> {
    std::mem::take(&mut *NOTICES.lock())
}

fn beside(path: &Path, suffix: &str) -> PathBuf {
    let mut name: OsString = path.as_os_str().to_owned();
    name.push(suffix);
    name.into()
}

pub fn is_spare(file_name: &str) -> bool {
    file_name.ends_with(GOOD) || file_name.ends_with(BAD)
}

/// A file cut to nothing, or filled with zeros: YAML reads it as settings with every value missing.
fn is_blank(content: &[u8]) -> bool {
    content.split(|byte| *byte == b'\n').all(|line| {
        let line = line.trim_ascii();
        line.is_empty() || line.starts_with(b"#") || line.iter().all(|byte| *byte == 0)
    })
}

/// Remembers the file as it is now. Only for one that has just been read or written whole.
pub async fn keep(path: &Path) {
    let Ok(content) = tokio::fs::read(path).await else {
        return;
    };
    let good = beside(path, GOOD);
    if is_blank(&content) || tokio::fs::read(&good).await.is_ok_and(|old| old == content) {
        return;
    }
    if let Err(error) = help::write_atomic(&good, &content).await {
        logging!(warn, Type::Config, "no spare copy of {}: {error:#}", path.display());
    }
}

/// A file that reads well may still have lost its end, so reading it only makes the first copy; the
/// app's own saves renew it.
async fn keep_first(path: &Path) {
    if !tokio::fs::try_exists(beside(path, GOOD)).await.unwrap_or(true) {
        keep(path).await;
    }
}

pub async fn forget_good(path: &Path) {
    let _ = tokio::fs::remove_file(beside(path, GOOD)).await;
}

/// Puts the spare copy in place of the file, which stays beside it as ".bad".
/// False when there is no copy, or the file is no different from it.
pub async fn put_back(path: &Path) -> bool {
    let Ok(good) = tokio::fs::read(beside(path, GOOD)).await else {
        return false;
    };
    let now = tokio::fs::read(path).await.ok();
    if now.as_ref() == Some(&good) {
        return false;
    }
    if let Some(now) = now {
        set_aside(path, &now).await;
    }
    match help::write_atomic(path, &good).await {
        Ok(()) => true,
        Err(error) => {
            logging!(error, Type::Config, "{} is not restored: {error:#}", path.display());
            false
        }
    }
}

/// Takes `put_back` back: the copy was no better.
pub async fn undo_put_back(path: &Path) {
    if let Ok(content) = tokio::fs::read(beside(path, BAD)).await
        && let Err(error) = help::write_atomic(path, &content).await
    {
        logging!(error, Type::Config, "{} is left as the copy: {error:#}", path.display());
    }
}

async fn set_aside(path: &Path, content: &[u8]) {
    if let Err(error) = help::write_atomic(&beside(path, BAD), content).await {
        logging!(warn, Type::Config, "{} is not set aside: {error:#}", path.display());
    }
}

/// With the file itself gone its copies are of no use, and they hold the same keys.
pub async fn forget(path: &Path) {
    for suffix in [GOOD, BAD] {
        let _ = tokio::fs::remove_file(beside(path, suffix)).await;
    }
}

async fn read_whole<T, F, Fut>(path: &Path, read: &F) -> Result<T>
where
    T: Send,
    F: Fn(PathBuf) -> Fut + Send + Sync,
    Fut: Future<Output = Result<T>> + Send,
{
    let content = tokio::fs::read(path).await?;
    if is_blank(&content) {
        bail!("the file is empty");
    }
    read(path.to_path_buf()).await
}

/// Reads a settings file, from its spare copy when the file itself cannot be read.
///
/// Boxed: every first look at the settings carries it, and most calls in the app start with one.
pub fn read_or_spare<T, F, Fut>(path: &Path, read: F) -> Pin<Box<impl Future<Output = Result<T>> + Send>>
where
    T: Send,
    F: Fn(PathBuf) -> Fut + Send + Sync,
    Fut: Future<Output = Result<T>> + Send,
{
    Box::pin(read_or_put_back(path, read))
}

async fn read_or_put_back<T, F, Fut>(path: &Path, read: F) -> Result<T>
where
    T: Send,
    F: Fn(PathBuf) -> Fut + Send + Sync,
    Fut: Future<Output = Result<T>> + Send,
{
    let mut tries = 1;
    let error = loop {
        match read_whole(path, &read).await {
            Ok(value) => {
                keep_first(path).await;
                return Ok(value);
            }
            Err(error) if tries >= TRIES || !tokio::fs::try_exists(path).await.unwrap_or(true) => break error,
            Err(_) => {}
        }
        tries += 1;
        tokio::time::sleep(PAUSE).await;
    };
    logging!(error, Type::Config, "{} cannot be read: {error:#}", path.display());

    match read_whole(&beside(path, GOOD), &read).await {
        Ok(value) => {
            put_back(path).await;
            add_notice(StartNotice::SettingsRestored);
            Ok(value)
        }
        Err(_) => {
            if let Ok(content) = tokio::fs::read(path).await {
                set_aside(path, &content).await;
            } else {
                // Not even its bytes: moved away whole, for the next save would replace it.
                let _ = tokio::fs::rename(path, beside(path, BAD)).await;
            }
            add_notice(StartNotice::SettingsLost);
            Err(error)
        }
    }
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Debug, Deserialize, PartialEq, Eq)]
    struct Settings {
        link: Option<String>,
    }

    struct Folder(PathBuf);

    impl Folder {
        fn new() -> Self {
            let folder = std::env::temp_dir().join(format!("origami-spare-{}", help::get_uid("t")));
            std::fs::create_dir_all(&folder).unwrap();
            Self(folder)
        }

        fn file(&self) -> PathBuf {
            self.0.join("profiles.yaml")
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    async fn load(path: &Path) -> Result<Settings> {
        read_or_spare(path, |path| async move { help::read_yaml(&path).await }).await
    }

    fn text(path: &Path, suffix: &str) -> String {
        std::fs::read_to_string(beside(path, suffix)).unwrap()
    }

    #[tokio::test]
    async fn a_damaged_file_is_replaced_by_the_copy_and_is_not_lost() {
        let whole = "link: mine\n";
        let folder = Folder::new();
        for damaged in ["link: {min", "", "\0\0\0\0", "# Profiles Config\n\n"] {
            let path = folder.file();
            std::fs::write(&path, whole).unwrap();
            assert_eq!(load(&path).await.unwrap().link.as_deref(), Some("mine"));

            std::fs::write(&path, damaged).unwrap();
            assert_eq!(load(&path).await.unwrap().link.as_deref(), Some("mine"), "{damaged:?}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), whole);
            assert_eq!(text(&path, BAD), damaged);
        }
    }

    #[tokio::test]
    async fn a_cut_file_that_still_reads_does_not_replace_its_copy() {
        let folder = Folder::new();
        let path = folder.file();
        std::fs::write(&path, "# mine\nlink: mine\n").unwrap();
        load(&path).await.unwrap();
        std::fs::write(&path, "other: 1\n").unwrap();
        assert_eq!(load(&path).await.unwrap().link, None);
        assert!(text(&path, GOOD).contains("link: mine"));
        // A save of the app itself does.
        keep(&path).await;
        assert!(text(&path, GOOD).contains("other: 1"));
    }

    #[tokio::test]
    async fn without_a_copy_the_damaged_file_stays_aside() {
        let folder = Folder::new();
        let path = folder.file();
        std::fs::write(&path, "link: mine\nextra: {upl").unwrap();
        assert!(load(&path).await.is_err());
        // What the app does next: saves the default settings over it.
        help::save_yaml_str(&path, "link: null\n", None).await.unwrap();
        assert!(text(&path, BAD).contains("link: mine"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_file_held_for_a_moment_is_waited_for() {
        use std::os::unix::fs::PermissionsExt as _;
        let allow = |path: &Path, mode| {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
        };
        let folder = Folder::new();
        let path = folder.file();
        std::fs::write(&path, "link: mine\n").unwrap();
        allow(&path, 0o000);
        if std::fs::read(&path).is_ok() {
            return; // root reads everything
        }
        let (loaded, ()) = tokio::join!(load(&path), async {
            tokio::time::sleep(PAUSE / 2).await;
            allow(&path, 0o644);
        });
        assert_eq!(loaded.unwrap().link.as_deref(), Some("mine"));
        assert!(!beside(&path, BAD).exists());
    }

    #[tokio::test]
    async fn a_file_that_never_was_there_is_not_a_damaged_one() {
        let folder = Folder::new();
        assert!(load(&folder.file()).await.is_err());
        assert_eq!(std::fs::read_dir(&folder.0).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn a_copy_that_is_no_better_can_be_taken_back() {
        let folder = Folder::new();
        let path = folder.file();
        std::fs::write(&path, "old").unwrap();
        keep(&path).await;
        assert!(!put_back(&path).await, "nothing to replace");
        std::fs::write(&path, "new").unwrap();
        assert!(put_back(&path).await);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "old");
        undo_put_back(&path).await;
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "new");
        forget(&path).await;
        assert_eq!(std::fs::read_dir(&folder.0).unwrap().count(), 1);
    }
}
