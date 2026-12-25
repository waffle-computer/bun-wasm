//! `realpath(3)`.

/// `realpath(3)`: `path` (absolute, or from the working directory) with every link followed. The
/// standard library has no such call for this target.
#[cfg(target_os = "wasi")]
pub fn realpath(path: &str) -> std::io::Result<String> {
    use std::ffi::{CStr, CString, c_char};
    unsafe extern "C" {
        fn realpath(path: *const c_char, resolved: *mut c_char) -> *mut c_char;
    }
    let path = CString::new(path)?;
    // SAFETY: a NUL-terminated string; without a buffer the call answers memory from `malloc`.
    let found = unsafe { realpath(path.as_ptr(), std::ptr::null_mut()) };
    if found.is_null() {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: a NUL-terminated string that nothing else owns.
    unsafe {
        let real = CStr::from_ptr(found).to_string_lossy().into_owned();
        libc::free(found.cast());
        Ok(real)
    }
}

#[cfg(not(target_os = "wasi"))]
pub fn realpath(path: &str) -> std::io::Result<String> {
    std::fs::canonicalize(path).map(|real| real.to_string_lossy().into_owned())
}
