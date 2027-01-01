//! `bun` for wasm32-wasip1: argument parsing and wiring of the transpiler
//! into the runtime.

use bunwasm_runtime::{Entry, Options, RunMode, Transpiler, WatchOptions};

const HELP: &str = "\
Bun is a fast JavaScript runtime. This is bun.wasm: Bun's runtime on WebAssembly (WASI).

Usage: bun <command> [...flags] [...args]

Commands:
  run       ./my-script.ts       Execute a file with Bun
  test      [filters]            Run unit tests with Bun's test runner
  build     ./a.ts --outdir out  Bundle TypeScript & JavaScript into a single file
  install, i                     Install dependencies
  add       <package>           Add dependencies
  remove    <package>           Remove dependencies
  update    [package]           Update dependencies
  x         <package>           Execute a package binary
  exec      <script>             Run a shell script
  init      [folder]             Start an empty Bun project
  create    <template> [dest]    Create a project from a create-<template> package
  repl                           Start a JavaScript and TypeScript REPL
  pm ls                          List installed dependencies
  <file>                         Same as `bun run <file>`
  -e, --eval <code>              Evaluate JavaScript source code
  -p, --print <code>             Evaluate and print the result

Flags:
  -v, --version                  Print version and exit
      --revision                 Print version with revision and exit
  -h, --help                     Display this menu and exit
      --watch                    Start the program again when a file that it loaded changes
      --no-clear-screen          Keep the terminal's text when --watch starts the program again
      --hot                      Reload an ESM server in the same process
      --conditions <condition>   Add a package-export resolution condition

Not available in bun.wasm: upgrade.
";

fn transpiler() -> Box<dyn Transpiler> {
    Box::new(bun_transpiler::BunTranspiler)
}

mod bun_transpiler {
    use bunwasm_runtime::{Loader, RecordError, Transpiled, Transpiler};
    use bunwasm_transpiler::Loader as BunLoader;

    /// A registration record and its mappings back to the registered source.
    fn record(
        out: Result<bunwasm_transpiler::Transpiled, bunwasm_transpiler::Failure>,
    ) -> Result<Transpiled, RecordError> {
        let out = out.map_err(compile_failure)?;
        Ok(Transpiled {
            code: out.code,
            mappings: (!out.mappings.is_empty()).then_some(out.mappings),
            ..Default::default()
        })
    }

    fn compile_failure(failure: bunwasm_transpiler::Failure) -> RecordError {
        match failure {
            bunwasm_transpiler::Failure::Syntax(report) => RecordError::Syntax(report),
            bunwasm_transpiler::Failure::Other(report) => RecordError::Other(report),
        }
    }

    fn runtime_imports(
        imports: Vec<bunwasm_transpiler::ModuleImport>,
    ) -> Vec<bunwasm_runtime::transpiler::ModuleImport> {
        use bunwasm_runtime::transpiler::{ModuleImport, ModuleImportKind};
        imports
            .into_iter()
            .map(|import| ModuleImport {
                start: import.start,
                end: import.end,
                kind: match import.specifier {
                    Some(specifier) => ModuleImportKind::Static(specifier),
                    None => ModuleImportKind::Dynamic,
                },
            })
            .collect()
    }

    fn compiler_loader(loader: Loader) -> BunLoader {
        use BunLoader::{Js, Json, Json5, Jsonc, Jsx, Text, Toml, Ts, Tsx, Yaml};
        match loader {
            Loader::Js => Js,
            Loader::Jsx => Jsx,
            Loader::Ts => Ts,
            Loader::Tsx => Tsx,
            Loader::Json => Json,
            Loader::Toml => Toml,
            Loader::Yaml => Yaml,
            Loader::Json5 => Json5,
            Loader::Jsonc => Jsonc,
            // The runtime makes the module for an address by itself.
            Loader::Text | Loader::File => Text,
        }
    }

    /// What an import attribute asks for. Of the types that only the bundler has, the runtime knows none.
    fn requested_mode(loader: &str) -> bunwasm_runtime::import_requests::ImportMode {
        use bunwasm_runtime::import_requests::ImportMode;
        ImportMode::named(loader).unwrap_or(ImportMode::Inferred)
    }

    fn preserve_source(source: &str, loader: BunLoader) -> bool {
        loader == BunLoader::Js
            && !(source.contains("await")
                || source.contains("yield")
                || source.contains("eval")
                || source.contains("\\u"))
    }

    fn runtime_output(out: bunwasm_transpiler::Transpiled) -> Transpiled {
        use bunwasm_runtime::transpiler::ModuleKind;
        use bunwasm_transpiler::ModuleKind as ParsedKind;
        Transpiled {
            code: out.code,
            mappings: (!out.preserved && !out.mappings.is_empty()).then_some(out.mappings),
            imports: runtime_imports(out.imports),
            module_kind: Some(match out.module_kind {
                ParsedKind::Script => ModuleKind::Script,
                ParsedKind::CommonJs => ModuleKind::CommonJs,
                ParsedKind::Esm => ModuleKind::Esm,
            }),
        }
    }

    /// Bun's bundler on the one file, every import external: `bun build
    /// --format=cjs --target=bun --external '*' --sourcemap=inline`.
    /// Imports become `require()` calls read through live getters. No
    /// outdir: with one, the bundler writes the files itself. `entry` is what it
    /// reads for the module `path`.
    fn entry_to_cjs(entry: &str, path: &str, source: &str) -> Result<Transpiled, String> {
        use bunwasm_build::{BuildArgs, Format, SourceMap, Target};
        let meta = bunwasm_transpiler::commonjs_metadata_name(source);
        let args = BuildArgs {
            entry_points: vec![entry.to_owned()],
            // Without one, the bundler opens the folder of the entry. An address has none.
            root: (entry != path).then(|| ".".to_owned()),
            target: Some(Target::Bun),
            format: Format::Cjs,
            external: vec!["*".to_owned()],
            define: vec![("import.meta".to_owned(), meta.clone())],
            sourcemap: SourceMap::Inline,
            write: false,
            ..BuildArgs::default()
        };
        let bundle = || bunwasm_build::build(&args);
        let namespace = || bunwasm_transpiler::with_require_esm_namespace(&meta, bundle);
        let compile = || bunwasm_transpiler::with_dynamic_import_referrer(path, namespace);
        let out = bunwasm_transpiler::with_await_hooks(true, compile)
            .map_err(|log| log.trim_end().to_owned())?;
        let code = out
            .stdout
            .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
            .unwrap_or_default();
        if code.is_empty() {
            return Err(format!("bun build produced no output for {path}"));
        }
        // Named like the runtime's own CommonJS wrapper, so a frame of the module's top
        // level prints as a bare location (bootstrap.js `formatCallSite`).
        let code = code.replacen(
            "(function(exports, require, module, __filename, __dirname) {",
            &format!(
                "(function __bunwasm_cjs__(exports, require, module, __filename, __dirname, {meta}) {{"
            ),
            1,
        );
        const MARK: &str = "\n//# sourceMappingURL=data:application/json;base64,";
        let (code, mappings) = match code.rfind(MARK) {
            Some(at) => {
                let map = base64_decode(code[at + MARK.len()..].trim_end());
                (
                    code[..at].to_owned(),
                    map.and_then(|json| json_string_field(&json, "mappings")),
                )
            }
            None => (code, None),
        };
        Ok(Transpiled {
            code,
            mappings,
            ..Default::default()
        })
    }

