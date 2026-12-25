# JavaScriptCore's libraries in CI

The linter in `bun-tools.wasm` uses the regular expressions of JavaScriptCore, so the
job `Bun's programs` needs its compiled libraries. It calls the action `native-setup`
with `jsc: 'true'`, which restores them from the cache or builds them. A build without
a cache takes about 45 minutes. That is why the job may take 90.

The key `jsc-prebuild-v2` consists of the platform, the build tools and every input of
the build: the source of WebKit, the flags, the patched sysroot and the builder of the
sysroot. A restore may also take an entry whose builder of the sysroot was another one.
`check_jsc_inputs_stamp` then checks the result either way: the digests of the
libraries, the tree of WebKit and CMake's toolchain. A restored tree that fails this
check fails the job.

Only a push to `main` saves the libraries. Pull requests read the entry of `main`.
