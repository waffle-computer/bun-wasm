//! `bun --watch`: hears when a file changes that the program has loaded, and starts it again as a new
//! program in the same process (`docs/watch-run.md`). `watch_run.ts` asks when, and does the rest.
//!
//! A folder is watched before a file in it is read, so no change after the read is missed.
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::ffi::{CString, OsString};
#[cfg(unix)]
use std::os::unix::ffi::OsStringExt;
#[cfg(target_os = "wasi")]
use std::os::wasi::ffi::OsStringExt;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use bunwasm_process::{self as process, Errno};

use crate::data::{Args, NativeError, NativeResult, Val};
use crate::natives::Table;
use crate::watch_natives::inotify;
use crate::{RunMode, State, import_requests, resolve};

const OVERFLOW: u32 = 0x4000;
const IGNORED: u32 = 0x8000;
/// Waffle's own: the watch is for the whole tree.
#[cfg(target_os = "wasi")]
const RECURSIVE: u32 = 0x0800_0000;
#[cfg(not(target_os = "wasi"))]
const RECURSIVE: u32 = 0;
/// A file is written, comes, goes or gets another name.
const CHANGES: u32 = 0x2 | 0x40 | 0x80 | 0x100 | 0x200 | 0x400 | 0x800;
/// `struct inotify_event` before the name: the watch, the mask, a cookie and the size of the name.
const EVENT_BYTES: usize = 16;
const READ_BYTES: usize = 16 * 1024;
const PACKAGES: &str = "node_modules";
/// Where a child finds the channel to its parent (`child_ipc.ts`).
const CHANNEL: &str = "BUNWASM_IPC_CHANNEL";

struct Event {
    watch: i32,
    mask: u32,
    name: OsString,
}

fn events(mut bytes: &[u8]) -> Vec<Event> {
    let mut all = Vec::new();
    while let Some((head, rest)) = bytes.split_at_checked(EVENT_BYTES) {
        let word =
            |at: usize| u32::from_ne_bytes([head[at], head[at + 1], head[at + 2], head[at + 3]]);
        let Some((name, rest)) = rest.split_at_checked(word(12) as usize) else {
            break;
        };
        let end = name
            .iter()
            .position(|&byte| byte == 0)
            .unwrap_or(name.len());
        all.push(Event {
            watch: word(0) as i32,
            mask: word(4),
            name: OsString::from_vec(name[..end].to_vec()),
        });
        bytes = rest;
    }
    all
}

/// An inotify descriptor.
struct Watches(i32);

impl Watches {
    fn open() -> Result<Watches, Errno> {
        let fd = inotify::open(inotify::CLOEXEC | inotify::NONBLOCK);
        if fd < 0 { Err(-fd) } else { Ok(Watches(fd)) }
    }

    fn add(&self, folder: &Path, mask: u32) -> Result<i32, Errno> {
        let Ok(path) = CString::new(folder.as_os_str().as_encoded_bytes()) else {
            return Err(libc::EINVAL);
        };
        let watch = inotify::add(self.0, &path, mask);
        if watch < 0 { Err(-watch) } else { Ok(watch) }
    }

    /// What has happened since the last time.
    fn take(&self) -> Vec<Event> {
        let mut all = Vec::new();
        while let Ok(bytes) = process::read(self.0, READ_BYTES) {
            if bytes.is_empty() {
                break;
            }
            all.extend(events(&bytes));
        }
        all
    }
}

impl Drop for Watches {
    fn drop(&mut self) {
        process::close(self.0).ok();
    }
}

/// An import that ended the program because nothing was there.
struct Missing {
    specifier: String,
    referrer: String,
}

/// The imports that weren't there, and the trees where they may appear.
struct Search {
    watches: Watches,
    imports: Vec<Missing>,
}

pub(crate) struct WatchRun {
    /// Where the program began, for a file that is given relative to that.
    folder: PathBuf,
    watches: Watches,
    /// By the number of its watch, the names of the loaded files in a folder.
    names: HashMap<i32, HashSet<OsString>>,
    folders: HashMap<PathBuf, i32>,
    loaded: HashSet<PathBuf>,
    has_changed: bool,
    search: Option<Search>,
}