    /// The bundler takes what an address holds for plain JavaScript, whatever its end says. So what it
    /// can't read is TypeScript or JSX, and it gets that without them.
    fn address_to_cjs(url: &str) -> Result<Transpiled, String> {
        use bunwasm_runtime::data_url;
        let source = data_url::text(url)?;
        let convert = |code: &str| entry_to_cjs(&data_url::javascript(code), url, code);
        convert(&source).or_else(|_| {
            let code = bunwasm_transpiler::transpile(&source, url, BunLoader::Tsx)?;
            convert(&code)
        })
    }

    /// Bun's real parser and printer (crates/bunwasm-transpiler).
    ///
    /// Plain JavaScript keeps its original text unless await hooks are needed.
    /// The same parse supplies its module kind and semantic import locations.
    pub struct BunTranspiler;

    impl Transpiler for BunTranspiler {
        fn public_transpile(
            &self,
            source: &[u8],
            options: &str,
            action: &str,
            loader: &str,
        ) -> Result<String, String> {
            bunwasm_transpiler::public_transpile(source, options, action, loader)
        }

        fn prepare_source(&self, source: &str, goal: &str) -> Result<String, String> {
            Ok(bunwasm_transpiler::prepare::prepare(source, goal).to_string())
        }

        fn prepare_function(
            &self,
            args: &[String],
            kind: &str,
            hooks: bool,
        ) -> Result<String, String> {
            let values = bunwasm_transpiler::prepare::function(args, kind, hooks);
            Ok(format!(
                "[{}]",
                values
                    .into_iter()
                    .map(|value| value.to_string())
                    .collect::<Vec<_>>()
                    .join(",")
            ))
        }

        fn hooks_version(&self) -> u32 {
            bunwasm_transpiler::HOOKS_VERSION
        }

        fn parse_data(
            &self,
            source: &[u8],
            format: &str,
        ) -> Result<String, bunwasm_runtime::NativeError> {
            use bunwasm_runtime::NativeError;
            use bunwasm_transpiler::data::Error;
            bunwasm_transpiler::data::parse(source, format).map_err(|e| match e {
                Error::Syntax(message) => NativeError::syntax_error(message),
                Error::Range(message) => NativeError::range_error(message),
            })
        }

        fn parse_npmrc_cache_dir(&self, path: &std::path::Path) -> Option<std::path::PathBuf> {
            bunwasm_transpiler::parse_npmrc_cache_dir(path)
        }

        fn fingerprint_npmrc(&self, paths: &[&std::path::Path]) -> Vec<u8> {
            bunwasm_transpiler::fingerprint_npmrc(paths)
        }

        fn is_dependency_dist_tag(&self, range: &str) -> bool {
            bunwasm_transpiler::is_dependency_dist_tag(range)
        }

        fn transpile(&self, source: &str, path: &str, loader: Loader) -> Result<String, String> {
            self.transpile_with_map(source, path, loader)
                .map(|out| out.code)
        }

        fn transpile_with_map(
            &self,
            source: &str,
            path: &str,
            loader: Loader,
        ) -> Result<Transpiled, String> {
            let loader = compiler_loader(loader);
            let preserve_source = preserve_source(source, loader);
            // These extensions decide the format before parser classification in
            // State::detect_format, so unchanged JS only needs semantic imports.
            if preserve_source && (path.ends_with(".mjs") || path.ends_with(".cjs")) {
                use bunwasm_runtime::transpiler::ModuleKind;
                return Ok(Transpiled {
                    code: source.to_owned(),
                    mappings: None,
                    imports: self.module_imports(source, path)?,
                    module_kind: Some(if path.ends_with(".mjs") {
                        ModuleKind::Esm
                    } else {
                        ModuleKind::CommonJs
                    }),
                });
            }
            let out = bunwasm_transpiler::with_await_hooks(true, || {
                bunwasm_transpiler::transpile_with_source_map(source, path, loader, preserve_source)
            })?;
            Ok(runtime_output(out))
        }

        fn prepare_module(
            &self,
            source: &str,
            path: &str,
            loader: Loader,
            intern: &mut bunwasm_runtime::import_requests::InternImport<'_>,
        ) -> Result<Transpiled, RecordError> {
            use bunwasm_runtime::import_requests::ImportRequest;
            let loader = compiler_loader(loader);
            let out = bunwasm_transpiler::with_await_hooks(true, || {
                bunwasm_transpiler::prepare_module(
                    source,
                    path,
                    loader,
                    preserve_source(source, loader),
                    false,
                    &mut |specifier, loader| {
                        intern(ImportRequest {
                            specifier,
                            mode: requested_mode(loader),
                        })
                        .as_str()
                        .to_owned()
                    },
                )
            })
            .map_err(compile_failure)?;
            Ok(runtime_output(out))
        }

        fn use_module_records(&self) {
            bunwasm_transpiler::use_module_records();
        }

        fn register(&self, source: &str, path: &str) -> Result<Transpiled, RecordError> {
            record(bunwasm_transpiler::register(source, path, BunLoader::Js))
        }

        fn register_module(
            &self,
            source: &str,
            path: &str,
            loader: Loader,
        ) -> Result<Transpiled, RecordError> {
            record(bunwasm_transpiler::register_module(
                source,
                path,
                compiler_loader(loader),
            ))
        }

        fn module_imports(
            &self,
            source: &str,
            path: &str,
        ) -> Result<Vec<bunwasm_runtime::transpiler::ModuleImport>, String> {
            bunwasm_transpiler::module_imports(source, path).map(runtime_imports)
        }

        /// An ES module as CommonJS, by Bun's bundler.
        fn esm_to_cjs(&self, path: &str) -> Result<Transpiled, String> {
            use bunwasm_runtime::data_url;
            if data_url::is_data_url(path) {
                return address_to_cjs(path);
            }
            let source = std::fs::read_to_string(path).map_err(|error| error.to_string())?;
            entry_to_cjs(path, path, &source)
        }

