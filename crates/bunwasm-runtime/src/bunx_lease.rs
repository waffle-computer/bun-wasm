//! Who uses which part of the `bun x` cache, and who may change it.
//!
//! Included by both `bunwasm-runtime` (`bun x`) and `bunwasm-pm` (`bun pm cache rm`). Both use
//! the kernel's file locks, which end with the process that has them:
//!
//! - Whoever runs from an entry, or installs into a staging directory, shares the lock of the
//!   [`LOCK_FILE`] in it. Only somebody who has that lock alone may remove the directory.
//! - Whoever adds or removes entries has the lock of the [`LOCK_FILE`] in `bunx` alone.
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind};
use std::os::fd::AsRawFd;
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
#[cfg(target_os = "wasi")]
use std::os::wasi::fs::MetadataExt;
use std::path::{Path, PathBuf};

pub(crate) const BUNX_ENTRY_PREFIX: &str = "ready-";
const STAGING_PREFIX: &str = ".staging-";
const LOCK_FILE: &str = ".bunx-lock";
const BUNX_DIR: &str = "bunx";

/// Ends when it is dropped.
#[derive(Debug)]
pub(crate) struct Lock(#[allow(dead_code, reason = "closing it ends the lock")] File);

fn flock(file: &File, operation: i32) -> io::Result<()> {
    loop {
        // SAFETY: takes numbers, and the descriptor is open.
        if unsafe { libc::flock(file.as_raw_fd(), operation) } == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.kind() != ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

/// Whether `path` is still the name of this file: it may have been removed while its lock was
/// waited for.
fn is_at(file: &File, path: &Path) -> io::Result<bool> {
    let open = file.metadata()?;
    match fs::metadata(path) {
        Ok(named) => Ok((named.dev(), named.ino()) == (open.dev(), open.ino())),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

/// The lock of a file that is there.
fn lock(path: &Path, operation: i32) -> io::Result<Lock> {
    let file = File::open(path)?;
    flock(&file, operation)?;
    if !is_at(&file, path)? {
        return Err(ErrorKind::NotFound.into());
    }
    Ok(Lock(file))
}

/// The directory of `bun x` in a cache.
pub(crate) fn bunx_dir(cache: &Path) -> PathBuf {
    cache.join(BUNX_DIR)
}

/// The right to add and remove entries. Waits for whoever has it.
pub(crate) fn lock_entries(bunx: &Path) -> io::Result<Lock> {
    let path = bunx.join(LOCK_FILE);
    if let Some(cache) = bunx.parent() {
        fs::create_dir_all(cache)?;
    }
    loop {
        let Some(file) = open_entries(bunx, &path)? else {
            continue;
        };
        flock(&file, libc::LOCK_EX)?;
        if is_at(&file, &path)? {
            return Ok(Lock(file));
        }
    }
}

/// Opens the lock file at `path` in the directory of `bun x`, and makes both if they are not there.
/// None when somebody removed the directory in between.
fn open_entries(bunx: &Path, path: &Path) -> io::Result<Option<File>> {
    match fs::create_dir(bunx) {
        Err(error) if error.kind() != ErrorKind::AlreadyExists => return Err(error),
        _ => {}
    }
    let opened = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path);
    match opened {
        // A link to nowhere stays one.
        Err(error) if error.kind() == ErrorKind::NotFound && !bunx.is_symlink() => Ok(None),
        opened => opened.map(Some),
    }
}

/// Keeps an entry from being removed. None when it is gone already.
pub(crate) fn use_entry(entry: &Path) -> io::Result<Option<Lock>> {
    match lock(&entry.join(LOCK_FILE), libc::LOCK_SH) {
        Ok(lock) => Ok(Some(lock)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Whether it is one that [`use_entry`] can keep.
pub(crate) fn can_be_used(entry: &Path) -> bool {
    entry.join(LOCK_FILE).is_file()
}

/// Removes an entry or a staging directory unless somebody uses it. The caller has
/// [`lock_entries`]. Answers whether it is gone.
pub(crate) fn remove_unused(directory: &Path) -> io::Result<bool> {
    let _lock = match lock(&directory.join(LOCK_FILE), libc::LOCK_EX | libc::LOCK_NB) {
        Ok(lock) => Some(lock),
        Err(error) if error.kind() == ErrorKind::WouldBlock => return Ok(false),
        // Nobody can use one without this file.
        Err(error) if is_missing(&error) => None,
        Err(error) => return Err(error),
    };
    remove(directory)?;
    Ok(true)
}

fn is_missing(error: &io::Error) -> bool {
    matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory)
}

/// Removes a file or a tree, and no link's target.
fn remove(path: &Path) -> io::Result<()> {
    let removed = fs::symlink_metadata(path).and_then(|found| {
        if found.is_dir() {
            fs::remove_dir_all(path)
        } else {
            fs::remove_file(path)
        }
    });
    match removed {
        // Somebody else was faster.
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        removed => removed,
    }
}

fn random_name() -> io::Result<String> {
    let mut random = [0u8; 8];
    getrandom::fill(&mut random).map_err(|error| io::Error::other(error.to_string()))?;
    Ok(format!("{:016x}", u64::from_le_bytes(random)))
}

/// A directory to install into. It is removed with this value unless it became an entry.
#[derive(Debug)]
pub(crate) struct Staging {
    path: PathBuf,
    lock: Option<Lock>,
}

impl Staging {
    pub(crate) fn create(bunx: &Path) -> io::Result<Staging> {
        // Until the lock in it is held, it would look like one that nobody uses.
        let _entries = lock_entries(bunx)?;
        let path = bunx.join(format!("{STAGING_PREFIX}{}", random_name()?));
        fs::create_dir(&path)?;
        File::create(path.join(LOCK_FILE))?;
        let lock = use_entry(&path)?;
        Ok(Staging { path, lock })
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    /// Makes it a new entry of `bucket` that this process uses. The caller has [`lock_entries`].
    pub(crate) fn publish(
        mut self,
        bucket: &Path,
        generation: u64,
    ) -> io::Result<(PathBuf, Option<Lock>)> {
        fs::create_dir_all(bucket)?;
        let name = format!("{BUNX_ENTRY_PREFIX}{generation:016x}-{}", random_name()?);
        let entry = bucket.join(name);
        fs::rename(&self.path, &entry)?;
        Ok((entry, self.lock.take()))
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        if self.lock.is_some() {
            // What stays behind is removed with the next `bun pm cache rm`.
            remove(&self.path).ok();
        }
    }
}

/// `None` for one that is not there.
fn children(directory: &Path) -> io::Result<Option<Vec<fs::DirEntry>>> {
    match fs::read_dir(directory) {
        Ok(entries) => entries.collect::<io::Result<_>>().map(Some),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Everything in a bucket but the entries that are used.
fn clear_bucket(bucket: &Path) -> io::Result<()> {
    let mut is_used = false;
    for child in children(bucket)?.unwrap_or_default() {
        let path = child.path();
        if child
            .file_name()
            .to_string_lossy()
            .starts_with(BUNX_ENTRY_PREFIX)
        {
            is_used |= !remove_unused(&path)?;
            continue;
        }
        remove(&path)?;
    }
    if is_used {
        return Ok(());
    }
    remove(bucket)
}

/// Removes all that nobody uses. Answers whether somebody installs right now.
fn clear_bunx(bunx: &Path) -> io::Result<bool> {
    let mut installs = false;
    for child in children(bunx)?.unwrap_or_default() {
        let (name, path) = (child.file_name(), child.path());
        if name == LOCK_FILE {
            continue;
        }
        if name.to_string_lossy().starts_with(STAGING_PREFIX) {
            installs |= !remove_unused(&path)?;
            continue;
        }
        if child.file_type()?.is_dir() {
            clear_bucket(&path)?;
            continue;
        }
        remove(&path)?;
    }
    Ok(installs)
}

/// `bun pm cache rm`: clears a cache but for what `bun x` uses right now. While one installs, the
/// packages it installs from stay too.
pub fn clear_cache_dir_preserving_live_bunx(cache: &Path) -> io::Result<()> {
    let bunx = bunx_dir(cache);
    let entries = bunx.is_dir().then(|| lock_entries(&bunx)).transpose()?;
    let installs = entries.is_some() && clear_bunx(&bunx)?;
    for child in children(cache)?.unwrap_or_default() {
        if installs || child.file_name() == BUNX_DIR {
            continue;
        }
        remove(&child.path())?;
    }
    if entries.is_none() {
        // Whatever is there now began after this.
        return Ok(());
    }
    if children(&bunx)?.is_some_and(|left| left.len() == 1) {
        remove_empty(&bunx)?;
    }
    Ok(())
}

/// Removes the directory of `bun x` when only the lock file is left. The caller has
/// [`lock_entries`]. Whoever waits for that lock makes the directory again, and whoever comes
/// between the two steps has a lock file of their own in it, so it stays theirs, or they are done
/// already and have removed it.
fn remove_empty(bunx: &Path) -> io::Result<()> {
    fs::remove_file(bunx.join(LOCK_FILE))?;
    match fs::remove_dir(bunx) {
        Err(error)
            if matches!(
                error.kind(),
                ErrorKind::DirectoryNotEmpty | ErrorKind::NotFound
            ) =>
        {
            Ok(())
        }
        removed => removed,
    }
}

pub struct LegacyTmpBunxOutcome {
    pub deleted: usize,
    pub dry_matches: Vec<String>,
    pub delete_errors: Vec<(String, io::Error)>,
}

/// Scans or removes the `.bunx-<uid>` and `bunx-<uid>-*` entries that Bun has in `tmp_dir`.
/// `Ok(None)` if `tmp_dir` does not exist. What cannot be deleted is listed, and the rest is
/// deleted all the same.
pub fn clear_legacy_tmp_bunx_entries(
    tmp_dir: &Path,
    bunx_root_name: &[u8],
    prefix: &[u8],
    dry_run: bool,
) -> io::Result<Option<LegacyTmpBunxOutcome>> {
    let Some(entries) = children(tmp_dir)? else {
        return Ok(None);
    };
    let mut outcome = LegacyTmpBunxOutcome {
        deleted: 0,
        dry_matches: Vec::new(),
        delete_errors: Vec::new(),
    };
    for entry in entries {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let is_root = name.as_bytes() == bunx_root_name;
        if !is_root && !name.as_bytes().starts_with(prefix) {
            continue;
        }
        let path = entry.path();
        // The root has one directory for each package.
        let packages = match children(&path) {
            Ok(found) if is_root => found.map_or(0, |packages| packages.len()),
            _ => 1,
        };
        if dry_run {
            outcome.dry_matches.push(name);
            outcome.deleted += packages;
            continue;
        }
        match remove(&path) {
            Ok(()) => outcome.deleted += packages,
            Err(error) => outcome.delete_errors.push((name, error)),
        }
    }
    Ok(Some(outcome))
}
