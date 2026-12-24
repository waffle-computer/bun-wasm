//! The few POSIX functions that the C library does not have, implemented in Rust.
//!
//! `third_party/libc` declares them for wasm32-wasi (src/wasi/posix_compat.rs);
//! this crate supplies the symbols. One that cannot work here fails as it would on a
//! restricted POSIX system, with `-1` and `errno`, and never traps.
#![cfg(target_os = "wasi")]
#![allow(clippy::missing_safety_doc)]

use core::ffi::c_int;

mod absent;
mod fdpath;
mod mman;

pub(crate) fn set_errno(e: c_int) {
    unsafe extern "C" {
        fn __errno_location() -> *mut c_int;
    }
    // SAFETY: wasi-libc's accessor returns this program's errno, a plain global or, in a
    // shared-group member, thread-local; a plain `static` of the latter is its TLS offset.
    unsafe { *__errno_location() = e };
}

pub(crate) fn fail<T: From<i8>>(e: c_int) -> T {
    set_errno(e);
    T::from(-1)
}

/// Keeps the crate linked when nothing references a symbol directly.
pub fn init() {}
