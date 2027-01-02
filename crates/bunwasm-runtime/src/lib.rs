//! bun-wasm runtime: a Bun-compatible JavaScript runtime for `wasm32-wasip1`.
//!
//! Rust owns the module loader, the event loop and the native primitives
//! (files, clocks, randomness, hashing, URL parsing, networking). The public
//! Bun/Node/Web APIs are JS polyfills in `src/js/`, built on the `native`
//! object from [`natives`]. The Worker runs the JavaScript and calls
//! the exports in [`engine_host`].

#![cfg_attr(target_os = "wasi", feature(wasi_ext))]
#![feature(io_error_more)]

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Write};
use std::mem::ManuallyDrop;
use std::os::fd::FromRawFd;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Instant;

mod archive;
mod bun_hash;
pub mod bunx;
// The package manager includes the same file, and uses the rest of it.
#[allow(dead_code)]
pub(crate) mod bunx_lease;
mod compression;
mod crypto;
mod crypto_ec;
mod crypto_pqc;
mod csrf;
pub(crate) mod data;
pub mod data_url;
mod directory;
mod encoding;
pub mod engine_host;
mod glob;
mod hot_run;
mod html_rewriter;
pub mod import_requests;
pub mod init;
mod mime_types;
mod modules;
mod natives;
mod network_natives;
mod node_cipher;
mod node_dh;
mod node_digest;
mod node_kdf;
mod node_path;
mod node_rsa;
mod parse_env;
mod password;
// Bun's diff printer, copied from vendor/bun (docs/bun-patches/test-diff-printer.md).
mod print_diff;
mod process_natives;
mod realpath;
mod resolve;
mod semver;
mod source_column;
mod sourcemap;
mod sqlite;
mod streams;
mod test_diff;
mod tls;
pub mod transpiler;
mod watch_natives;
mod watch_run;
mod x509;
mod zlib_ffi;

pub use data::{NativeError, Val};
pub use transpiler::{
    BuildArtifact, BuildRequest, BuildResult, ColorInput, ColorValue, DevServerFile,
    DevServerResult, Loader, MarkdownRequest, PassthroughTranspiler, RecordError, Transpiled,
    Transpiler,
};

/// Bun version this runtime reports (from vendor/bun/package.json).
pub const BUN_VERSION: &str = env!("BUNWASM_BUN_VERSION");
/// Git revision of the vendored Bun sources.
pub const BUN_REVISION: &str = env!("BUNWASM_BUN_REVISION");

