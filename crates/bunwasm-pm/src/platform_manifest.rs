//! The WebAssembly builds that `bun-pm.wasm` installs for native packages.
//!
//! Every exchange, added binding and temporary pin is an entry of a table here. They apply to
//! what an install puts into `node_modules`, never to registry metadata or `bun.lock`:
//! `PackageManager/page_lockfile.rs` of the installer asks for them. The rest of this file prunes
//! registry metadata and refuses credentials in it.

use serde_json::{Map, Value};

/// Replaces a native npm package with its official WebAssembly package while
/// preserving the declared dependency name in `node_modules` and `package.json`.
pub struct PackageSubstitution {
    pub package: &'static str,
    pub replacement: &'static str,
    /// Optional major-version constraint (e.g. `Some(4)` matches `4.*`, `^4`, `~4`).
    pub major_filter: Option<u64>,
}

/// A package that loads its binding from a package per platform, and doesn't list the one for
/// WebAssembly in some or all versions.
pub struct WasmBinding {
    pub package: &'static str,
    pub binding: &'static str,
    /// What the names of its bindings for processors start with.
    pub native_prefix: &'static str,
    /// What the names of its bindings for WebAssembly start with.
    pub wasm_prefix: &'static str,
    /// The major versions that can load the binding. Empty for all of them.
    pub majors: &'static [u64],
}

/// Exact dependency version pin for a known upstream wasm-binding compatibility bug.
pub struct DependencyVersionPin {
    pub package: &'static str,
    pub version: &'static str,
    pub dependency: &'static str,
    pub from_ranges: &'static [&'static str],
    pub pinned: &'static str,
    pub required_peers: &'static [(&'static str, &'static str)],
}

pub const PACKAGE_SUBSTITUTIONS: &[PackageSubstitution] = &[
    PackageSubstitution {
        package: "esbuild",
        replacement: "esbuild-wasm",
        major_filter: None,
    },
    PackageSubstitution {
        package: "lightningcss",
        replacement: "lightningcss-wasm",
        major_filter: None,
    },
    PackageSubstitution {
        package: "rollup",
        replacement: "@rollup/wasm-node",
        major_filter: Some(4),
    },
];

pub const WASM_BINDINGS: &[WasmBinding] = &[
    WasmBinding {
        package: "rolldown",
        binding: "@rolldown/binding-wasm32-wasi",
        native_prefix: "@rolldown/binding-",
        wasm_prefix: "@rolldown/binding-wasm32-",
        majors: &[],
    },
    WasmBinding {
        package: "oxc-parser",
        binding: "@oxc-parser/binding-wasm32-wasi",
        native_prefix: "@oxc-parser/binding-",
        wasm_prefix: "@oxc-parser/binding-wasm32-",
        majors: &[],
    },
    WasmBinding {
        package: "oxc-transform",
        binding: "@oxc-transform/binding-wasm32-wasi",
        native_prefix: "@oxc-transform/binding-",
        wasm_prefix: "@oxc-transform/binding-wasm32-",
        majors: &[],
    },
    WasmBinding {
        package: "next",
        binding: "@next/swc-wasm-nodejs",
        native_prefix: "@next/swc-",
        wasm_prefix: "@next/swc-wasm-",
        majors: &[15, 16],
    },
];

pub const DEPENDENCY_VERSION_PINS: &[DependencyVersionPin] = &[DependencyVersionPin {
    package: "@rolldown/binding-wasm32-wasi",
    version: "1.2.15",
    dependency: "@napi-rs/wasm-runtime",
    from_ranges: &["~1.2.5", "1.2.5"],
    pinned: "1.2.5",
    required_peers: &[
        ("@emnapi/core", "2.0.0-alpha.5"),
        ("@emnapi/runtime", "2.0.0-alpha.5"),
    ],
}];

fn matches_major_filter(resolved_version: &str, major: u64) -> bool {
    let trimmed = resolved_version.trim();
    if trimmed.is_empty() {
        return false;
    }
    let Some((major_str, rest)) = trimmed.split_once('.') else {
        return false;
    };
    if major_str.is_empty()
        || !major_str.bytes().all(|b| b.is_ascii_digit())
        || rest.is_empty()
        || rest.contains("||")
        || rest.bytes().any(|b| b.is_ascii_whitespace())
    {
        return false;
    }
    major_str.parse::<u64>().ok() == Some(major)
}

