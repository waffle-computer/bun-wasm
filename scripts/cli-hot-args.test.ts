import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The test compiles the parser with rustc. The limit only catches a hang.
setDefaultTimeout(120_000);
const scratch = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "bun-wasm-hot-args-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const source = readFileSync(new URL("../crates/bunwasm-cli/src/main.rs", import.meta.url), "utf8");
const parser = source.slice(source.indexOf("enum Command {"), source.indexOf("// Referenced so the linker"));
const watchOptions = source.slice(source.indexOf("/// How `--watch` starts"), source.indexOf("fn main() {"));
const tool = readFileSync(new URL("../crates/bunwasm-cli/src/tool_args.rs", import.meta.url), "utf8");
const file = join(scratch, "args.rs");
writeFileSync(file, `#![allow(dead_code)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)] enum RunMode { #[default] Once, Hot, Watch }
#[derive(Default)] struct WatchOptions { keeps_screen: bool, kill_signal: Option<String> }
enum Entry { File(String), Eval(String), Test(Vec<String>) }
mod bunwasm_runtime { pub const BUN_VERSION: &str = "test"; pub const BUN_REVISION: &str = "test"; }
mod bunwasm_process { pub fn executable() -> Result<String, i32> { Err(0) } pub fn exec(_: &str, _: &[String]) -> i32 { 0 } }
const HELP: &str = "help";
mod tool_args { ${tool} }
${parser.replace("mod tool_args;", "")}
${watchOptions}
fn hot_forms() {
    for argv in [vec!["--hot", "run", "entry.ts"], vec!["run", "--hot", "entry.ts"], vec!["--hot", "entry.ts"], vec!["--hot", "--hot", "entry.ts"]] {
        let expected: Vec<_> = argv.iter().filter(|arg| **arg == "--hot").map(|arg| arg.to_string()).collect();
        let Command::Run(Entry::File(_), _, _, flags, run_flags) = parse_command(argv.into_iter().map(String::from).collect(), false) else { panic!("not file"); };
        assert_eq!(run_flags.mode, RunMode::Hot); assert!(!run_flags.experimental_stream_iter); assert_eq!(flags, expected);
    }
}
fn operands_and_conditions() {
    let Command::Run(_, args, conditions, flags, run_flags) = parse_command(vec!["run", "--conditions", "custom", "--hot", "--", "entry.ts", "--hot"].into_iter().map(String::from).collect(), false) else { panic!(); };
    assert_eq!(run_flags.mode, RunMode::Hot); assert_eq!(args, ["--hot"]); assert_eq!(conditions, ["custom"]); assert_eq!(flags, ["--conditions", "custom", "--hot"]);
    let Command::Run(_, args, _, flags, run_flags) = parse_command(vec!["run", "entry.ts", "--hot"].into_iter().map(String::from).collect(), false) else { panic!(); };
    assert_eq!(run_flags.mode, RunMode::Once); assert_eq!(args, ["--hot"]); assert!(flags.is_empty());
    let Command::Run(_, _, conditions, _, run_flags) = parse_command(vec!["--conditions", "--hot", "entry.ts"].into_iter().map(String::from).collect(), false) else { panic!(); };
    assert_eq!(run_flags.mode, RunMode::Once); assert_eq!(conditions, ["--hot"]);
    let Command::Run(_, _, _, _, run_flags) = parse_command(vec!["--experimental-stream-iter", "-e", "1"].into_iter().map(String::from).collect(), false) else { panic!(); };
    assert!(run_flags.experimental_stream_iter);
    let Command::Run(_, _, conditions, _, run_flags) = parse_command(vec!["--conditions", "--experimental-stream-iter", "-e", "1"].into_iter().map(String::from).collect(), false) else { panic!(); };
    assert!(!run_flags.experimental_stream_iter); assert_eq!(conditions, ["--experimental-stream-iter"]);
}
fn unsupported() {
    for argv in [vec!["--hot", "-e", "1"], vec!["--hot", "test"], vec!["--hot", "run", "-"], vec!["--hot", "build", "entry.ts"]] {
        assert!(matches!(parse_command(argv.into_iter().map(String::from).collect(), false), Command::Exit(1)));
    }
}
fn mode_of(argv: &[&str]) -> (RunMode, Vec<String>) {
    let Command::Run(_, _, _, flags, run_flags) = parse_command(argv.iter().map(|arg| arg.to_string()).collect(), false) else { panic!("nothing to run: {argv:?}"); };
    (run_flags.mode, flags)
}
fn watch_forms() {
    for argv in [&["--watch", "entry.ts"][..], &["--watch", "run", "entry.ts"], &["run", "--watch", "entry.ts"], &["--watch", "-e", "1"], &["--watch", "-"], &["--watch", "test"]] {
        assert_eq!(mode_of(argv), (RunMode::Watch, vec!["--watch".to_string()]), "{argv:?}");
    }
    assert_eq!(mode_of(&["test", "--watch"]).0, RunMode::Watch);
    assert_eq!(mode_of(&["entry.ts", "--watch"]).0, RunMode::Once);
    assert_eq!(mode_of(&["--watch", "repl"]).0, RunMode::Once);
    for argv in [["--watch", "--hot", "entry.ts"], ["--hot", "--watch", "entry.ts"]] {
        assert_eq!(mode_of(&argv).0, RunMode::Hot, "{argv:?}");
    }
    let once = [&["--title", "--watch", "entry.ts"][..], &["run", "--title", "--watch", "entry.ts"], &["--", "entry.ts", "--watch"], &["-e", "1", "x", "--watch"], &["-e", "1", "--", "--watch"], &["-e", "1", "--title", "--watch"],
        &["test", "-t", "--watch"], &["test", "--test-name-pattern", "--watch"], &["test", "--", "--watch"], &["test", "a", "--", "--watch"], &["test", "--reporter-outfile", "--watch"]];
    for argv in once { assert_eq!(mode_of(argv).0, RunMode::Once, "{argv:?}"); }
    for argv in [&["-e", "1", "--watch", "x"][..], &["-p1", "--watch"], &["test", "a", "--watch"], &["test", "--bail", "--watch"]] { assert_eq!(mode_of(argv).0, RunMode::Watch, "{argv:?}"); }
    let Command::Run(Entry::Eval(_), args, conditions, flags, _) = parse_command(["-e", "1", "--conditions", "c", "--smol", "--title", "t", "x", "--y"].map(String::from).to_vec(), false) else { panic!(); };
    assert_eq!(args, ["x", "--y"]); assert_eq!(conditions, ["c"]); assert_eq!(flags, ["--conditions", "c", "--title", "t"]);
    let build = parse_command(["--watch", "build", "entry.ts"].map(String::from).to_vec(), false);
    assert!(matches!(build, Command::Build(args) if args == ["--watch", "entry.ts"]));
}
fn watch_settings() {
    let of = |argv: &[&str]| {
        let Command::Run(entry, _, _, flags, _) = parse_command(argv.iter().map(|arg| arg.to_string()).collect(), false) else { panic!("nothing to run: {argv:?}"); };
        let options = watch_options(&flags, &entry);
        (options.keeps_screen, options.kill_signal)
    };
    let signal = |name: &str| Some(name.to_string());
    assert_eq!(of(&["--watch", "entry.ts", "--no-clear-screen"]), (false, None));
    assert_eq!(of(&["--watch", "--title", "--no-clear-screen", "entry.ts"]), (false, None));
    assert_eq!(of(&["--watch", "--no-clear-screen", "-e", "1", "--watch-kill-signal", "a"]), (true, signal("a")));
    assert_eq!(of(&["--watch-kill-signal=a", "--watch-kill-signal", "b", "--title", "--watch-kill-signal=c", "entry.ts"]), (false, signal("b")));
    assert_eq!(of(&["--watch", "test", "x", "--no-clear-screen", "--watch-kill-signal=a"]), (true, signal("a")));
    assert_eq!(of(&["test", "-t", "--no-clear-screen", "--", "--watch-kill-signal=a"]), (false, None));
}
fn main() {
    hot_forms();
    watch_settings();
    watch_forms();
    operands_and_conditions();
    unsupported();
    println!("hot CLI parser controls pass");
}
`);

test("real CLI parser carries hot mode independently from execArgv", () => {
  const compiled = Bun.spawnSync(["rustc", "--edition=2024", file, "-o", join(scratch, "args")], {
    cwd: scratch, stdin: "ignore", stdout: "pipe", stderr: "inherit",
  });
  expect(compiled.exitCode).toBe(0);
  const result = Bun.spawnSync([join(scratch, "args")], { cwd: scratch, stdin: "ignore", stdout: "pipe", stderr: "inherit" });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("hot CLI parser controls pass");
});