        fn build(
            &self,
            request: &bunwasm_runtime::BuildRequest,
        ) -> Result<bunwasm_runtime::BuildResult, String> {
            build(request)
        }

        fn dev_server_open(&self, path: &str) -> Result<bunwasm_runtime::DevServerResult, String> {
            bunwasm_build::dev_server::open(path).map(dev_server_result)
        }

        fn dev_server_rebuild(
            &self,
            id: u32,
            changed: &[String],
        ) -> Result<bunwasm_runtime::DevServerResult, String> {
            bunwasm_build::dev_server::rebuild(id, changed).map(dev_server_result)
        }

        fn dev_server_close(&self, id: u32) {
            bunwasm_build::dev_server::close(id);
        }

        fn color(
            &self,
            input: bunwasm_runtime::ColorInput<'_>,
            format: &str,
        ) -> Result<bunwasm_runtime::ColorValue, String> {
            use bunwasm_build::color::{ColorInput, ColorOutput, color};
            use bunwasm_runtime::ColorValue;
            let input = match input {
                bunwasm_runtime::ColorInput::Css(text) => ColorInput::Css(text),
                bunwasm_runtime::ColorInput::Rgba(rgba) => ColorInput::Rgba(rgba),
            };
            Ok(match color(input, format)? {
                ColorOutput::Null => ColorValue::Null,
                ColorOutput::Text(text) => ColorValue::Text(text),
                ColorOutput::Number(number) => ColorValue::Number(number),
                ColorOutput::Array(items) => ColorValue::Array(items),
                ColorOutput::Object(fields) => ColorValue::Object(fields),
            })
        }

        fn markdown(
            &self,
            request: &bunwasm_runtime::MarkdownRequest<'_>,
        ) -> Result<Vec<u8>, String> {
            if !request.ansi {
                return bunwasm_build::markdown::html(request.text, &request.flags);
            }
            let options = bunwasm_build::markdown::AnsiOptions {
                colors: request.colors,
                hyperlinks: request.hyperlinks,
                kitty_graphics: request.kitty_graphics,
                light: request.light,
                columns: request.columns,
            };
            bunwasm_build::markdown::ansi(request.text, &options)
        }
    }

    fn dev_server_result(
        output: bunwasm_build::dev_server::Output,
    ) -> bunwasm_runtime::DevServerResult {
        bunwasm_runtime::DevServerResult {
            id: output.id,
            version: output.version,
            html: output.html,
            files: output
                .files
                .into_iter()
                .map(|file| bunwasm_runtime::DevServerFile {
                    path: file.path,
                    contents: file.contents,
                    mime: file.mime,
                })
                .collect(),
            watch: output.watch,
            update: output.update,
            errors: output.errors,
            logs: output.logs,
        }
    }

    /// `Bun.build`: the options map onto `bun build`'s flags. Without an
    /// `outdir` nothing is written: the outputs only come back in memory,
    /// named `./<name>.js` like native Bun's.
    pub(super) fn build(
        request: &bunwasm_runtime::BuildRequest,
    ) -> Result<bunwasm_runtime::BuildResult, String> {
        use bunwasm_build::{BuildArgs, Format, OutputKind, Packages, SourceMap, Target};
        use bunwasm_runtime::{BuildArtifact, BuildResult};
        let bad = |what: &str, value: &str| format!("Bun.build: invalid {what} \"{value}\"");
        let target = match request.target.as_deref() {
            None => None,
            Some("browser") => Some(Target::Browser),
            Some("bun") => Some(Target::Bun),
            Some("node") => Some(Target::Node),
            Some(other) => return Err(bad("target", other)),
        };
        let format = match request.format.as_deref() {
            None | Some("esm") => Format::Esm,
            Some("cjs") => Format::Cjs,
            Some("iife") => Format::Iife,
            Some(other) => return Err(bad("format", other)),
        };
        let sourcemap = match request.sourcemap.as_deref() {
            None | Some("none") => SourceMap::None,
            Some("inline") => SourceMap::Inline,
            Some("linked") => SourceMap::Linked,
            Some("external") => SourceMap::External,
            Some(other) => return Err(bad("sourcemap", other)),
        };
        let packages = match request.packages.as_deref() {
            None => None,
            Some("bundle") => Some(Packages::Bundle),
            Some("external") => Some(Packages::External),
            Some(other) => return Err(bad("packages", other)),
        };
        let args = BuildArgs {
            entry_points: request.entrypoints.clone(),
            outdir: request.outdir.clone(),
            root: request.root.clone(),
            target,
            format,
            minify_syntax: request.minify_syntax,
            minify_whitespace: request.minify_whitespace,
            minify_identifiers: request.minify_identifiers,
            sourcemap,
            splitting: request.splitting,
            external: request.external.clone(),
            packages,
            define: request.define.clone(),
            conditions: request.conditions.clone(),
            public_path: request.public_path.clone(),
            banner: request.banner.clone(),
            footer: request.footer.clone(),
            entry_naming: request.entry_naming.clone(),
            chunk_naming: request.chunk_naming.clone(),
            asset_naming: request.asset_naming.clone(),
            react_fast_refresh: request.react_fast_refresh,
            write: request.outdir.is_some(),
            ..BuildArgs::default()
        };
        // The output is for whatever `target` says, never for the host engine.
        let out = bunwasm_transpiler::with_await_hooks(false, || bunwasm_build::build(&args))
            .map_err(|log| log.trim_end().to_owned())?;
        let mut outputs = Vec::new();
        if let Some(bytes) = out.stdout {
            let entry = request
                .entrypoints
                .first()
                .map(String::as_str)
                .unwrap_or("out");
            let base = entry.rsplit('/').next().unwrap_or(entry);
            let stem = base.rsplit_once('.').map_or(base, |(stem, _)| stem);
            outputs.push(BuildArtifact {
                path: format!("./{stem}.js"),
                kind: "entry-point",
                contents: bytes,
            });
        }
        for file in out.files {
            let kind = match file.kind {
                OutputKind::EntryPoint => "entry-point",
                OutputKind::Chunk => "chunk",
                OutputKind::Asset => "asset",
                OutputKind::SourceMap => "sourcemap",
                OutputKind::Metafile => "metafile",
                OutputKind::Other => "asset",
            };
            let relative = file.path.trim_start_matches("./");
            let (path, contents) = match &request.outdir {
                // The bundler wrote the file itself and kept no copy.
                Some(dir) => {
                    let path = format!("{}/{relative}", dir.trim_end_matches('/'));
                    let contents = if file.contents.is_empty() {
                        std::fs::read(&path).unwrap_or_default()
                    } else {
                        file.contents
                    };
                    (path, contents)
                }
                None => (format!("./{relative}"), file.contents),
            };
            outputs.push(BuildArtifact {
                path,
                kind,
                contents,
            });
        }
        if let Some(err) = out.write_errors.first() {
            return Err(err.clone());
        }
        Ok(BuildResult {
            outputs,
            logs: out.log,
        })
    }

