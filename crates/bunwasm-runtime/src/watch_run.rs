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

use crate::data::{Args, NativeResult, Record};
use crate::natives::Table;
use crate::watch_natives::inotify;
use crate::{RunMode, State, WatchOptions};

const OVERFLOW: u32 = 0x4000;
const IGNORED: u32 = 0x8000;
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

pub(crate) struct WatchRun {
    options: WatchOptions,
    /// Where the program began, for a file that is given relative to that.
    folder: PathBuf,
    watches: Watches,
    /// By the number of its watch, the names of the loaded files in a folder.
    names: HashMap<i32, HashSet<OsString>>,
    folders: HashMap<PathBuf, i32>,
    loaded: HashSet<PathBuf>,
    has_changed: bool,
}

impl WatchRun {
    pub fn new(options: WatchOptions, folder: PathBuf) -> Result<WatchRun, Errno> {
        Ok(WatchRun {
            options,
            folder,
            watches: Watches::open()?,
            names: HashMap::new(),
            folders: HashMap::new(),
            loaded: HashSet::new(),
            has_changed: false,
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
}

fn is_in_package(file: &Path) -> bool {
    file.components().any(|part| part.as_os_str() == PACKAGES)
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

/// The next program has no parent to talk to, because this one has closed the channel.
fn no_channel() -> Vec<i32> {
    // SAFETY: the guest has one thread, and the next program begins with this environment.
    unsafe { std::env::remove_var(CHANNEL) };
    Vec::new()
}

impl State {
    pub(crate) fn start_watching(&mut self, options: WatchOptions, folder: PathBuf) {
        match WatchRun::new(options, folder) {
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
        if crate::data_url::is_data_url(&file) {
            return;
        }
        let is_entry = *self.main.borrow() == file;
        // Without `type: "text"`, which gives a module a name of its own, it is a page. The development
        // server brings an edited one to the browser by itself.
        if !is_entry && file == name && file.ends_with(".html") {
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
    add(t, "watchOptions", |_, watch, _| {
        let options = &watch.borrow().options;
        Ok(Record::new()
            .set("keepsScreen", options.keeps_screen)
            .set("killSignal", options.kill_signal.clone())
            .into())
    });
    add(t, "watchDescriptor", |_, watch, _| {
        Ok(watch.borrow().watches.0.into())
    });
    add(t, "watchHasChanged", |_, watch, _| {
        Ok(watch.borrow_mut().take_change().into())
    });
    // `watchRestart(keepsChannel)` comes back only when it fails, with the reason.
    add(t, "watchRestart", |state, watch, args| {
        let channel = if args.bool(0) {
            channel()
        } else {
            no_channel()
        };
        state.flush();
        std::env::set_current_dir(&watch.borrow().folder).ok();
        let argv: Vec<String> = std::env::args().collect();
        let why = match process::executable() {
            Ok(file) => {
                let errno = process::exec_afresh(&file, &argv, &channel);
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
        let mut watch = WatchRun::new(WatchOptions::default(), PathBuf::new()).expect("inotify");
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
        let mut watch = WatchRun::new(WatchOptions::default(), PathBuf::new()).expect("inotify");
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
        let mut watch = WatchRun::new(WatchOptions::default(), PathBuf::new()).expect("inotify");
        watch.load(&file).expect("nothing to do");
        std::fs::write(&file, "2").expect("a file");
        assert!(!watch.take_change());
        assert!(!is_in_package(Path::new("/home/my_node_modules/a.ts")));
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