pub fn lookup_package_substitution(
    package_name: &str,
    version_literal: &str,
) -> Option<&'static str> {
    for entry in PACKAGE_SUBSTITUTIONS {
        if entry.package != package_name {
            continue;
        }
        if let Some(major) = entry.major_filter
            && !matches_major_filter(version_literal, major)
        {
            continue;
        }
        return Some(entry.replacement);
    }
    None
}

const ROOT_PACKUMENT_FIELDS: [&str; 6] =
    ["error", "name", "modified", "dist-tags", "time", "versions"];

const VERSION_PACKUMENT_FIELDS: [&str; 17] = [
    "name",
    "version",
    "dist",
    "bin",
    "directories",
    "dependencies",
    "optionalDependencies",
    "devDependencies",
    "peerDependencies",
    "peerDependenciesMeta",
    "bundleDependencies",
    "bundledDependencies",
    "deprecated",
    "os",
    "cpu",
    "libc",
    "hasInstallScript",
];

const DIST_PACKUMENT_FIELDS: [&str; 5] = [
    "tarball",
    "integrity",
    "shasum",
    "fileCount",
    "unpackedSize",
];

fn retain_fields(map: &mut Map<String, Value>, allowed: &[&str]) -> bool {
    let before = map.len();
    map.retain(|key, _| allowed.contains(&key.as_str()));
    map.len() != before
}

fn has_lifecycle_script(meta: &Map<String, Value>) -> bool {
    let Some(scripts) = meta.get("scripts").and_then(Value::as_object) else {
        return false;
    };
    ["preinstall", "install", "postinstall"]
        .iter()
        .filter_map(|name| scripts.get(*name)?.as_str())
        .any(|cmd| !cmd.is_empty())
}

fn prune_version_fields(meta: &mut Map<String, Value>) -> bool {
    let mut changed = false;
    if !meta.get("hasInstallScript").is_some_and(Value::is_boolean) && has_lifecycle_script(meta) {
        meta.insert("hasInstallScript".to_owned(), Value::Bool(true));
        changed = true;
    }
    changed |= retain_fields(meta, &VERSION_PACKUMENT_FIELDS);
    if let Some(dist) = meta.get_mut("dist").and_then(Value::as_object_mut) {
        changed |= retain_fields(dist, &DIST_PACKUMENT_FIELDS);
    }
    if let Some(dirs) = meta.get_mut("directories").and_then(Value::as_object_mut) {
        changed |= retain_fields(dirs, &["bin"]);
    }
    changed
}

fn prune_unused_packument_fields(root: &mut Value) -> bool {
    let Some(obj) = root.as_object_mut() else {
        return false;
    };
    let mut changed = retain_fields(obj, &ROOT_PACKUMENT_FIELDS);
    let Some(versions) = obj.get_mut("versions").and_then(Value::as_object_mut) else {
        return changed;
    };
    for entry in versions.values_mut() {
        if let Some(meta) = entry.as_object_mut() {
            changed |= prune_version_fields(meta);
        }
    }
    changed
}

fn contains_embedded_npm_auth(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains(":_authtoken=")
        || lower.contains(":_auth=")
        || lower.contains(":_password=")
        || lower.contains(":username=")
        || lower.contains(":_username=")
}

fn value_contains_unsafe_text(value: &Value, secrets: &[&str]) -> bool {
    match value {
        Value::String(text) => {
            contains_embedded_npm_auth(text) || secrets.iter().any(|secret| text.contains(secret))
        }
        Value::Array(items) => items
            .iter()
            .any(|item| value_contains_unsafe_text(item, secrets)),
        Value::Object(map) => map.iter().any(|(key, item)| {
            contains_embedded_npm_auth(key)
                || secrets.iter().any(|secret| key.contains(secret))
                || value_contains_unsafe_text(item, secrets)
        }),
        _ => false,
    }
}