/// What to run.
pub enum Entry {
    /// A script path, absolute or relative to the working directory.
    File(String),
    /// Source code from `bun -e`.
    Eval(String),
    /// Like eval, with the module completion value printed at idle.
    Print(String),
    /// `bun test`: the arguments after `test` (filters and flags).
    Test(Vec<String>),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum RunMode {
    #[default]
    Once,
    /// A changed module replaces the old one in the running program.
    Hot,
    /// A changed file starts the program again.
    Watch,
}

/// How [`RunMode::Watch`] starts the program again.
#[derive(Default)]
pub struct WatchOptions {
    /// The text of the terminal stays.
    pub keeps_screen: bool,
    /// The name of the signal whose listeners run before. Without one it is `SIGTERM`.
    pub kill_signal: Option<String>,
}

pub struct Options {
    pub mode: RunMode,
    pub watch: WatchOptions,
    /// Where the program runs, if not where the process is.
    pub folder: Option<String>,
    /// The modules to import before the program.
    pub preloads: Vec<String>,
    pub entry: Entry,
    /// Arguments after the entry point, exposed through `process.argv`.
    pub args: Vec<String>,
    /// Custom package-export conditions supplied by the CLI.
    pub conditions: Vec<String>,
    /// Runtime flags exposed through `process.execArgv`.
    pub exec_argv: Vec<String>,
    /// True when `--experimental-stream-iter` was parsed as an explicit runtime option.
    pub experimental_stream_iter: bool,
    pub transpiler: Box<dyn Transpiler>,
}

/// Engine-independent process state, shared by the module loader, the
/// natives and the event loop.
pub(crate) struct State {
    resolver: resolve::Resolver,
    import_requests: RefCell<import_requests::ImportRequests>,
    transpiler: Box<dyn Transpiler>,
    /// Absolute path of the entry module (for `import.meta.main`).
    main: RefCell<String>,
    /// The entry point as given on the command line (for error messages).
    main_arg: RefCell<String>,
    /// A virtual TSX entry may start with web worker preloads.
    eval_entry: RefCell<Option<transpiler::EvalEntry>>,
    print_eval: bool,
    /// Transpiled sources by path, with their module format.
    sources: RefCell<HashMap<String, (Rc<str>, modules::Format)>>,
    /// Content digest of each file the caches above and below were built from.
    source_digests: RefCell<HashMap<String, u64>>,
    /// The CommonJS file the latest `load_source` read, until another load or a path change:
    /// the compile step right after a format check reuses that read (`load_source_once`).
    fresh_source: RefCell<Option<String>>,
    source_imports: RefCell<HashMap<String, Rc<[transpiler::ModuleImport]>>>,
    cjs_sources: RefCell<HashMap<String, transpiler::Transpiled>>,
    /// Stack-position fixups for files whose evaluated code differs from the
    /// file on disk (transpiled code, injected ESM prologue).
    positions: RefCell<HashMap<String, modules::PositionMap>>,
    /// Moves whenever `sources` or `positions` change, so a cache of formatted
    /// stack frames knows when to empty (`sourceGeneration`).
    source_generation: Cell<u32>,
    /// The original file most recently read for an error excerpt.
    last_original: RefCell<Option<(String, Rc<str>)>>,
    /// Cached line spans and UTF-16 column checkpoints for stack-frame lookups.
    source_columns: RefCell<source_column::SourceIndexCache>,
    /// Set when `process.nextTick` queued work.
    tick_pending: Cell<bool>,
    fds: RefCell<natives::FdTable>,
    directories: Rc<RefCell<directory::Directories>>,
    tls: tls::SharedRegistry,
    start: Instant,
    argv: Vec<String>,
    exec_argv: Vec<String>,
    experimental_stream_iter: bool,
    mode: RunMode,
    /// Only with [`RunMode::Watch`].
    watch: Option<RefCell<watch_run::WatchRun>>,
    preloads: Vec<String>,
}

impl State {
    #[cfg(test)]
    fn new(argv: Vec<String>, transpiler: Box<dyn Transpiler>) -> Self {
        Self::with_conditions(argv, Vec::new(), Vec::new(), false, transpiler)
    }

    fn with_conditions(
        argv: Vec<String>,
        conditions: Vec<String>,
        exec_argv: Vec<String>,
        experimental_stream_iter: bool,
        transpiler: Box<dyn Transpiler>,
    ) -> Self {
        State {
            resolver: resolve::Resolver::with_conditions(conditions)
                .with_experimental_stream_iter(experimental_stream_iter),
            import_requests: RefCell::new(import_requests::ImportRequests::default()),
            transpiler,
            main: RefCell::new(String::new()),
            main_arg: RefCell::new(String::new()),
            eval_entry: RefCell::new(None),
            print_eval: false,
            sources: RefCell::new(HashMap::new()),
            source_digests: RefCell::new(HashMap::new()),
            fresh_source: RefCell::new(None),
            source_imports: RefCell::new(HashMap::new()),
            cjs_sources: RefCell::new(HashMap::new()),
            positions: RefCell::new(HashMap::new()),
            source_generation: Cell::new(0),
            last_original: RefCell::new(None),
            source_columns: RefCell::new(source_column::SourceIndexCache::default()),
            tick_pending: Cell::new(false),
            fds: RefCell::new(natives::FdTable::default()),
            directories: Rc::new(RefCell::new(directory::Directories::default())),
            tls: tls::new_shared_registry(tls::snapshot_startup_extras()),
            start: Instant::now(),
            argv,
            exec_argv,
            experimental_stream_iter,
            mode: RunMode::Once,
            watch: None,
            preloads: Vec::new(),
        }
    }

    pub(crate) fn is_builtin_name(&self, name: &str) -> bool {
        self.resolver.builtin_name(name).is_some()
    }

    pub(crate) fn cwd(&self) -> String {
        std::env::current_dir()
            .map(|p| p.to_string_lossy().into_owned())
            .ok()
            .filter(|p| p.starts_with('/'))
            .unwrap_or_else(|| "/".to_owned())
    }

