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
enum Entry { File(String), Eval(String), Print(String), Test(Vec<String>) }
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
        &["test", "-t", "--watch"], &["test", "-ut", "--watch"], &["test", "-r", "--watch"], &["test", "--test-name-pattern", "--watch"], &["test", "--", "--watch"], &["test", "a", "--", "--watch"], &["test", "--reporter-outfile", "--watch"]];
    for argv in once { assert_eq!(mode_of(argv).0, RunMode::Once, "{argv:?}"); }
    for argv in [&["-e", "1", "--watch", "x"][..], &["-p1", "--watch"], &["test", "a", "--watch"], &["test", "--bail", "--watch"], &["test", "-u", "--watch"], &["test", "-iu", "--watch"]] { assert_eq!(mode_of(argv).0, RunMode::Watch, "{argv:?}"); }
    let Command::Run(Entry::Eval(_), args, conditions, flags, _) = parse_command(["-e", "1", "--conditions", "c", "--smol", "--title", "t", "x", "--y"].map(String::from).to_vec(), false) else { panic!(); };
    assert_eq!(args, ["x", "--y"]); assert_eq!(conditions, ["c"]); assert_eq!(flags, ["--conditions", "c", "--title", "t"]);
    let build = parse_command(["--watch", "build", "entry.ts"].map(String::from).to_vec(), false);
    assert!(matches!(build, Command::Build(args) if args == ["--watch", "entry.ts"]));
}
fn watch_settings() {
    let of = |argv: &[&str]| {
        let Command::Run(entry, _, _, flags, _) = parse_command(argv.iter().map(|arg| arg.to_string()).collect(), false) else { panic!("nothing to run: {argv:?}"); };
        let options = watch_options(&given_options(&flags, &entry));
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
fn refused(argv: &[&str]) -> bool { matches!(parse_command(argv.iter().map(|arg| arg.to_string()).collect(), false), Command::Exit(1)) }
fn short_options() {
    let refuses = |reader, arg: &str| tool_args::refusal(reader, arg, &["next".to_string()]);
    use tool_args::Reader::{Bun, Run, Test};
    for (reader, without, with) in [(Bun, "bhiv", "deFlpru"), (Run, "bhi", "deFlpru"), (Test, "hiu", "delprt")] {
        for letter in ('a'..='z').chain('A'..='Z').chain(['1', 'é']) {
            let is_known = letter == 'c' || without.contains(letter) || with.contains(letter);
            let flag = format!("-{letter}");
            assert_eq!(refuses(reader, &flag), (!is_known).then(|| format!("Invalid Argument '{flag}'")));
            assert_eq!(tool_args::refusal(reader, &flag, &[]).is_some(), !is_known || with.contains(letter), "{flag}");
            assert_eq!(refuses(reader, &format!("{flag}1")).is_some(), !is_known || without.contains(letter), "{flag}1");
        }
    }
    assert_eq!(refuses(Bun, "-ib=1").unwrap(), "The argument '-b' does not take a value.");
    assert_eq!(tool_args::refusal(Bun, "-ie", &[]).unwrap(), "The argument '-e' requires a value but none was supplied.");
    for argv in [&["-e", "1", "-x"][..], &["-x", "entry.ts"], &["run", "-v", "entry.ts"], &["test", "-F", "a"], &["test", "a", "-b"], &["-e", "1", "--title"], &["test", "--timeout"]] { assert!(refused(argv), "{argv:?}"); }
    for argv in [&["-e", "1", "a", "-x"][..], &["entry.ts", "-x"], &["test", "--", "-x"]] { assert!(!refused(argv), "{argv:?}"); }
    assert!(!matches!(parse_command(["-x", "entry.ts"].map(String::from).to_vec(), true), Command::Exit(_)), "a letter of node");
}
fn test_arguments() {
    let of = |argv: &[&str]| tool_args::test_arguments(&argv.iter().map(|arg| arg.to_string()).collect::<Vec<_>>()).unwrap();
    assert_eq!(of(&["-u", "a", "-t", "b=c", "--bail", "d"]), ["--update-snapshots", "--test-name-pattern=b=c", "--bail", "--", "a", "d"]);
    assert_eq!(of(&["-ute", "-t=f", "-r", "./p", "--title", "t", "--", "-u"]), ["--update-snapshots", "--test-name-pattern=e", "--test-name-pattern=f", "--preload=./p", "--title=t", "--", "-u"]);
    assert_eq!(of(&["--filter", "a"]), ["--filter", "--", "a"]);
}
fn preloads_and_folder() {
    let of = |argv: &[&str]| {
        let Command::Run(entry, args, _, flags, _) = parse_command(argv.iter().map(|arg| arg.to_string()).collect(), false) else { panic!("nothing to run: {argv:?}"); };
        let given = given_options(&flags, &entry);
        (tool_args::preloads(&given), tool_args::folder(&given).map(str::to_string), args)
    };
    let nothing = || Vec::<String>::new();
    assert_eq!(of(&["--import", "a", "-r", "b", "--require=c", "-rd", "--preload", "e", "--cwd", "s", "entry.ts", "-r", "f"]), (["b", "d", "e", "c", "a"].map(String::from).to_vec(), Some("s".into()), vec!["-r".into(), "f".into()]));
    assert_eq!(of(&["-e", "1", "--cwd", "s", "--cwd=t", "-r", "a", "q"]), (vec!["a".into()], Some("t".into()), vec!["q".into()]));
    assert_eq!(of(&["run", "--cwd", "s", "entry.ts", "--cwd", "t"]), (nothing(), Some("s".into()), vec!["--cwd".into(), "t".into()]));
    assert_eq!(of(&["--preload=a", "test", "-r", "b", "--cwd", "s"]), (vec!["a".into(), "b".into()], Some("s".into()), nothing()));
    assert_eq!(of(&["-e", "1", "--title", "--cwd", "s"]), (nothing(), None, vec!["s".into()]));
    assert_eq!(of(&["--cwd=", "entry.ts"]), (nothing(), None, nothing()));
    assert_eq!(of(&["--cwd", "s", "--cwd", "", "entry.ts"]), (nothing(), None, nothing()));
}
fn main() {
    short_options();
    test_arguments();
    preloads_and_folder();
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