    fn base64_decode(text: &str) -> Option<String> {
        let mut out = Vec::with_capacity(text.len() * 3 / 4);
        let (mut acc, mut bits) = (0u32, 0u32);
        for c in text.bytes() {
            let v = match c {
                b'A'..=b'Z' => c - b'A',
                b'a'..=b'z' => c - b'a' + 26,
                b'0'..=b'9' => c - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                b'=' => break,
                _ => return None,
            };
            acc = (acc << 6) | u32::from(v);
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                out.push((acc >> bits) as u8);
                acc &= (1 << bits) - 1;
            }
        }
        String::from_utf8(out).ok()
    }

    /// The string value of `"key"` in a JSON object (source map fields have
    /// no nesting before `mappings`, and VLQ needs no unescaping).
    fn json_string_field(json: &str, key: &str) -> Option<String> {
        let at = json.find(&format!("\"{key}\""))? + key.len() + 2;
        let rest = json[at..]
            .trim_start()
            .strip_prefix(':')?
            .trim_start()
            .strip_prefix('"')?;
        Some(rest[..rest.find('"')?].to_owned())
    }
}

mod build_command;

fn build(args: Vec<String>) -> i32 {
    build_command::run(args)
}

mod tool_args;

enum Command {
    Run(Entry, Vec<String>, Vec<String>, Vec<String>, RunFlags),
    Build(Vec<String>),
    HandOver(Companion),
    X(Vec<String>),
    Init(Vec<String>),
    Exit(i32),
}

/// Commands that are programs of their own, because they are too large to be a part of this one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Companion {
    PackageManager,
    Tools,
}

impl Companion {
    fn path(self) -> &'static str {
        match self {
            Companion::PackageManager => "/usr/lib/bun/bun-pm",
            Companion::Tools => "/usr/lib/bun/bun-tools",
        }
    }

    /// Becomes this program, which reads the same arguments again and finds Bun's own path as its
    /// `argv[0]`. Comes back with the status to exit with when that fails.
    fn take_over(self, mut argv: Vec<String>) -> i32 {
        let path = self.path();
        if let (Some(name), Ok(bun)) = (argv.first_mut(), bunwasm_process::executable()) {
            *name = bun;
        }
        let error = std::io::Error::from_raw_os_error(bunwasm_process::exec(path, &argv));
        eprintln!(
            "error: this command is a program of its own, and {path} does not start: {error}"
        );
        1
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct RunFlags {
    mode: RunMode,
    experimental_stream_iter: bool,
}

impl RunFlags {
    /// For a program of ours, which has no file that somebody edits.
    fn unwatched(self) -> RunFlags {
        match self.mode {
            RunMode::Watch => RunFlags {
                mode: RunMode::Once,
                ..self
            },
            RunMode::Once | RunMode::Hot => self,
        }
    }
}

/// `bun exec <script>`: the script runs in the system shell (bash-web), as package scripts do.
const EXEC: &str = "const shell = Bun.which(\"bash\") ?? Bun.which(\"sh\") ?? \"/bin/sh\";\n\
    const child = Bun.spawn([shell, \"-c\", process.argv[1]], { stdio: [\"inherit\", \"inherit\", \"inherit\"] });\n\
    process.exitCode = await child.exited;";

/// `bun repl`: Bun's banner, then node:repl (Bun's REPL transform) until .exit or Ctrl+D.
const REPL: &str = "if (process.stdin.isTTY) process.stdout.write(`Welcome to Bun v${Bun.version}\\r\\nType .help for more info.\\r\\n\\r\\n`);\n\
    const repl = (await import(\"node:repl\")).start();\n\
    await new Promise(resolve => repl.on(\"exit\", resolve));\n\
    process.exit(0);";

const CREATE_HELP: &str = "Usage:
  bun create <template> [...flags] dest

Templates:
  • NPM: Runs bunx create-<template> with given arguments

Learn more: https://bun.com/docs/cli/bun-create
";

/// Bun's BunxCommand::add_create_prefix: `vite` -> `create-vite`, `@scope/x` -> `@scope/create-x`,
/// `@scope` -> `@scope/create`.
fn create_package(template: &str) -> String {
    let Some(scoped) = template.strip_prefix('@') else {
        return format!("create-{template}");
    };
    if let Some(slash) = scoped.find('/') {
        return format!("@{}/create-{}", &scoped[..slash], &scoped[slash + 1..]);
    }
    match scoped.find('@') {
        Some(version) => format!("@{}/create{}", &scoped[..version], &scoped[version..]),
        None => format!("{template}/create"),
    }
}

/// `bun create <template> ...`: npm templates run `bun x create-<template>`, as in Bun.
fn create_command(args: Vec<String>) -> Command {
    let Some(index) = args
        .iter()
        .position(|arg| !arg.trim().is_empty() && !arg.starts_with("--"))
    else {
        print!("{CREATE_HELP}");
        return Command::Exit(0);
    };
    let template = args[index].trim();
    if args[..=index]
        .iter()
        .any(|arg| arg == "--help" || arg == "-h")
    {
        print!("{CREATE_HELP}");
        return Command::Exit(0);
    }
    if template == "react" || template == "next" {
        let tool = if template == "react" {
            "vite"
        } else {
            "next-app"
        };
        eprintln!("error: the \"{template}\" template is not available; run bun create {tool}");
        return Command::Exit(1);
    }
    if template.contains('/') && !template.starts_with('@')
        || template.ends_with(".jsx")
        || template.ends_with(".tsx")
    {
        eprintln!(
            "error: bun create supports npm create-<template> packages in bun-wasm; {template} is not one"
        );
        return Command::Exit(1);
    }
    let bun = args[..index].iter().any(|arg| arg == "--bun");
    let x_args = if bun {
        vec!["--bun".to_owned()]
    } else {
        Vec::new()
    };
    Command::X(
        x_args
            .into_iter()
            .chain([create_package(template)])
            .chain(args[index + 1..].iter().cloned())
            .collect(),
    )
}

fn usage_error(message: &str) -> Command {
    eprintln!("error: {message}\n");
    eprint!("{HELP}");
    Command::Exit(1)
}

fn parse(args: Vec<String>, executable: &str) -> Command {
    if tool_args::is_node(executable) {
        return node_command(args);
    }
    if tool_args::before_command(&args).is_some() {
        return Command::HandOver(Companion::Tools);
    }
    if tool_args::is_pm_command(&args) {
        return Command::HandOver(Companion::PackageManager);
    }
    parse_command(args, false)
}

fn run_command(
    entry: Entry,
    args: Vec<String>,
    conditions: Vec<String>,
    exec_argv: Vec<String>,
    flags: RunFlags,
) -> Command {
    if flags.mode == RunMode::Hot && !matches!(&entry, Entry::File(path) if path != "-") {
        return usage_error("--hot supports only file-based ESM server entries");
    }
    Command::Run(entry, args, conditions, exec_argv, flags)
}

fn node_command(args: Vec<String>) -> Command {
    match parse_command(args, true) {
        Command::Run(Entry::File(file), args, conditions, exec_argv, flags) => {
            // Node operands are files even when their names match Bun commands or package scripts.
            let path = starting_folder(&exec_argv).join(file);
            Command::Run(
                Entry::File(path.to_string_lossy().into_owned()),
                args,
                conditions,
                exec_argv,
                flags,
            )
        }
        command => command,
    }
}

/// Where the program will run: the process goes there only after all options are read.
fn starting_folder(exec_argv: &[String]) -> std::path::PathBuf {
    let here = std::env::current_dir().unwrap_or_default();
    here.join(tool_args::folder(&tool_args::options(exec_argv)).unwrap_or_default())
}

fn direct_file(file: &str, exec_argv: &[String]) -> String {
    let path = starting_folder(exec_argv).join(file);
    if !path.is_file() {
        return file.to_owned();
    }
    path.to_string_lossy().into_owned()
}

fn take_eval_code(
    is_print: bool,
    inline: Option<&str>,
    rest: &mut std::vec::IntoIter<String>,
) -> Result<String, &'static str> {
    if let Some(text) = inline {
        return Ok(text.to_owned());
    }
    rest.next().ok_or(if is_print {
        "--print requires code"
    } else {
        "--eval requires code"
    })
}