fn sanitize_dist_tarball(meta: &mut Map<String, Value>) -> Result<bool, ()> {
    let Some(dist) = meta.get_mut("dist").and_then(Value::as_object_mut) else {
        return Ok(false);
    };
    let Some(raw) = dist.get("tarball").and_then(Value::as_str) else {
        return Ok(false);
    };
    if contains_embedded_npm_auth(raw) {
        return Err(());
    }
    let Ok(mut parsed) = url::Url::parse(raw) else {
        return Ok(false);
    };
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(());
    }
    if parsed.username().is_empty() && parsed.password().is_none() {
        return Ok(false);
    }
    let _ = parsed.set_username("");
    let _ = parsed.set_password(None);
    dist.insert("tarball".to_owned(), Value::String(parsed.into()));
    Ok(true)
}

/// Dependency groups whose URL specifiers decide whether a registry release stays
/// eligible, and whether a Git commit fragment is allowed. Upstream never installs a
/// registry release's `devDependencies`, so a `#<commit>` pin there is fine, but
/// `bun pm view` prints them, so any other fragment, query or userinfo still drops
/// the release.
const DEP_URL_FIELDS: [(&str, bool); 4] = [
    ("dependencies", false),
    ("optionalDependencies", false),
    ("peerDependencies", false),
    ("devDependencies", true),
];

/// A Git object name: abbreviated or full SHA-1, or full SHA-256.
fn is_git_commit_fragment(fragment: &str) -> bool {
    (7..=64).contains(&fragment.len()) && fragment.bytes().all(|b| b.is_ascii_hexdigit())
}

fn unsupported_dependency_url(value: &str, allow_commit_fragment: bool) -> bool {
    if !value.starts_with("http://") && !value.starts_with("https://") {
        return false;
    }
    if contains_embedded_npm_auth(value) {
        return true;
    }
    let Ok(parsed) = url::Url::parse(value) else {
        return true;
    };
    !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed
            .fragment()
            .is_some_and(|fragment| !allow_commit_fragment || !is_git_commit_fragment(fragment))
}

fn validate_dependency_urls(meta: &Map<String, Value>) -> Result<(), ()> {
    for (field, allow_commit_fragment) in DEP_URL_FIELDS {
        let Some(map) = meta.get(field).and_then(Value::as_object) else {
            continue;
        };
        if map
            .values()
            .filter_map(Value::as_str)
            .any(|value| unsupported_dependency_url(value, allow_commit_fragment))
        {
            return Err(());
        }
    }
    Ok(())
}

fn collect_configured_secrets<'a>(token: &'a [u8], auth: &'a [u8], user: &'a [u8]) -> Vec<&'a str> {
    let mut secrets = Vec::new();
    for raw in [token, auth] {
        if let Ok(text) = core::str::from_utf8(raw)
            && !text.is_empty()
        {
            secrets.push(text);
        }
    }
    if let Ok(user_str) = core::str::from_utf8(user)
        && let Some((_, password)) = user_str.split_once(':')
        && !password.is_empty()
    {
        secrets.push(password);
    }
    secrets
}

pub fn adapt_packument_with_secrets(
    expected_name: &str,
    json_buffer: &[u8],
    secrets: &[&str],
) -> Result<Option<Vec<u8>>, ()> {
    let may_need_scan = !secrets.is_empty()
        || json_buffer
            .iter()
            .any(|&b| matches!(b, b'@' | b'?' | b'\\' | b'='));
    if !may_need_scan {
        return Ok(None);
    }
    let Ok(mut root) = serde_json::from_slice::<Value>(json_buffer) else {
        return Ok(None);
    };
    let mut changed = prune_unused_packument_fields(&mut root);
    if value_contains_unsafe_text(&root, secrets) {
        return Err(());
    }
    let Some(versions) = root.get_mut("versions").and_then(Value::as_object_mut) else {
        return Ok(changed.then(|| serde_json::to_vec(&root).ok()).flatten());
    };
    let mut dropped_keys: Vec<String> = Vec::new();
    for (version_key, entry) in versions.iter_mut() {
        let Some(meta) = entry.as_object_mut() else {
            continue;
        };
        let valid_deps = validate_dependency_urls(meta).is_ok();
        let tarball_sanitized = valid_deps.then(|| sanitize_dist_tarball(meta));
        let Some(Ok(tarball_changed)) = tarball_sanitized else {
            dropped_keys.push(version_key.clone());
            changed = true;
            continue;
        };
        changed |= tarball_changed;
    }
    for key in &dropped_keys {
        versions.remove(key);
    }
    if !dropped_keys.is_empty() && versions.is_empty() {
        return Err(());
    }
    if !changed {
        return Ok(None);
    }
    Ok(serde_json::to_vec(&root).ok())
}