    pub(crate) fn dispose_tls(&self) {
        self.tls.borrow_mut().dispose();
    }

    pub(crate) fn exit(&self, code: i32) -> ! {
        self.dispose_tls();
        self.directories.borrow_mut().close_all();
        bunwasm_process::restore_terminal();
        std::process::exit(code)
    }
}

/// Writes at once, as Bun does. `io::stdout()` keeps what follows the last line break, and a signal
/// can end this process at any moment.
pub(crate) fn write_stdout(bytes: &[u8]) -> io::Result<()> {
    // SAFETY: the descriptor stays open, because this file is never dropped.
    let stdout = ManuallyDrop::new(unsafe { File::from_raw_fd(libc::STDOUT_FILENO) });
    match (&*stdout).write_all(bytes) {
        // As `io::stdout()` does for a program that has none.
        Err(error) if error.raw_os_error() == Some(libc::EBADF) => Ok(()),
        result => result,
    }
}

pub(crate) fn write_stderr(bytes: &[u8]) -> io::Result<()> {
    io::stderr().write_all(bytes)
}

/// A worker is a thread of its program: that puts the terminal back, and has run its own preloads.
#[must_use]
pub fn is_worker() -> bool {
    std::env::var_os("BUNWASM_WORKER_INIT").is_some()
}

pub fn run(options: Options) -> i32 {
    // First of all, because the other programs of a pipeline start at the same time and may change it.
    if !is_worker() {
        bunwasm_process::remember_terminal();
    }
    let started_in = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
    if let Some(folder) = &options.folder
        && let Err(error) = std::env::set_current_dir(folder)
    {
        eprintln!("{}", natives::no_folder(&error, folder));
        return 1;
    }
    let (entry, state, main_path) = new_state(options, started_in);
    engine_host::init(entry, state, main_path)
}

/// The CLI returns to the Worker when there is JavaScript to run.
pub fn host_engine_ready() -> bool {
    engine_host::bunwasm_ready() == 1
}

/// What to run with the process state for it, and the entry's absolute path. A restart begins in
/// `started_in` again.
fn new_state(options: Options, started_in: PathBuf) -> (Entry, Rc<State>, String) {
    let Options {
        mode,
        watch,
        folder: _,
        preloads,
        entry,
        args,
        conditions,
        exec_argv,
        experimental_stream_iter,
        transpiler,
    } = options;
    let cwd = std::env::current_dir()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| "/".to_owned());
    let main_path = match &entry {
        Entry::File(path) if path == "-" => format!("{}/[stdin]", cwd.trim_end_matches('/')),
        Entry::File(path) => resolve::join(&cwd, path),
        Entry::Eval(_) | Entry::Print(_) => format!("{}/[eval]", cwd.trim_end_matches('/')),
        Entry::Test(_) => format!("{}/", cwd.trim_end_matches('/')),
    };
    // Like Bun, `-e` code gets no script path in argv.
    let script = match &entry {
        Entry::File(path) if path == "-" => Some("-".to_owned()),
        Entry::File(_) => Some(main_path.clone()),
        Entry::Eval(_) | Entry::Print(_) => None,
        Entry::Test(_) => Some("test".to_owned()),
    };
    let argv = std::iter::once(std::env::args().next().unwrap_or_else(|| "bun".into()))
        .chain(script)
        .chain(args)
        .collect::<Vec<_>>();
    if mode == RunMode::Hot {
        transpiler.use_module_records();
    }
    let mut state = State::with_conditions(
        argv,
        conditions,
        exec_argv,
        experimental_stream_iter,
        transpiler,
    );
    state.mode = mode;
    state.print_eval = matches!(entry, Entry::Print(_));
    state.preloads = preloads;
    if mode == RunMode::Watch {
        state.start_watching(watch, started_in);
    }
    let state = Rc::new(state);
    *state.main.borrow_mut() = main_path.clone();
    if let Entry::File(arg) = &entry {
        *state.main_arg.borrow_mut() = arg.clone();
    }
    (entry, state, main_path)
}

#[cfg(all(test, any(target_arch = "x86_64", target_arch = "aarch64")))]
mod frame_pointer_tests;