fn eval_command(
    is_print: bool,
    code: String,
    args: Vec<String>,
    conditions: Vec<String>,
    exec_argv: Vec<String>,
    flags: RunFlags,
) -> Command {
    if is_print {
        let wrapped = format!(
            "const __bunwasm_print = await (0, eval)({code:?}); \
             console.log(typeof __bunwasm_print === 'string' ? __bunwasm_print : Bun.inspect(__bunwasm_print));"
        );
        return run_command(
            Entry::Eval(wrapped),
            Vec::new(),
            conditions,
            exec_argv,
            flags,
        );
    }
    run_command(Entry::Eval(code), args, conditions, exec_argv, flags)
}

fn has_entry_operand(args: &[String]) -> bool {
    let mut at = 0;
    while let Some(arg) = args.get(at) {
        let s = arg.as_str();
        if s == "--" {
            return args.get(at + 1).is_some();
        }
        if s == "-" || !s.starts_with('-') {
            return true;
        }
        at += 1 + usize::from(tool_args::takes_value(s));
    }
    false
}

fn resolve_eval_or_print_arg(
    arg: String,
    spec: (bool, Option<&str>),
    after_run: bool,
    rest: &mut std::vec::IntoIter<String>,
    exec_argv: &mut Vec<String>,
) -> Option<Result<(bool, String), String>> {
    let (is_print, inline) = spec;
    let skip_count = usize::from(inline.is_none());
    let remaining = rest.as_slice().get(skip_count..).unwrap_or_default();
    if after_run && has_entry_operand(remaining) {
        if inline.is_some() {
            exec_argv.push(arg);
            return None;
        }
        let Some(v) = rest.next() else {
            return Some(Err(format!("{arg} requires a value")));
        };
        exec_argv.push(arg);
        exec_argv.push(v);
        return None;
    }
    match take_eval_code(is_print, inline, rest) {
        Ok(code) => Some(Ok((is_print, code))),
        Err(message) => Some(Err(message.to_owned())),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum InfoFlag {
    Revision,
    Version,
    Help,
}

fn run_info_flag(flag: InfoFlag) -> Command {
    match flag {
        InfoFlag::Help => print!("{HELP}"),
        InfoFlag::Version => println!("{}", bunwasm_runtime::BUN_VERSION),
        InfoFlag::Revision => {
            let short =
                &bunwasm_runtime::BUN_REVISION[..bunwasm_runtime::BUN_REVISION.len().min(9)];
            println!("{}+{short}", bunwasm_runtime::BUN_VERSION);
        }
    }
    Command::Exit(0)
}

/// `bun x --version` asks for Bun's. With a package, the flag is for `bun x` or for the package.
fn x_command(args: Vec<String>) -> Command {
    let names_nothing = args.iter().all(|arg| arg.starts_with('-'));
    let info = trailing_info_flag(&args).filter(|_| names_nothing);
    info.map_or_else(|| Command::X(args), run_info_flag)
}

fn trailing_info_flag(args: &[String]) -> Option<InfoFlag> {
    let mut found: Option<InfoFlag> = None;
    let mut at = 0;
    while let Some(arg) = args.get(at) {
        let s = arg.as_str();
        if s == "--" || s == "-" || !s.starts_with('-') {
            break;
        }
        if matches!(s, "-h" | "--help") {
            return Some(InfoFlag::Help);
        }
        if matches!(s, "-v" | "--version") {
            found = Some(InfoFlag::Version);
            at += 1;
            continue;
        }
        if s == "--revision" {
            found.get_or_insert(InfoFlag::Revision);
            at += 1;
            continue;
        }
        if let Some(ch) = tool_args::short_version_or_help(s) {
            if ch == b'h' {
                return Some(InfoFlag::Help);
            }
            found = Some(InfoFlag::Version);
        }
        at += 1 + usize::from(tool_args::takes_value(s));
    }
    found
}

fn resolve_info_flag(initial: InfoFlag, flag: &str, rest: &[String]) -> InfoFlag {
    if initial == InfoFlag::Help {
        return InfoFlag::Help;
    }
    let after_value = rest
        .get(usize::from(tool_args::takes_value(flag))..)
        .unwrap_or_default();
    trailing_info_flag(after_value).map_or(initial, |later| initial.max(later))
}

fn parse_command(args: Vec<String>, run_file: bool) -> Command {
    parse_command_with_flags(
        args,
        run_file,
        false,
        Vec::new(),
        Vec::new(),
        RunFlags::default(),
    )
}

fn parse_command_with_flags(
    args: Vec<String>,
    run_file: bool,
    after_run: bool,
    conditions: Vec<String>,
    exec_argv: Vec<String>,
    flags: RunFlags,
) -> Command {
    let mut rest = args.into_iter();
    let mut conditions = conditions;
    let mut exec_argv = exec_argv;
    let mut flags = flags;
    // `-e CODE` is an option among others: what the program gets begins after the last of them.
    let mut code: Option<(bool, String)> = None;
    while let Some(arg) = rest.next() {
        let is_last_option = arg == "--" || arg == "-" || !arg.starts_with('-');
        if let Some((is_print, code)) = code.take_if(|_| is_last_option) {
            let operand = Some(arg).filter(|arg| arg != "--");
            let args = operand.into_iter().chain(rest).collect();
            return eval_command(is_print, code, args, conditions, exec_argv, flags);
        }
        // `bun -` runs standard input, like `bun run -`; `bun - check` passes it `check`.
        if arg == "-" || run_file && !arg.starts_with('-') {
            return run_command(
                Entry::File(arg),
                rest.collect(),
                conditions,
                exec_argv,
                flags,
            );
        }
        let reader = if after_run {
            tool_args::Reader::Run
        } else {
            tool_args::Reader::Bun
        };
        // `node` has letters of its own.
        let is_bun = after_run || !run_file;
        let refusal = tool_args::refusal(reader, &arg, rest.as_slice());
        if let Some(message) = refusal.filter(|_| is_bun) {
            return usage_error(&message);
        }
        if arg == "--conditions" {
            let Some(value) = rest.next() else {
                return usage_error("--conditions requires a value");
            };
            conditions.push(value.clone());
            exec_argv.push(arg);
            exec_argv.push(value);
            continue;
        }
        if let Some(value) = arg.strip_prefix("--conditions=") {
            conditions.push(value.to_owned());
            exec_argv.push(arg);
            continue;
        }
        if flags.mode == RunMode::Hot
            && matches!(
                arg.as_str(),
                "build"
                    | "bun"
                    | "install"
                    | "i"
                    | "x"
                    | "bunx"
                    | "create"
                    | "init"
                    | "lint"
                    | "fmt"
                    | "check"
                    | "add"
                    | "a"
                    | "ci"
                    | "remove"
                    | "rm"
                    | "r"
                    | "uninstall"
                    | "pm"
                    | "update"
                    | "up"
                    | "c"
            )
        {
            return usage_error("--hot supports only file-based ESM server entries");
        }
        match arg.as_str() {
            "--hot" => {
                flags.mode = RunMode::Hot;
                exec_argv.push(arg);
                continue;
            }
            "--experimental-stream-iter" => {
                flags.experimental_stream_iter = true;
                exec_argv.push(arg);
                continue;
            }
            // As in Bun, `--hot` wins over `--watch`.
            tool_args::WATCH => {
                if flags.mode == RunMode::Once {
                    flags.mode = RunMode::Watch;
                }
                exec_argv.push(arg);
                continue;
            }
            "-v" | "--version" => {
                return run_info_flag(resolve_info_flag(
                    InfoFlag::Version,
                    arg.as_str(),
                    rest.as_slice(),
                ));
            }
            "--revision" => {
                return run_info_flag(resolve_info_flag(
                    InfoFlag::Revision,
                    arg.as_str(),
                    rest.as_slice(),
                ));
            }
            "-h" | "--help" | "help" => return run_info_flag(InfoFlag::Help),
            _ if let Some(ch) = tool_args::short_version_or_help(arg.as_str()) => {
                let initial = if ch == b'v' {
                    InfoFlag::Version
                } else {
                    InfoFlag::Help
                };
                return run_info_flag(resolve_info_flag(initial, arg.as_str(), rest.as_slice()));
            }
            _ if let Some((is_print, inline)) = tool_args::eval_or_print(arg.as_str()) => {
                let inline_owned = inline.map(str::to_owned);
                let found = resolve_eval_or_print_arg(
                    arg,
                    (is_print, inline_owned.as_deref()),
                    after_run,
                    &mut rest,
                    &mut exec_argv,
                );
                match found {
                    // As in Bun, `-p` wins over `-e`.
                    Some(Ok((false, _))) if matches!(code, Some((true, _))) => {}
                    Some(Ok(found)) => code = Some(found),
                    Some(Err(message)) => return usage_error(&message),
                    None => continue,
                }
                if let Some(info) = trailing_info_flag(rest.as_slice()) {
                    return run_info_flag(info);
                }
            }
            "lint" | "fmt" | "check" => return Command::HandOver(Companion::Tools),
            "test" => {
                let args = match tool_args::test_arguments(rest.as_slice()) {
                    Ok(args) => args,
                    Err(message) => return usage_error(&message),
                };
                let options = tool_args::test_options(&args);
                let is_watched = options.iter().any(|(name, _)| *name == tool_args::WATCH);
                if flags.mode == RunMode::Once && is_watched {
                    flags.mode = RunMode::Watch;
                }
                return run_command(Entry::Test(args), Vec::new(), conditions, exec_argv, flags);
            }
            // `bun --watch build` is `bun build --watch`.
            "build" | "bun" => {
                let watch = (flags.mode == RunMode::Watch).then(|| tool_args::WATCH.to_owned());
                return Command::Build(watch.into_iter().chain(rest).collect());
            }
            "install" | "i" | "ci" | "add" | "a" | "remove" | "rm" | "r" | "uninstall" | "pm"
            | "update" | "up" => return Command::HandOver(Companion::PackageManager),
            "x" | "bunx" => return x_command(rest.collect()),
            "create" | "c" => return create_command(rest.collect()),
            "init" => return Command::Init(rest.collect()),
            "repl" => {
                return run_command(
                    Entry::Eval(REPL.to_owned()),
                    rest.collect(),
                    conditions,
                    exec_argv,
                    flags.unwatched(),
                );
            }
            "exec" => {
                let Some(script) = rest.next() else {
                    return usage_error("bun exec needs a script to run");
                };
                return run_command(
                    Entry::Eval(EXEC.to_owned()),
                    vec![script],
                    conditions,
                    exec_argv,
                    flags.unwatched(),
                );
            }
            "upgrade" | "link" | "unlink" | "outdated" | "publish" | "patch" | "patch-commit"
            | "info" | "why" | "audit" | "completions" | "getcompletes" | "discord" | "dedupe"
            | "prune" | "deploy" | "cloud" | "config" | "use" | "auth" | "login" | "logout" => {
                eprintln!("error: bun {arg} is not supported in bun-wasm");
                return Command::Exit(1);
            }
            "run" => {
                return parse_command_with_flags(
                    rest.collect(),
                    true,
                    true,
                    conditions,
                    exec_argv,
                    flags,
                );
            }
            "--" => {
                let Some(file) = rest.next() else {
                    return usage_error("bun run needs a file to run");
                };
                return run_command(
                    Entry::File(file),
                    rest.collect(),
                    conditions,
                    exec_argv,
                    flags,
                );
            }
            // `--bun` changes nothing here, and Bun lists it in process.execArgv.
            "--bun" | "-b" => {
                exec_argv.push(arg);
                continue;
            }
            // Flags native Bun accepts that change nothing here.
            "--smol" | "--no-install" => continue,
            // Like native Bun, other runtime flags (Node's --enable-source-maps, --no-warnings, ...)
            // are accepted and kept in process.execArgv, so forked children receive them too.
            // `bun run --silent` reaches package scripts this way and hides their `$ command` lines.
            // A value in the next argument stays with its flag: `bun --title check x.ts` runs x.ts.
            flag if tool_args::takes_value(flag) => {
                exec_argv.push(arg);
                exec_argv.extend(rest.next());
            }
            flag if flag.starts_with('-') => exec_argv.push(flag.to_owned()),
            file => {
                return run_command(
                    Entry::File(direct_file(file, &exec_argv)),
                    rest.collect(),
                    conditions,
                    exec_argv,
                    flags,
                );
            }
        }
    }
    if let Some((is_print, code)) = code {
        return eval_command(is_print, code, Vec::new(), conditions, exec_argv, flags);
    }
    if run_file {
        return usage_error("bun run needs a file to run");
    }
    print!("{HELP}");
    Command::Exit(0)
}

// Referenced so the linker keeps the host-engine exports (docs/engine-browser.md).
#[used]
static KEEP_HOST_ENGINE: [extern "C" fn() -> i32; 2] = [
    bunwasm_runtime::engine_host::bunwasm_ready,
    bunwasm_runtime::engine_host::bunwasm_describe,
];
#[used]
static KEEP_HOST_CALL: (
    extern "C" fn(u32) -> *mut u8,
    unsafe extern "C" fn(u32, *mut u8, u32) -> i32,
    extern "C" fn() -> *const u8,
    extern "C" fn() -> u32,
) = (
    bunwasm_runtime::engine_host::bunwasm_alloc,
    bunwasm_runtime::engine_host::bunwasm_call,
    bunwasm_runtime::engine_host::bunwasm_result_ptr,
    bunwasm_runtime::engine_host::bunwasm_result_len,
);

/// Next.js reports its use to its makers unless told not to. A page's visitors haven't been asked, so
/// it stays off until the environment says otherwise.
#[cfg(target_os = "wasi")]
fn leave_telemetry_off() {
    const NEXT_TELEMETRY: &str = "NEXT_TELEMETRY_DISABLED";
    if std::env::var_os(NEXT_TELEMETRY).is_some() {
        return;
    }
    // SAFETY: `main` calls this before the program has a second thread.
    unsafe { std::env::set_var(NEXT_TELEMETRY, "1") };
}

/// How `--watch` starts the program again.
fn watch_options(given: &[tool_args::Given]) -> WatchOptions {
    let mut options = WatchOptions::default();
    for (name, value) in given {
        match *name {
            tool_args::NO_CLEAR_SCREEN => options.keeps_screen = true,
            tool_args::WATCH_KILL_SIGNAL => options.kill_signal = value.map(str::to_owned),
            _ => {}
        }
    }
    options
}

/// The options that the runtime acts on. They may also be among those of `bun test`.
fn given_options<'a>(exec_argv: &'a [String], entry: &'a Entry) -> Vec<tool_args::Given<'a>> {
    let mut given = tool_args::options(exec_argv);
    if let Entry::Test(args) = entry {
        given.extend(tool_args::test_options(args));
    }
    given
}

fn main() {
    // Sets the parser's stack limit and keeps Bun's C/POSIX shims linked.
    #[cfg(target_os = "wasi")]
    bunwasm_glue::init();
    #[cfg(target_os = "wasi")]
    leave_telemetry_off();

    let given: Vec<String> = std::env::args().collect();
    let mut argv = given.iter().cloned();
    let executable = argv.next().unwrap_or_default();
    // Like Bun, BUN_OPTIONS arguments come right after argv[0], before what was typed.
    let argv: Vec<String> = std::env::var("BUN_OPTIONS")
        .map(|options| tool_args::bun_options(&options))
        .unwrap_or_default()
        .into_iter()
        .chain(argv)
        .collect();
    let args = if executable
        .rsplit('/')
        .next()
        .unwrap_or("")
        .trim_end_matches(".wasm")
        == "bunx"
    {
        std::iter::once("x".to_owned()).chain(argv).collect()
    } else {
        argv
    };
    let command = parse(args, &executable);
    let (entry, args, conditions, exec_argv, flags) = match command {
        Command::Exit(code) => std::process::exit(code),
        Command::HandOver(companion) => std::process::exit(companion.take_over(given)),
        Command::Build(args) => std::process::exit(build(args)),
        Command::Init(args) => {
            std::process::exit(bunwasm_runtime::init::run(args, transpiler().as_ref()))
        }
        Command::X(args) => match bunwasm_runtime::bunx::prepare_x(args, transpiler().as_ref()) {
            Ok((file, args)) => (
                Entry::File(file),
                args,
                Vec::new(),
                Vec::new(),
                RunFlags::default(),
            ),
            Err(error) => {
                eprintln!("error: {error}");
                std::process::exit(1);
            }
        },
        Command::Run(entry, args, conditions, exec_argv, flags) => {
            (entry, args, conditions, exec_argv, flags)
        }
    };
    let is_worker = bunwasm_runtime::is_worker();
    // The program that made this worker starts it anew.
    let flags = if is_worker { flags.unwatched() } else { flags };
    let given = given_options(&exec_argv, &entry);
    let watch = watch_options(&given);
    // `BUN_OPTIONS` is for the program. It is in the folder already and has its preloads when it makes a
    // worker, which gets neither.
    let (folder, preloads) = if is_worker {
        (None, Vec::new())
    } else {
        let folder = tool_args::folder(&given).map(str::to_owned);
        (folder, tool_args::preloads(&given))
    };
    let code = bunwasm_runtime::run(Options {
        entry,
        args,
        conditions,
        exec_argv,
        experimental_stream_iter: flags.experimental_stream_iter,
        transpiler: transpiler(),
        mode: flags.mode,
        watch,
        folder,
        preloads,
    });
    // The host engine runs the program after `_start` returns.
    if code == 0 && bunwasm_runtime::host_engine_ready() {
        return;
    }
    bunwasm_runtime::bunx::release_active_lease();
    std::process::exit(code);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bun_options_split_like_bun() {
        let cases: [(&str, &[&str]); 6] = [
            ("--disable-warning=DEP2", &["--disable-warning=DEP2"]),
            ("  --a --b=c  bare ", &["--a", "--b=c", "bare"]),
            ("--flag value", &["--flag", "value"]),
            (
                "--title \"two words\" --x='y z'",
                &["--title \"two words\"", "--x='y z'"],
            ),
            (
                "'single quoted' \"double\\\" quote\" a\\ b",
                &["single quoted", "double\" quote", "a b"],
            ),
            ("", &[]),
        ];
        for (env, expected) in cases {
            assert_eq!(tool_args::bun_options(env), expected, "{env:?}");
        }
    }

    #[test]
    fn bun_x_answers_questions_about_bun_only_without_a_package() {
        for flag in ["--version", "-v", "--revision", "--help"] {
            let command = parse_command(vec!["x".into(), flag.into()], false);
            assert!(matches!(command, Command::Exit(0)), "{flag}");
        }
        let command = parse_command(vec!["x".into(), "tool".into(), "--version".into()], false);
        assert!(matches!(command, Command::X(args) if args == ["tool", "--version"]));
    }

    #[test]
    fn conditions_reach_every_runtime_entry_mode() {
        for mode in ["-e", "-p", "--eval", "--print", "test", "entry.ts"] {
            let command = parse_command(
                vec![
                    "--conditions=custom".into(),
                    mode.into(),
                    "require('p')".into(),
                ],
                false,
            );
            let Command::Run(_, _, conditions, exec_argv, _) = command else {
                panic!("{mode} discarded runtime flags");
            };
            assert_eq!(conditions, ["custom"], "{mode}");
            assert_eq!(exec_argv, ["--conditions=custom"], "{mode}");
        }
    }

    #[test]
    fn conditions_parse_in_order_and_preserve_exec_argv_shape() {
        let command = parse_command(
            vec![
                "run".into(),
                "--conditions".into(),
                "first".into(),
                "--conditions=second".into(),
                "entry.ts".into(),
                "arg".into(),
            ],
            false,
        );
        let Command::Run(Entry::File(entry), args, conditions, exec_argv, _) = command else {
            panic!("expected a file command");
        };
        assert_eq!(entry, "entry.ts");
        assert_eq!(args, ["arg"]);
        assert_eq!(conditions, ["first", "second"]);
        assert_eq!(exec_argv, ["--conditions", "first", "--conditions=second"]);
    }

    #[test]
    fn conditions_work_for_node_file_operands() {
        let command = node_command(vec!["--conditions=vitest".into(), "entry.ts".into()]);
        let Command::Run(Entry::File(entry), _, conditions, exec_argv, _) = command else {
            panic!("expected a node file command");
        };
        assert!(entry.ends_with("/entry.ts"));
        assert_eq!(conditions, ["vitest"]);
        assert_eq!(exec_argv, ["--conditions=vitest"]);
    }

    #[test]
    fn experimental_stream_iter_only_enables_for_real_option() {
        let Command::Run(_, _, _, _, enabled) = parse_command(
            vec!["--experimental-stream-iter".into(), "entry.ts".into()],
            false,
        ) else {
            panic!("expected run");
        };
        assert!(enabled.experimental_stream_iter);

        let Command::Run(_, _, conditions, _, as_condition_value) = parse_command(
            vec![
                "--conditions".into(),
                "--experimental-stream-iter".into(),
                "-e".into(),
                "0".into(),
            ],
            false,
        ) else {
            panic!("expected run");
        };
        assert_eq!(conditions, ["--experimental-stream-iter"]);
        assert!(!as_condition_value.experimental_stream_iter);

        let Command::Run(_, script_args, _, _, as_script_arg) = parse_command(
            vec!["entry.ts".into(), "--experimental-stream-iter".into()],
            false,
        ) else {
            panic!("expected run");
        };
        assert_eq!(script_args, ["--experimental-stream-iter"]);
        assert!(!as_script_arg.experimental_stream_iter);
    }

    #[test]
    fn eval_and_print_honor_trailing_help_and_version_before_positionals() {
        let trailing_cases: [(&[&str], Option<InfoFlag>); 14] = [
            (&["-h", "check"], Some(InfoFlag::Help)),
            (&["-v"], Some(InfoFlag::Version)),
            (&["--revision"], Some(InfoFlag::Revision)),
            (&["--revision", "-v"], Some(InfoFlag::Version)),
            (&["--conditions", "custom", "-h"], Some(InfoFlag::Help)),
            (&["-bvh"], Some(InfoFlag::Help)),
            (&["--eval", "-h"], None),
            (&["--print", "-h"], None),
            (&["--eval=2+2", "-h"], Some(InfoFlag::Help)),
            (&["-vp", "-h"], Some(InfoFlag::Version)),
            (&["-vp", "2+2", "-h"], Some(InfoFlag::Help)),
            (&["-ve", "-h"], Some(InfoFlag::Version)),
            (&["-bvp2+2", "-h"], Some(InfoFlag::Help)),
            (&["--", "-h"], None),
        ];
        for (argv, expected) in trailing_cases {
            let args: Vec<String> = argv.iter().map(|s| (*s).to_owned()).collect();
            assert_eq!(trailing_info_flag(&args), expected, "{argv:?}");
        }
        assert_eq!(
            resolve_info_flag(InfoFlag::Version, "-vp", &["-h".into()]),
            InfoFlag::Version
        );
        assert_eq!(
            resolve_info_flag(InfoFlag::Version, "-vp", &["2+2".into(), "-h".into()]),
            InfoFlag::Help
        );
        assert_eq!(
            resolve_info_flag(InfoFlag::Version, "-v", &["--eval".into(), "-h".into()]),
            InfoFlag::Version
        );
        assert_eq!(
            resolve_info_flag(
                InfoFlag::Version,
                "-v",
                &["--eval".into(), "2+2".into(), "-h".into()]
            ),
            InfoFlag::Help
        );
        let eval_cases: [&[&str]; 5] = [
            &["-pa", "--", "-h"],
            &["-p1+1", "lint", "--help"],
            &["-p", "-h"],
            &["-p1+1", "--eval", "-h"],
            &["-e", "1+1", "--conditions", "-h"],
        ];
        for argv in eval_cases {
            let args: Vec<String> = argv.iter().map(|s| (*s).to_owned()).collect();
            let Command::Run(Entry::Eval(_), ..) = parse_command(args, false) else {
                panic!("expected Entry::Eval for {argv:?}");
            };
        }
    }
}