#[cfg(test)]
pub fn adapt_packument_bytes(expected_name: &str, json_buffer: &[u8]) -> Option<Vec<u8>> {
    adapt_packument_with_secrets(expected_name, json_buffer, &[])
        .ok()
        .flatten()
}

#[unsafe(no_mangle)]
pub fn __bun_wasi_substitute_package(
    package_name: &[u8],
    version_literal: &[u8],
) -> Option<&'static str> {
    let name = core::str::from_utf8(package_name).ok()?;
    let literal = core::str::from_utf8(version_literal).ok()?;
    lookup_package_substitution(name, literal)
}

#[unsafe(no_mangle)]
pub fn __bun_wasi_adapt_packument_json(
    expected_name: &[u8],
    json_buffer: &[u8],
    scope_token: &[u8],
    scope_auth: &[u8],
    scope_user: &[u8],
) -> Result<Option<Vec<u8>>, ()> {
    let Ok(name) = core::str::from_utf8(expected_name) else {
        return Ok(None);
    };
    let secrets = collect_configured_secrets(scope_token, scope_auth, scope_user);
    adapt_packument_with_secrets(name, json_buffer, &secrets)
}

/// A dependency as a lockfile lists it: the name, the version and whether it is optional.
type Listed<'a> = (&'a str, &'a str, bool);

