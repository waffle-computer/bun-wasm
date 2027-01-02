//! The cache of `bun x`: what is published, found, kept and removed while others use it.
use std::sync::Barrier;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;

use super::*;
use crate::bunx_lease::{clear_cache_dir_preserving_live_bunx, clear_legacy_tmp_bunx_entries};

/// A cache of its own, removed at the end.
struct Cache(PathBuf);

impl Cache {
    fn new(name: &str) -> Cache {
        let path = std::env::temp_dir().join(format!("bunx-{name}-{}", std::process::id()));
        fs::remove_dir_all(&path).ok();
        fs::create_dir_all(&path).unwrap();
        Cache(path)
    }

    fn bunx(&self) -> PathBuf {
        bunx_dir(&self.0)
    }

    fn bucket(&self, name: &str) -> PathBuf {
        self.bunx().join(name)
    }

    /// What an install leaves in its staging directory.
    fn staged(&self, marker: &str) -> Staging {
        let staging = Staging::create(&self.bunx()).unwrap();
        install(staging.path(), marker);
        staging
    }

    fn clear(&self) {
        clear_cache_dir_preserving_live_bunx(&self.0).unwrap();
    }
}

impl Drop for Cache {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).ok();
    }
}

fn install(directory: &Path, marker: &str) {
    write(
        &directory.join("node_modules/demo/package.json"),
        &format!(r#"{{"name":"demo","marker":"{marker}"}}"#),
    );
    let fingerprint = resolved_install_fingerprint(directory, "demo")
        .unwrap()
        .unwrap();
    write(&directory.join(BUNX_READY_MARKER), &fingerprint);
}

/// Ends the threads that look at it, also when a test fails.
struct Over<'a>(&'a AtomicBool);

impl Drop for Over<'_> {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn manifest(entry: &Path) -> String {
    fs::read_to_string(entry.join("node_modules/demo/package.json")).unwrap()
}

fn entries(bucket: &Path) -> usize {
    let names = fs::read_dir(bucket).unwrap().flatten();
    names
        .filter(|entry| {
            let name = entry.file_name();
            name.to_string_lossy().starts_with(BUNX_ENTRY_PREFIX)
        })
        .count()
}

#[test]
fn whoever_is_first_wins_and_broken_entries_are_passed_over() {
    let cache = Cache::new("winner");
    let bucket = cache.bucket("a");
    write(&bucket.join("ready-broken/package.json"), "{}");
    write(&bucket.join("package.json"), "{}");

    let winner = publish_staging(cache.staged("winner"), &bucket, "demo", false).unwrap();
    assert!(manifest(&winner).contains("winner"));
    let loser = cache.staged("loser");
    let staging = loser.path().to_path_buf();
    assert_eq!(
        publish_staging(loser, &bucket, "demo", false),
        Ok(winner.clone())
    );
    assert!(manifest(&winner).contains("winner"));
    assert!(!staging.exists());
    assert_eq!(find_ready_entry(&bucket, "demo"), Some(winner));
}

#[test]
fn a_refresh_adds_an_entry_when_a_package_changed_and_keeps_two() {
    let cache = Cache::new("refresh");
    let bucket = cache.bucket("a");
    let refresh = |marker| publish_staging(cache.staged(marker), &bucket, "demo", true).unwrap();

    let first = refresh("1");
    let second = refresh("2");
    assert_ne!(first, second);
    assert_eq!(refresh("2"), second);
    let third = refresh("3");
    assert_eq!(find_ready_entry(&bucket, "demo"), Some(third.clone()));
    assert!(manifest(&third).contains('3'));
    assert!(!first.exists());
    assert_eq!(entries(&bucket), MAX_RETAINED_BUNX_ENTRIES);

    // One that somebody runs from stays until they are done.
    let used = use_entry(&second).unwrap();
    assert!(used.is_some());
    refresh("4");
    refresh("5");
    assert!(second.is_dir());
    drop(used);
    refresh("6");
    assert!(!second.exists());
}

#[test]
fn an_entry_that_is_gone_cannot_be_used() {
    let cache = Cache::new("gone");
    let bucket = cache.bucket("a");
    let entry = publish_staging(cache.staged("1"), &bucket, "demo", false).unwrap();
    fs::remove_dir_all(&entry).unwrap();
    assert!(use_entry(&entry).unwrap().is_none());
    assert_eq!(use_ready_entry(&bucket, "demo"), Ok(None));
}

