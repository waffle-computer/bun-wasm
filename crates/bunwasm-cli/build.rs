//! Link settings for bun.wasm.
#[path = "max_memory.rs"]
mod max_memory;

fn main() {
    println!("cargo:rerun-if-env-changed=BUN_WASM_SYSROOT");
    let target = std::env::var("TARGET").unwrap_or_default();
    if !target.starts_with("wasm32") {
        return;
    }
    println!(
        "cargo:rustc-link-arg-bin=bun=--max-memory={}",
        max_memory::MAX_MEMORY_BYTES
    );
    memory_telemetry();
    // Bun's parser recurses deeply.
    println!("cargo:rustc-link-arg-bin=bun=-zstack-size=8388608");
    for name in [
        "bunwasm_ready",
        "bunwasm_alloc",
        "bunwasm_call",
        "bunwasm_describe",
        "bunwasm_result_ptr",
        "bunwasm_result_len",
    ] {
        println!("cargo:rustc-link-arg-bin=bun=--export={name}");
    }
    let sysroot = std::env::var("BUN_WASM_SYSROOT").expect("BUN_WASM_SYSROOT (source env.sh)");
    println!("cargo:rustc-link-arg-bin=bun={sysroot}/lib/wasm32-wasip1/crt1-command.o");
}

fn memory_telemetry() {
    let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("memory-telemetry.c");
    let object =
        std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join("memory-telemetry.o");
    let compiler = std::env::var("CC_wasm32_wasip1").expect("source env.sh");
    let sysroot = std::env::var("BUN_WASM_SYSROOT").expect("source env.sh");
    let status = std::process::Command::new(compiler)
        .args([
            "--target=wasm32-wasip1",
            &format!("--sysroot={sysroot}"),
            "-O2",
            "-fno-builtin",
            "-c",
        ])
        .arg(&source)
        .arg("-o")
        .arg(&object)
        .status()
        .unwrap();
    assert!(status.success(), "compile memory telemetry");
    println!("cargo:rerun-if-changed={}", source.display());
    println!("cargo:rustc-link-arg-bin=bun={}", object.display());
    for name in [
        "malloc",
        "calloc",
        "realloc",
        "free",
        "aligned_alloc",
        "posix_memalign",
        "__libc_malloc",
        "__libc_calloc",
        "__libc_free",
        "sbrk",
    ] {
        println!("cargo:rustc-link-arg-bin=bun=--wrap={name}");
    }
    println!("cargo:rustc-link-arg-bin=bun=--export=bun_memory_telemetry");
}
