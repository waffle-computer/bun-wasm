//! What a WebAssembly program has no use for. A process starts others with `posix_spawn` and never
//! copies itself, all of its code is linked into one module, and its stack cannot be traded.
use core::ffi::{c_char, c_int, c_void};

use libc::{pid_t, size_t};

use crate::fail;

#[unsafe(no_mangle)]
pub extern "C" fn fork() -> pid_t {
    fail(libc::ENOSYS)
}
/// Accepted: a signal handler runs on the stack that is there.
#[unsafe(no_mangle)]
pub extern "C" fn sigaltstack(_ss: *const libc::stack_t, _old: *mut libc::stack_t) -> c_int {
    0
}
/// These guests have one thread, and leaving it ends the program.
#[unsafe(no_mangle)]
pub extern "C" fn pthread_exit(_value: *mut c_void) -> ! {
    std::process::exit(0)
}

// ── dynamic loading ───────────────────────────────────────────────────────

#[unsafe(no_mangle)]
pub extern "C" fn dladdr(_addr: *const c_void, _info: *mut libc::Dl_info) -> c_int {
    0
}
#[unsafe(no_mangle)]
pub extern "C" fn dlopen(_name: *const c_char, _flag: c_int) -> *mut c_void {
    core::ptr::null_mut()
}
#[unsafe(no_mangle)]
pub extern "C" fn dlsym(_handle: *mut c_void, _symbol: *const c_char) -> *mut c_void {
    core::ptr::null_mut()
}
#[unsafe(no_mangle)]
pub extern "C" fn dlclose(_handle: *mut c_void) -> c_int {
    0
}
#[unsafe(no_mangle)]
pub extern "C" fn dlerror() -> *mut c_char {
    c"dynamic loading is not available in WebAssembly"
        .as_ptr()
        .cast_mut()
}
#[unsafe(no_mangle)]
pub extern "C" fn dl_iterate_phdr(
    _callback: Option<unsafe extern "C" fn(*mut libc::dl_phdr_info, size_t, *mut c_void) -> c_int>,
    _data: *mut c_void,
) -> c_int {
    0
}
