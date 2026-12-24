//! Why a call failed, with the names and words that Bun and Node have for it.
use bunwasm_process::Errno;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Failure {
    pub name: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub errno: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub syscall: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hostname: Option<String>,
}

impl Failure {
    pub fn new(name: &str, message: impl Into<String>, code: Option<&str>) -> Failure {
        Failure {
            name: name.to_owned(),
            message: message.into(),
            code: code.map(str::to_owned),
            errno: None,
            syscall: None,
            hostname: None,
        }
    }

    pub fn type_error(message: impl Into<String>, code: &str) -> Failure {
        Failure::new("TypeError", message, Some(code))
    }

    pub fn with_syscall(mut self, syscall: &str) -> Failure {
        self.syscall = Some(syscall.to_owned());
        self
    }

    pub fn with_hostname(mut self, hostname: &str) -> Failure {
        self.hostname = Some(hostname.to_owned());
        self
    }

    /// A failed call of a socket, as Node words it: `connect ECONNREFUSED 127.0.0.1:9`.
    pub fn of_socket(syscall: &str, errno: Errno, target: &str) -> Failure {
        let code = name_of(errno);
        let message = format!("{syscall} {code} {target}");
        Failure::new("Error", message.trim_end(), Some(code)).with_syscall(syscall)
    }

    pub fn bad_port(port: i32) -> Failure {
        let message = format!("Port should be >= 0 and < 65536. Received {port}.");
        Failure::new("RangeError", message, Some("ERR_SOCKET_BAD_PORT"))
    }

    pub fn to_json(&self) -> Vec<u8> {
        serde_json::to_vec(self).expect("strings and numbers")
    }
}

fn name_of(errno: Errno) -> &'static str {
    match errno {
        libc::EACCES => "EACCES",
        libc::EADDRINUSE => "EADDRINUSE",
        libc::EADDRNOTAVAIL => "EADDRNOTAVAIL",
        libc::EAFNOSUPPORT => "EAFNOSUPPORT",
        libc::EAGAIN => "EAGAIN",
        libc::ECONNABORTED => "ECONNABORTED",
        libc::ECONNREFUSED => "ECONNREFUSED",
        libc::ECONNRESET => "ECONNRESET",
        libc::EHOSTUNREACH => "EHOSTUNREACH",
        libc::EINVAL => "EINVAL",
        libc::EISDIR => "EISDIR",
        libc::ELOOP => "ELOOP",
        libc::EMFILE => "EMFILE",
        libc::ENAMETOOLONG => "ENAMETOOLONG",
        libc::ENETDOWN => "ENETDOWN",
        libc::ENETUNREACH => "ENETUNREACH",
        libc::ENFILE => "ENFILE",
        libc::ENOBUFS => "ENOBUFS",
        libc::ENOENT => "ENOENT",
        libc::ENOMEM => "ENOMEM",
        libc::ENOTCONN => "ENOTCONN",
        libc::ENOTDIR => "ENOTDIR",
        libc::ENOTSOCK => "ENOTSOCK",
        libc::EPERM => "EPERM",
        libc::EPIPE => "EPIPE",
        libc::EPROTOTYPE => "EPROTOTYPE",
        libc::EROFS => "EROFS",
        libc::ETIMEDOUT => "ETIMEDOUT",
        _ => "EIO",
    }
}