impl WatchRun {
    pub fn new() -> Result<WatchRun, Errno> {
        Ok(WatchRun {
            folder: std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/")),
            watches: Watches::open()?,
            names: HashMap::new(),
            folders: HashMap::new(),
            loaded: HashSet::new(),
            has_changed: false,
            search: None,
        })
    }

    /// `file` is read next. As in Bun, installed packages are not watched.
    fn load(&mut self, file: &Path) -> Result<(), Errno> {
        if self.loaded.contains(file) || is_in_package(file) {
            return Ok(());
        }
        self.loaded.insert(file.to_owned());
        let (Some(folder), Some(name)) = (file.parent(), file.file_name()) else {
            return Ok(());
        };
        // Until now a change of this file didn't matter, and one from before is still in the queue.
        self.hear();
        let watch = match self.folders.get(folder) {
            Some(&watch) => watch,
            None => self.watches.add(folder, CHANGES)?,
        };
        self.folders.insert(folder.to_owned(), watch);
        self.names.entry(watch).or_default().insert(name.to_owned());
        Ok(())
    }

    fn hear(&mut self) {
        for event in self.watches.take() {
            self.has_changed |= self.matters(&event);
        }
    }

    /// Whether something has changed since the last call. A restart waits until nothing new comes.
    fn take_change(&mut self) -> bool {
        self.hear();
        std::mem::take(&mut self.has_changed)
    }

    fn matters(&self, event: &Event) -> bool {
        if event.mask & OVERFLOW != 0 {
            return true;
        }
        let Some(names) = self.names.get(&event.watch) else {
            return false;
        };
        // Without a name it is about the folder: it has gone or moved.
        event.mask & IGNORED != 0 || event.name.is_empty() || names.contains(&event.name)
    }

    fn descriptors(&self) -> Vec<i32> {
        let search = self.search.as_ref().map(|search| search.watches.0);
        std::iter::once(self.watches.0).chain(search).collect()
    }

    /// The trees in which `missing` may appear are watched from now on.
    fn seek(&mut self, missing: Missing) -> Result<(), Errno> {
        if self.search.is_none() {
            let watches = Watches::open()?;
            let imports = Vec::new();
            self.search = Some(Search { watches, imports });
        }
        let search = self.search.as_mut().expect("made above");
        for tree in trees_for(&missing, has_manifest) {
            search.watches.add(&tree, CHANGES | RECURSIVE)?;
        }
        search.imports.push(missing);
        Ok(())
    }
}

fn is_in_package(file: &Path) -> bool {
    file.components().any(|part| part.as_os_str() == PACKAGES)
}

fn has_manifest(folder: &Path) -> bool {
    folder.join("package.json").is_file()
}

/// The project of the importing file, and for a relative import the nearest folder to it.
fn trees_for(missing: &Missing, is_project: fn(&Path) -> bool) -> Vec<PathBuf> {
    let own = Path::new(resolve::dirname(&missing.referrer));
    let projects = own.ancestors().filter(|folder| is_project(folder));
    let project = projects.last().unwrap_or(own);
    let mut trees = vec![project.to_owned()];
    if !missing.specifier.starts_with(['.', '/']) {
        return trees;
    }
    let target = PathBuf::from(resolve::join(&own.to_string_lossy(), &missing.specifier));
    let nearest = target.ancestors().skip(1).find(|folder| folder.is_dir());
    trees.extend(
        nearest
            .filter(|folder| !folder.starts_with(project))
            .map(Path::to_owned),
    );
    trees
}

/// The descriptors of the channel to the parent, which goes on with the next program.
fn channel() -> Vec<i32> {
    let Some(ends) = std::env::var(CHANNEL)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
    else {
        return Vec::new();
    };
    ["input", "output"]
        .iter()
        .filter_map(|end| ends.get(end)?.as_i64()?.try_into().ok())
        .collect()
}

impl State {
    pub(crate) fn start_watching(&mut self) {
        match WatchRun::new() {
            Ok(watch) => self.watch = Some(RefCell::new(watch)),
            Err(errno) => {
                let why = std::io::Error::from_raw_os_error(errno);
                eprintln!("warning: --watch will not see changes: {why}");
                self.mode = RunMode::Once;
            }
        }
    }