/// Returns the WebAssembly bindings that `package_name@version` needs and doesn't list. They have
/// its version.
pub fn lockfile_extra_dependencies(
    package_name: &str,
    version: &str,
    listed: &[Listed<'_>],
) -> Vec<(&'static str, String)> {
    WASM_BINDINGS
        .iter()
        .filter(|entry| entry.package == package_name)
        .filter(|entry| {
            entry.majors.is_empty()
                || (entry.majors.iter()).any(|&major| matches_major_filter(version, major))
        })
        .filter(|entry| !listed.iter().any(|(name, ..)| *name == entry.binding))
        .filter(|entry| lists_native_bindings(entry, version, listed))
        .map(|entry| (entry.binding, version.to_owned()))
        .collect()
}

/// Returns true if the package has optional bindings for processors, each of its own version.
fn lists_native_bindings(entry: &WasmBinding, version: &str, listed: &[Listed<'_>]) -> bool {
    let mut versions = listed
        .iter()
        .filter(|(name, _, is_optional)| {
            *is_optional
                && name.starts_with(entry.native_prefix)
                && !name.starts_with(entry.wasm_prefix)
        })
        .map(|(_, version, _)| *version)
        .peekable();
    versions.peek().is_some() && versions.all(|it| it == version)
}

/// Returns the dependency of `package_name@version` that has to have another version than its range
/// resolves to.
pub fn pinned_dependency(
    package_name: &str,
    version: &str,
    listed: &[Listed<'_>],
) -> Option<(&'static str, &'static str)> {
    let range_of = |name: &str| {
        (listed.iter().find(|(listed, ..)| *listed == name)).map(|(_, range, _)| *range)
    };
    DEPENDENCY_VERSION_PINS
        .iter()
        .filter(|pin| pin.package == package_name && pin.version == version)
        .filter(|pin| {
            (pin.required_peers.iter()).all(|(name, range)| range_of(name) == Some(*range))
        })
        .find(|pin| range_of(pin.dependency).is_some_and(|it| pin.from_ranges.contains(&it)))
        .map(|pin| (pin.dependency, pin.pinned))
}

fn decode<'a>(listed: &[(&'a [u8], &'a [u8], bool)]) -> Vec<Listed<'a>> {
    listed
        .iter()
        .filter_map(|&(name, version, is_optional)| {
            let name = core::str::from_utf8(name).ok()?;
            let version = core::str::from_utf8(version).ok()?;
            Some((name, version, is_optional))
        })
        .collect()
}

#[unsafe(no_mangle)]
pub fn __bun_wasi_lockfile_extra_dependencies(
    package_name: &[u8],
    version: &[u8],
    existing_deps: &[(&[u8], &[u8], bool)],
) -> Vec<(&'static str, String)> {
    let (Ok(name), Ok(version)) = (
        core::str::from_utf8(package_name),
        core::str::from_utf8(version),
    ) else {
        return Vec::new();
    };
    lockfile_extra_dependencies(name, version, &decode(existing_deps))
}

#[unsafe(no_mangle)]
pub fn __bun_wasi_pinned_dependency(
    package_name: &[u8],
    version: &[u8],
    existing_deps: &[(&[u8], &[u8], bool)],
) -> Option<(&'static str, &'static str)> {
    let name = core::str::from_utf8(package_name).ok()?;
    let version = core::str::from_utf8(version).ok()?;
    pinned_dependency(name, version, &decode(existing_deps))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn substitutes_declared_wasm_packages() {
        assert_eq!(
            lookup_package_substitution("esbuild", ""),
            Some("esbuild-wasm")
        );
        assert_eq!(
            lookup_package_substitution("esbuild", "^0.25.0"),
            Some("esbuild-wasm")
        );
        assert_eq!(
            lookup_package_substitution("lightningcss", "1.30.0"),
            Some("lightningcss-wasm")
        );
        assert_eq!(
            lookup_package_substitution("rollup", "4.30.0"),
            Some("@rollup/wasm-node")
        );
        // Unresolved ranges and union ranges must not trigger major-filtered substitution before resolution.
        assert_eq!(lookup_package_substitution("rollup", ""), None);
        assert_eq!(lookup_package_substitution("rollup", "^4.30.0"), None);
        assert_eq!(lookup_package_substitution("rollup", "^4 || ^3"), None);
        assert_eq!(lookup_package_substitution("rollup", "^3 || ^4"), None);
        assert_eq!(lookup_package_substitution("rollup", "3.29.5"), None);
        assert_eq!(lookup_package_substitution("is-odd", "3.0.1"), None);
    }

    #[test]
    fn keeps_the_dependencies_that_a_registry_lists() {
        for (name, dependency) in [
            ("rolldown", "@rolldown/binding-linux-x64-gnu"),
            ("next", "@next/swc-linux-x64-gnu"),
        ] {
            let packument = json!({
                "name": name,
                "versions": { "16.0.0": {
                    "name": name,
                    "version": "16.0.0",
                    "optionalDependencies": { dependency: "16.0.0" }
                } }
            });
            let raw = serde_json::to_vec(&packument).unwrap();
            assert!(adapt_packument_bytes(name, &raw).is_none());
        }
    }

    #[test]
    fn pins_the_runtime_of_one_rolldown_binding() {
        let listed = [
            ("@napi-rs/wasm-runtime", "~1.2.5", false),
            ("@emnapi/core", "2.0.0-alpha.5", false),
            ("@emnapi/runtime", "2.0.0-alpha.5", false),
        ];
        let binding = "@rolldown/binding-wasm32-wasi";
        let pin = Some(("@napi-rs/wasm-runtime", "1.2.5"));
        assert_eq!(pinned_dependency(binding, "1.2.15", &listed), pin);
        assert_eq!(pinned_dependency(binding, "1.2.16", &listed), None);
        assert_eq!(pinned_dependency(binding, "1.2.15", &listed[..2]), None);
        assert_eq!(pinned_dependency("rolldown", "1.2.15", &listed), None);
    }

    #[test]
    fn adds_a_binding_that_is_not_listed() {
        let native = [("@next/swc-linux-x64-gnu", "16.4.3", true)];
        assert_eq!(
            lockfile_extra_dependencies("next", "16.4.3", &native),
            vec![("@next/swc-wasm-nodejs", "16.4.3".to_owned())]
        );
        let rolldown = [("@rolldown/binding-linux-x64-gnu", "1.0.0", true)];
        assert_eq!(
            lockfile_extra_dependencies("rolldown", "1.0.0", &rolldown),
            vec![("@rolldown/binding-wasm32-wasi", "1.0.0".to_owned())]
        );
    }

    #[test]
    fn adds_no_binding_where_none_is_missing() {
        let next = |native: &'static str, wasm: Option<bool>| {
            let mut listed = vec![("@next/swc-linux-x64-gnu", native, true)];
            listed.extend(wasm.map(|optional| ("@next/swc-wasm-nodejs", native, optional)));
            listed
        };
        for (version, listed) in [
            ("16.4.3", next("16.4.3", Some(true))),
            ("16.4.3", next("16.4.3", Some(false))),
            ("16.4.3", next("15.5.6", None)),
            ("14.2.33", next("14.2.33", None)),
            ("16.4.3", vec![("@next/env", "16.4.3", false)]),
        ] {
            assert!(lockfile_extra_dependencies("next", version, &listed).is_empty());
        }
        let listed = [
            ("@rolldown/binding-linux-x64-gnu", "1.0.0", true),
            ("@rolldown/binding-wasm32-wasi", "1.0.0", true),
        ];
        assert!(lockfile_extra_dependencies("rolldown", "1.0.0", &listed).is_empty());
    }

    #[test]
    fn omits_unsafe_unused_release_while_preserving_clean_versions() {
        let packument = json!({
            "name": "repro-dep",
            "dist-tags": { "latest": "2.0.0" },
            "versions": {
                "1.0.0": {
                    "name": "repro-dep",
                    "version": "1.0.0",
                    "dist": {
                        "tarball": "http://127.0.0.1/tarballs/repro-dep-1.0.0.tgz?download=1"
                    }
                },
                "2.0.0": {
                    "name": "repro-dep",
                    "version": "2.0.0",
                    "dist": {
                        "tarball": "http://127.0.0.1/tarballs/repro-dep-2.0.0.tgz"
                    }
                }
            }
        });
        let raw = serde_json::to_vec(&packument).unwrap();
        let adapted = adapt_packument_with_secrets("repro-dep", &raw, &[])
            .unwrap()
            .expect("unsafe 1.0.0 entry should be pruned");
        let text = String::from_utf8(adapted).unwrap();
        assert!(!text.contains("download=1"));
        let parsed: Value = serde_json::from_str(&text).unwrap();
        assert!(parsed["versions"].get("1.0.0").is_none());
        assert!(parsed["versions"].get("2.0.0").is_some());

        let only_unsafe = json!({
            "name": "only-bad",
            "versions": {
                "1.0.0": {
                    "name": "only-bad",
                    "version": "1.0.0",
                    "dist": {
                        "tarball": "http://127.0.0.1/tarballs/only-bad-1.0.0.tgz?token=secret"
                    }
                }
            }
        });
        let raw_bad = serde_json::to_vec(&only_unsafe).unwrap();
        assert!(adapt_packument_with_secrets("only-bad", &raw_bad, &[]).is_err());
    }

    fn acorn_import_attributes(dev_url: &str) -> Value {
        json!({
            "name": "acorn-import-attributes",
            "dist-tags": { "latest": "1.9.5" },
            "versions": {
                "1.9.5": {
                    "name": "acorn-import-attributes",
                    "version": "1.9.5",
                    "peerDependencies": { "acorn": "^8" },
                    "devDependencies": { "@babel/core": "^7.15.0", "test262": dev_url },
                    "dist": {
                        "tarball": "https://registry.npmjs.org/acorn-import-attributes/-/acorn-import-attributes-1.9.5.tgz"
                    }
                }
            }
        })
    }

    #[test]
    fn keeps_releases_whose_dev_dependencies_name_git_urls() {
        // acorn-import-attributes 1.9.2-1.9.5 (required by nitropack 2.x) pin
        // test262 to a GitHub commit in devDependencies. Registry installs never
        // read devDependencies, so those releases must stay resolvable.
        let git_ref = "https://github.com/tc39/test262#47ab262658cd97ae35c9a537808cac18fa4ab567";
        let packument = acorn_import_attributes(git_ref);
        let raw = serde_json::to_vec(&packument).unwrap();
        let effective = adapt_packument_with_secrets("acorn-import-attributes", &raw, &[])
            .expect("dev-only URLs must not reject the packument")
            .unwrap_or(raw);
        let parsed: Value = serde_json::from_slice(&effective).unwrap();
        let release = &parsed["versions"]["1.9.5"];
        assert_eq!(release["peerDependencies"]["acorn"], "^8");
        assert_eq!(release["devDependencies"]["test262"], git_ref);

        // The same URL in an installed dependency group still drops the release.
        let mut installed = packument.clone();
        installed["versions"]["1.9.5"]["dependencies"] =
            installed["versions"]["1.9.5"]["devDependencies"].clone();
        let raw_installed = serde_json::to_vec(&installed).unwrap();
        assert!(
            adapt_packument_with_secrets("acorn-import-attributes", &raw_installed, &[]).is_err()
        );
    }

    #[test]
    fn rejects_credentials_echoed_in_dev_dependencies() {
        // `bun pm view` prints the selected release, devDependencies included.
        for dev_url in [
            "https://packages.example/test262.tgz#fixture-secret",
            "https://packages.example/:_authToken=other/test262.tgz",
            "https://fixture-user:fixture-password@packages.example/test262.tgz",
            "https://packages.example/test262.tgz?token=fixture-password",
            "https://packages.example/callback#access_token=fixture-password&token_type=bearer",
            // Only a Git commit fragment is allowed, not other Git ref syntax.
            "https://github.com/tc39/test262#semver:^1.0.0",
        ] {
            let raw = serde_json::to_vec(&acorn_import_attributes(dev_url)).unwrap();
            assert!(
                adapt_packument_with_secrets("acorn-import-attributes", &raw, &["fixture-secret"])
                    .is_err(),
                "{dev_url}"
            );
        }
    }

    #[test]
    fn discards_unused_metadata_fields_before_secret_scan() {
        let benign = json!({
            "name": "desc-pkg",
            "description": "a sample package",
            "readme": "sample usage",
            "dist-tags": { "latest": "1.0.0" },
            "versions": {
                "1.0.0": {
                    "name": "desc-pkg",
                    "version": "1.0.0",
                    "description": "a sample fixture",
                    "scripts": { "postinstall": "echo sample" },
                    "dist": {
                        "tarball": "http://127.0.0.1/tarballs/desc-pkg-1.0.0.tgz",
                        "extraNote": "sample"
                    }
                }
            }
        });
        let raw = serde_json::to_vec(&benign).unwrap();
        let adapted = adapt_packument_with_secrets("desc-pkg", &raw, &["sample"])
            .expect("unused description must not trigger secret rejection")
            .expect("unused fields should be pruned");
        let parsed: Value = serde_json::from_slice(&adapted).unwrap();
        assert!(parsed.get("description").is_none());
        assert!(parsed.get("readme").is_none());
        assert!(parsed["versions"]["1.0.0"].get("description").is_none());
        assert!(parsed["versions"]["1.0.0"].get("scripts").is_none());
        assert_eq!(parsed["versions"]["1.0.0"]["hasInstallScript"], true);
        assert!(
            parsed["versions"]["1.0.0"]["dist"]
                .get("extraNote")
                .is_none()
        );

        let echoed_in_bin = json!({
            "name": "desc-pkg",
            "dist-tags": { "latest": "1.0.0" },
            "versions": {
                "1.0.0": {
                    "name": "desc-pkg",
                    "version": "1.0.0",
                    "bin": { "cli": "bin/sample" },
                    "dist": { "tarball": "http://127.0.0.1/tarballs/desc-pkg-1.0.0.tgz" }
                }
            }
        });
        let raw_echo = serde_json::to_vec(&echoed_in_bin).unwrap();
        assert!(adapt_packument_with_secrets("desc-pkg", &raw_echo, &["sample"]).is_err());
    }
}
