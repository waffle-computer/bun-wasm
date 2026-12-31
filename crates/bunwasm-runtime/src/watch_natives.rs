//! The inotify natives of `fs_watch.ts`. Its events come through `procRead`, like the bytes of any
//! descriptor. Each native answers a number that is not negative, or a negated error number.
use std::ffi::CString;

use crate::natives::Table;

/// The C library for the guest has no `sys/inotify.h`, so these are the kernel's own calls. They
/// answer negated error numbers.
#[cfg(target_os = "wasi")]
pub(crate) mod inotify {
    pub const CLOEXEC: i32 = 1;
    pub const NONBLOCK: i32 = 2;

    mod kernel {
        #[link(wasm_import_module = "runtime_fs")]
        unsafe extern "C" {
            pub fn inotify_init1(flags: i32) -> i32;
            pub fn inotify_add_watch(fd: i32, path: *const u8, length: usize, mask: u32) -> i32;
            pub fn inotify_rm_watch(fd: i32, watch: i32) -> i32;
        }
    }

    pub fn open(flags: i32) -> i32 {
        // SAFETY: takes no pointer.
        unsafe { kernel::inotify_init1(flags) }
    }

    pub fn add(fd: i32, path: &std::ffi::CStr, mask: u32) -> i32 {
        let bytes = path.to_bytes();
        // SAFETY: `bytes` is readable for its length during the call.
        unsafe { kernel::inotify_add_watch(fd, bytes.as_ptr(), bytes.len(), mask) }
    }

    pub fn remove(fd: i32, watch: i32) -> i32 {
        // SAFETY: takes no pointer.
        unsafe { kernel::inotify_rm_watch(fd, watch) }
    }
}

#[cfg(target_os = "linux")]
pub(crate) mod inotify {
    pub const CLOEXEC: i32 = libc::IN_CLOEXEC;
    pub const NONBLOCK: i32 = libc::IN_NONBLOCK;

    fn answered(result: i32) -> i32 {
        if result < 0 {
            return -std::io::Error::last_os_error()
                .raw_os_error()
                .unwrap_or(libc::EIO);
        }
        result
    }

    pub fn open(flags: i32) -> i32 {
        // SAFETY: takes no pointer.
        answered(unsafe { libc::inotify_init1(flags) })
    }

    pub fn add(fd: i32, path: &std::ffi::CStr, mask: u32) -> i32 {
        // SAFETY: a NUL-terminated string.
        answered(unsafe { libc::inotify_add_watch(fd, path.as_ptr(), mask) })
    }

    pub fn remove(fd: i32, watch: i32) -> i32 {
        // SAFETY: takes no pointer.
        answered(unsafe { libc::inotify_rm_watch(fd, watch) })
    }
}

pub fn install(t: &mut Table) {
    t.add("inotifyOpen", |_| {
        Ok(inotify::open(inotify::CLOEXEC | inotify::NONBLOCK).into())
    });
    // `inotifyAdd(fd, path, mask)`
    t.add("inotifyAdd", |a| {
        let Ok(path) = CString::new(a.str(1)?) else {
            return Ok((-libc::EINVAL).into());
        };
        Ok(inotify::add(a.i32(0)?, &path, a.u32(2)?).into())
    });
    t.add("inotifyRemove", |a| {
        Ok(inotify::remove(a.i32(0)?, a.i32(1)?).into())
    });
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::inotify;

    #[test]
    fn a_change_can_be_read_and_a_missing_path_is_an_error() {
        let fd = inotify::open(inotify::CLOEXEC | inotify::NONBLOCK);
        assert!(fd >= 0);
        let directory = std::env::temp_dir().join(format!("bunwasm-watch-{}", std::process::id()));
        std::fs::create_dir_all(&directory).expect("a directory");
        let path = std::ffi::CString::new(directory.to_str().expect("text")).expect("no NUL");
        let watch = inotify::add(fd, &path, libc::IN_CREATE);
        assert!(watch > 0);
        assert_eq!(
            inotify::add(fd, c"/no/such/path", libc::IN_CREATE),
            -libc::ENOENT
        );
        assert_eq!(bunwasm_process::read(fd, 4096), Err(libc::EAGAIN));
        std::fs::write(directory.join("new"), "text").expect("a file");
        let events = bunwasm_process::read(fd, 4096).expect("an event");
        assert_eq!(events[..4], watch.to_ne_bytes());
        assert_eq!(&events[16..19], b"new");
        assert_eq!(inotify::remove(fd, watch), 0);
        assert_eq!(inotify::remove(fd, watch), -libc::EINVAL);
        bunwasm_process::close(fd).expect("open");
        std::fs::remove_dir_all(&directory).expect("this test's own directory");
    }
}