    /// This module is read next.
    pub(crate) fn watch_module(&self, name: &str) {
        let Some(watch) = &self.watch else {
            return;
        };
        let file = self.module_path(name);
        let is_entry = *self.main.borrow() == file;
        // The development server brings an edited page to the browser by itself.
        if !is_entry && file.ends_with(".html") {
            return;
        }
        // Code of the command line or of standard input has a name, and no file.
        if is_entry && matches!(self.main_arg.borrow().as_str(), "" | "-") {
            return;
        }
        let mut watch = watch.borrow_mut();
        let mut results = vec![watch.load(Path::new(&file))];
        // Of all files only the entry may be named by a link, and that can get another target.
        if is_entry && let Ok(target) = std::fs::canonicalize(&file) {
            results.push(watch.load(&target));
        }
        let Some(errno) = results.into_iter().find_map(Result::err) else {
            return;
        };
        let why = std::io::Error::from_raw_os_error(errno);
        let warning = format!("warning: changes of \"{file}\" will not be seen: {why}\n");
        self.write_stderr(warning.as_bytes()).ok();
    }

    /// Whether the program has to start again for what happened since the last call.
    fn watch_has_changed(&self, watch: &RefCell<WatchRun>) -> bool {
        let mut watch = watch.borrow_mut();
        watch.take_change()
            || watch.search.as_ref().is_some_and(|search| {
                !search.watches.take().is_empty() && self.appeared(&search.imports)
            })
    }

    fn appeared(&self, imports: &[Missing]) -> bool {
        self.paths_changed();
        imports.iter().any(|missing| {
            let request = import_requests::ImportRequest {
                specifier: &missing.specifier,
                mode: import_requests::ImportMode::Inferred,
            };
            self.resolve_import(request, &missing.referrer).is_ok()
        })
    }
}