#[test]
fn a_dependency_of_a_dependency_changes_the_fingerprint() {
    let cache = Cache::new("fingerprint");
    let with_leaf = |version: &str| {
        let staging = cache.staged("same");
        let leaf = staging.path().join("node_modules/leaf/package.json");
        write(&leaf, &format!(r#"{{"version":"{version}"}}"#));
        resolved_install_fingerprint(staging.path(), "demo").unwrap()
    };
    assert_eq!(with_leaf("1.0.0"), with_leaf("1.0.0"));
    assert_ne!(with_leaf("1.0.0"), with_leaf("2.0.0"));
}

/// The first entry that shows stays whole while others publish.
fn watch(bucket: &Path, is_done: &AtomicBool) {
    let mut seen = None;
    while !is_done.load(Ordering::Acquire) {
        seen = seen.or_else(|| find_ready_entry(bucket, "demo"));
        let Some(entry) = &seen else {
            continue;
        };
        assert!(is_bunx_ready(entry, "demo"));
        assert!(manifest(entry).contains("publisher-"));
    }
}

#[test]
fn publishers_at_the_same_time_agree_on_one_entry() {
    const PUBLISHERS: usize = 4;
    let cache = Cache::new("race");
    for round in 0..20 {
        let bucket = cache.bucket(&round.to_string());
        write(&bucket.join("ready-broken/package.json"), "{}");
        let (start, is_done) = (Barrier::new(PUBLISHERS), AtomicBool::new(false));
        let publish = |id| {
            let staging = cache.staged(&format!("publisher-{id}"));
            start.wait();
            publish_staging(staging, &bucket, "demo", false).unwrap()
        };
        thread::scope(|scope| {
            scope.spawn(|| watch(&bucket, &is_done));
            let publishers: Vec<_> = (0..PUBLISHERS)
                .map(|id| scope.spawn(move || publish(id)))
                .collect();
            let published: Vec<_> = publishers
                .into_iter()
                .map(|publisher| publisher.join().unwrap())
                .collect();
            is_done.store(true, Ordering::Release);
            assert!(published.iter().all(|entry| *entry == published[0]));
        });
        assert_eq!(entries(&bucket), 2, "one entry and the broken one");
    }
}

#[test]
fn clearing_the_cache_leaves_what_is_used() {
    let cache = Cache::new("clear");
    let bucket = cache.bucket("a");
    let idle = publish_staging(cache.staged("1"), &bucket, "demo", true).unwrap();
    let used = publish_staging(cache.staged("2"), &bucket, "demo", true).unwrap();
    let lock = use_entry(&used).unwrap();
    let package = cache.0.join("demo@1.0.0/index.js");
    write(&package, "npm");

    cache.clear();
    assert!(!package.exists());
    assert!(!idle.exists());
    assert!(is_bunx_ready(&used, "demo"));

    drop(lock);
    release_active_lease();
    cache.clear();
    assert_eq!(fs::read_dir(&cache.0).unwrap().count(), 0);
}

#[test]
fn clearing_the_cache_leaves_a_running_install_its_packages() {
    let cache = Cache::new("install");
    let staging = cache.staged("1");
    let directory = staging.path().to_path_buf();
    let tarball = cache.0.join(".tmp/in-flight/tarball.part");
    write(&tarball, "extracting");
    let idle = cache.bucket("idle").join("ready-1/package.json");
    write(&idle, "{}");
    // Nobody shares the lock of this one.
    let orphan = cache.bucket(".staging-orphan");
    write(&orphan.join("package.json"), "{}");

    cache.clear();
    assert!(is_bunx_ready(&directory, "demo"));
    assert!(tarball.is_file());
    assert!(!idle.exists());
    assert!(!orphan.exists());

    drop(staging);
    assert!(!directory.exists());
    cache.clear();
    assert!(!tarball.exists());
}

#[test]
fn the_cache_can_be_cleared_by_several_at_once() {
    const CLEARERS: usize = 8;
    let cache = Cache::new("clear-race");
    for _ in 0..10 {
        write(&cache.bucket("a").join("ready-1/payload.txt"), "idle");
        write(&cache.0.join("pkg@1.0.0/nested/index.js"), "1");
        let start = Barrier::new(CLEARERS);
        thread::scope(|scope| {
            for _ in 0..CLEARERS {
                scope.spawn(|| {
                    start.wait();
                    cache.clear();
                });
            }
        });
        assert_eq!(fs::read_dir(&cache.0).unwrap().count(), 0);
    }
}

#[test]
fn an_install_can_begin_while_the_cache_is_cleared() {
    const ROUNDS: usize = 200;
    let cache = Cache::new("clear-install");
    let is_over = AtomicBool::new(false);
    thread::scope(|scope| {
        scope.spawn(|| {
            while !is_over.load(Ordering::Relaxed) {
                cache.clear();
            }
        });
        let _over = Over(&is_over);
        for round in 0..ROUNDS {
            let staging = Staging::create(&cache.bunx()).unwrap();
            assert!(staging.path().is_dir(), "round {round}");
        }
    });
}

#[test]
fn the_entries_of_older_versions_are_cleared_by_several_at_once() {
    const CLEARERS: usize = 8;
    let tmp = Cache::new("legacy");
    write(&tmp.0.join(".bunx-1000/pkg-a/sub/index.js"), "1");
    for id in 0..4 {
        write(
            &tmp.0.join(format!("bunx-1000-pkg-{id}/nested/cli.js")),
            "2",
        );
    }
    let clear = |dry_run| {
        let outcome = clear_legacy_tmp_bunx_entries(&tmp.0, b".bunx-1000", b"bunx-1000-", dry_run);
        outcome.unwrap().unwrap()
    };
    assert_eq!(clear(true).deleted, 5);
    let start = Barrier::new(CLEARERS);
    thread::scope(|scope| {
        for _ in 0..CLEARERS {
            scope.spawn(|| {
                start.wait();
                assert!(clear(false).delete_errors.is_empty());
            });
        }
    });
    assert_eq!(fs::read_dir(&tmp.0).unwrap().count(), 0);
}

#[cfg(unix)]
#[test]
fn what_cannot_be_deleted_is_named_and_the_rest_goes() {
    use std::os::unix::fs::PermissionsExt as _;
    let tmp = Cache::new("blocked");
    let blocked = tmp.0.join("bunx-1000-a");
    write(&blocked.join("locked.txt"), "x");
    write(&tmp.0.join("bunx-1000-b/cli.js"), "x");
    let allow = |mode| fs::set_permissions(&blocked, fs::Permissions::from_mode(mode)).unwrap();
    allow(0o555);
    let outcome = clear_legacy_tmp_bunx_entries(&tmp.0, b".bunx-1000", b"bunx-1000-", false);
    allow(0o755);
    let outcome = outcome.unwrap().unwrap();
    assert_eq!(outcome.deleted, 1);
    assert_eq!(outcome.delete_errors[0].0, "bunx-1000-a");
}