pub fn install(t: &mut Table, state: &Rc<State>) {
    if state.watch.is_none() {
        return;
    }
    let add =
        |t: &mut Table, name, act: fn(&State, &RefCell<WatchRun>, Args<'_>) -> NativeResult| {
            let state = state.clone();
            t.add(name, move |args| {
                let watch = state.watch.as_ref().expect("looked at above");
                act(&state, watch, args)
            });
        };
    add(t, "watchDescriptors", |_, watch, _| {
        let all = watch.borrow().descriptors();
        Ok(Val::Array(all.into_iter().map(Val::from).collect()))
    });
    add(t, "watchHasChanged", |state, watch, _| {
        Ok(state.watch_has_changed(watch).into())
    });
    // `watchFor(specifier, referrer)`
    add(t, "watchFor", |state, watch, args| {
        let missing = Missing {
            specifier: args.string(0)?,
            referrer: state.module_path(args.str(1)?),
        };
        let has_appeared = {
            let mut watch = watch.borrow_mut();
            watch.seek(missing).map_err(|errno| {
                let why = std::io::Error::from_raw_os_error(errno);
                NativeError::error(format!("a missing import can't be watched for: {why}"))
            })?;
            // It may have come before there was a watch.
            state.appeared(&watch.search.as_ref().expect("made above").imports)
        };
        watch.borrow_mut().has_changed |= has_appeared;
        Ok(Val::Undefined)
    });
    // Comes back only when that fails, with the reason.
    add(t, "watchRestart", |state, watch, _| {
        state.flush();
        std::env::set_current_dir(&watch.borrow().folder).ok();
        let argv: Vec<String> = std::env::args().collect();
        let why = match process::executable() {
            Ok(file) => {
                let errno = process::exec_afresh(&file, &argv, &channel());
                std::io::Error::from_raw_os_error(errno)
            }
            Err(error) => error,
        };
        Ok(why.to_string().into())
    });
    t.add("holdInterrupt", |_| {
        Ok(process::hold(libc::SIGINT).is_ok().into())
    });
    t.add("releaseInterrupt", |_| {
        Ok(process::release().unwrap_or(false).into())
    });
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    struct Folder(PathBuf);
    impl Folder {
        fn new(name: &str) -> Folder {
            let name = format!("bunwasm-watch-run-{}-{name}", std::process::id());
            let path = std::env::temp_dir().join(name);
            std::fs::create_dir_all(&path).expect("a folder");
            Folder(path)
        }
        fn write(&self, name: &str, text: &str) -> PathBuf {
            let path = self.0.join(name);
            std::fs::create_dir_all(path.parent().expect("a folder")).expect("a folder");
            std::fs::write(&path, text).expect("a file");
            path
        }
        fn missing(&self, specifier: &str, from: &str) -> Missing {
            Missing {
                specifier: specifier.to_owned(),
                referrer: self.0.join(from).to_string_lossy().into_owned(),
            }
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).ok();
        }
    }

    #[test]
    fn only_a_change_of_a_loaded_file_is_heard() {
        let folder = Folder::new("loaded");
        let (loaded, other) = (
            folder.write("loaded.ts", "1"),
            folder.write("other.ts", "1"),
        );
        let mut watch = WatchRun::new().expect("inotify");
        watch.load(&loaded).expect("a watch");
        assert!(!watch.take_change());
        std::fs::write(&other, "2").expect("a file");
        assert!(!watch.take_change());
        std::fs::write(&loaded, "2").expect("a file");
        assert!(watch.take_change());
        assert!(!watch.take_change(), "it is told once");
        let temporary = folder.write("loaded.ts.tmp", "3");
        assert!(!watch.take_change());
        std::fs::rename(temporary, &loaded).expect("a file in its place");
        assert!(watch.take_change());
        std::fs::remove_file(&loaded).expect("a file");
        assert!(watch.take_change());
        folder.write("loaded.ts", "4");
        assert!(watch.take_change());
    }

    #[test]
    fn what_happened_to_a_file_before_it_was_loaded_is_not_heard() {
        let folder = Folder::new("before");
        let mut watch = WatchRun::new().expect("inotify");
        watch.load(&folder.write("first.ts", "1")).expect("a watch");
        let made = folder.write("made.ts", "by the program itself");
        watch.load(&made).expect("a watch");
        assert!(!watch.take_change());
        std::fs::write(&made, "2").expect("a file");
        watch.load(&folder.write("last.ts", "1")).expect("a watch");
        assert!(watch.take_change(), "a change of a loaded file stays known");
    }

    #[test]
    fn installed_packages_are_not_watched() {
        let folder = Folder::new("packages");
        let file = folder.write("node_modules/left/index.js", "1");
        let mut watch = WatchRun::new().expect("inotify");
        watch.load(&file).expect("nothing to do");
        std::fs::write(&file, "2").expect("a file");
        assert!(!watch.take_change());
        assert!(!is_in_package(Path::new("/home/my_node_modules/a.ts")));
    }

    #[test]
    fn a_missing_import_is_looked_for_in_the_project_and_beside_its_target() {
        let folder = Folder::new("missing");
        folder.write("app/package.json", "{}");
        folder.write("app/lib/package.json", "{}");
        folder.write("app/lib/a.ts", "1");
        folder.write("shared/b.ts", "1");
        let app = folder.0.join("app");
        // The computer that runs this may have a manifest above its folder for temporary files.
        let is_ours = |folder: &Path| {
            let above = folder.parent().unwrap_or(folder);
            above.starts_with(std::env::temp_dir()) && has_manifest(folder)
        };
        let trees = |specifier| trees_for(&folder.missing(specifier, "app/lib/a.ts"), is_ours);
        assert_eq!(trees("left"), std::slice::from_ref(&app));
        assert_eq!(trees("./b"), std::slice::from_ref(&app));
        assert_eq!(trees("../../shared/c/d"), [app, folder.0.join("shared")]);
    }

    #[test]
    fn events_are_read_with_and_without_a_name() {
        let mut bytes = Vec::new();
        for (watch, mask, name) in [(1_i32, 2_u32, &b"a.ts\0\0\0\0"[..]), (2, IGNORED, b"")] {
            bytes.extend(watch.to_ne_bytes());
            bytes.extend(mask.to_ne_bytes());
            bytes.extend(0_u32.to_ne_bytes());
            bytes.extend((name.len() as u32).to_ne_bytes());
            bytes.extend(name);
        }
        let all = events(&bytes);
        assert_eq!(all.len(), 2);
        assert_eq!((all[0].watch, all[0].name.to_str()), (1, Some("a.ts")));
        assert_eq!((all[1].mask, all[1].name.is_empty()), (IGNORED, true));
    }
}
