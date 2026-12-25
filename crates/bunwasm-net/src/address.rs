//! Addresses of sockets, and the names that stand for them.
use std::ffi::{CStr, CString};
use std::mem::{offset_of, size_of, zeroed};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV6};

use bunwasm_process::Errno;
use serde_json::{Value, json};

use crate::failure::Failure;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Address {
    Inet(SocketAddr),
    /// A path, or with a leading NUL a name that no file has. Empty when the socket has neither.
    Unix(Vec<u8>),
}

/// An address as the C library has it.
pub struct Raw {
    pub storage: libc::sockaddr_storage,
    pub length: libc::socklen_t,
}

impl Raw {
    pub fn empty() -> Raw {
        Raw {
            // SAFETY: plain numbers, for which 0 is a value.
            storage: unsafe { zeroed() },
            length: size_of::<libc::sockaddr_storage>() as libc::socklen_t,
        }
    }

    fn of<T>(record: T, length: usize) -> Raw {
        let mut raw = Raw::empty();
        assert!(size_of::<T>() <= size_of::<libc::sockaddr_storage>());
        // SAFETY: the storage is large enough and aligned for every kind of address.
        unsafe { (&raw mut raw.storage).cast::<T>().write(record) };
        raw.length = length as libc::socklen_t;
        raw
    }

    pub fn pointer(&self) -> *const libc::sockaddr {
        (&raw const self.storage).cast()
    }

    pub fn pointer_mut(&mut self) -> *mut libc::sockaddr {
        (&raw mut self.storage).cast()
    }

    pub fn address(&self) -> Option<Address> {
        let family = i32::from(self.storage.ss_family);
        // SAFETY: the family says which record it is, and all of them fit into the storage.
        unsafe { address_at(self.pointer(), family, self.length as usize) }
    }
}

const PATH_AT: usize = offset_of!(libc::sockaddr_un, sun_path);

/// # Safety
/// `at` leads to the whole record of `family`, and an address of `length` bytes is in it.
unsafe fn address_at(at: *const libc::sockaddr, family: i32, length: usize) -> Option<Address> {
    match family {
        libc::AF_INET => {
            // SAFETY: promised by the caller.
            let found = unsafe { at.cast::<libc::sockaddr_in>().read_unaligned() };
            let ip = Ipv4Addr::from(u32::from_be(found.sin_addr.s_addr));
            Some(Address::Inet(SocketAddr::new(
                ip.into(),
                u16::from_be(found.sin_port),
            )))
        }
        libc::AF_INET6 => {
            // SAFETY: promised by the caller.
            let found = unsafe { at.cast::<libc::sockaddr_in6>().read_unaligned() };
            let ip = Ipv6Addr::from(found.sin6_addr.s6_addr);
            let port = u16::from_be(found.sin6_port);
            Some(Address::Inet(
                SocketAddrV6::new(ip, port, 0, found.sin6_scope_id).into(),
            ))
        }
        libc::AF_UNIX => {
            // SAFETY: promised by the caller.
            let found = unsafe { at.cast::<libc::sockaddr_un>().read_unaligned() };
            let name = found.sun_path.map(|char| char as u8);
            let name = &name[..length.saturating_sub(PATH_AT).min(name.len())];
            // A path ends at its NUL, and one at the front begins a name without a file.
            let end = match name.first() {
                Some(0) => name.len(),
                _ => name
                    .iter()
                    .position(|&byte| byte == 0)
                    .unwrap_or(name.len()),
            };
            Some(Address::Unix(name[..end].to_vec()))
        }
        _ => None,
    }
}

impl Address {
    pub fn family(&self) -> i32 {
        match self {
            Address::Inet(SocketAddr::V4(_)) => libc::AF_INET,
            Address::Inet(SocketAddr::V6(_)) => libc::AF_INET6,
            Address::Unix(_) => libc::AF_UNIX,
        }
    }

    pub fn port(&self) -> u16 {
        match self {
            Address::Inet(address) => address.port(),
            Address::Unix(_) => 0,
        }
    }

    pub fn raw(&self) -> Result<Raw, Errno> {
        // SAFETY: plain numbers in all three records, for which 0 is a value.
        match self {
            Address::Inet(SocketAddr::V4(address)) => {
                let mut record: libc::sockaddr_in = unsafe { zeroed() };
                record.sin_family = libc::AF_INET as libc::sa_family_t;
                record.sin_port = address.port().to_be();
                record.sin_addr.s_addr = u32::from(*address.ip()).to_be();
                Ok(Raw::of(record, size_of::<libc::sockaddr_in>()))
            }
            Address::Inet(SocketAddr::V6(address)) => {
                let mut record: libc::sockaddr_in6 = unsafe { zeroed() };
                record.sin6_family = libc::AF_INET6 as libc::sa_family_t;
                record.sin6_port = address.port().to_be();
                record.sin6_addr.s6_addr = address.ip().octets();
                record.sin6_scope_id = address.scope_id();
                Ok(Raw::of(record, size_of::<libc::sockaddr_in6>()))
            }
            Address::Unix(name) => {
                let mut record: libc::sockaddr_un = unsafe { zeroed() };
                record.sun_family = libc::AF_UNIX as libc::sa_family_t;
                let is_path = name.first() != Some(&0);
                if name.is_empty() || is_path && name.contains(&0) {
                    return Err(libc::EINVAL);
                }
                // The NUL behind a path belongs to it.
                let length = name.len() + usize::from(is_path);
                if length > record.sun_path.len() {
                    return Err(libc::ENAMETOOLONG);
                }
                for (to, &from) in record.sun_path.iter_mut().zip(name) {
                    *to = from as libc::c_char;
                }
                Ok(Raw::of(record, PATH_AT + length))
            }
        }
    }

    pub fn to_json(&self) -> Vec<u8> {
        let value = match self {
            Address::Inet(address) => json!({
                "address": address.ip().to_string(),
                "port": address.port(),
                "family": if address.is_ipv4() { "IPv4" } else { "IPv6" },
            }),
            Address::Unix(name) => {
                let path = String::from_utf8_lossy(name);
                json!({ "family": "Unix", "path": (!name.is_empty()).then_some(path) })
            }
        };
        value.to_string().into_bytes()
    }
}

/// How a message names an address.
impl std::fmt::Display for Address {
    fn fmt(&self, to: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Address::Inet(address) => address.fmt(to),
            Address::Unix(name) => String::from_utf8_lossy(name).fmt(to),
        }
    }
}

struct Found(*mut libc::addrinfo);

impl Drop for Found {
    fn drop(&mut self) {
        // SAFETY: a list from `getaddrinfo` that nothing uses any more.
        unsafe { libc::freeaddrinfo(self.0) };
    }
}

/// What a lookup asks for.
#[derive(Clone, Copy, Default)]
pub struct Wanted {
    /// 4, 6, or 0 for both.
    pub family: i32,
    /// `AI_V4MAPPED`, `AI_ALL` and `AI_ADDRCONFIG`, with the numbers that Node has for them.
    pub hints: i32,
    pub port: u16,
}

const V4MAPPED: i32 = 8;
const ALL: i32 = 16;
const ADDRCONFIG: i32 = 32;

/// The addresses of `host` in the resolver's order, never none. An address stands for itself.
/// Waits for the name server.
pub fn lookup(host: &str, wanted: Wanted) -> Result<Vec<SocketAddr>, Failure> {
    if let Some(ip) = literal(host)
        && (wanted.family == 0 || wanted.family == family_of(ip))
    {
        return Ok(vec![SocketAddr::new(ip, wanted.port)]);
    }
    let invalid = |message: &str| {
        Failure::type_error(message, "EINVAL")
            .with_syscall("getaddrinfo")
            .with_hostname(host)
    };
    let name = CString::new(host).map_err(|_| invalid("hostname contains NUL"))?;
    // SAFETY: plain numbers and pointers, for which 0 is a value.
    let mut asked: libc::addrinfo = unsafe { zeroed() };
    asked.ai_socktype = libc::SOCK_STREAM;
    asked.ai_family = match wanted.family {
        0 => libc::AF_UNSPEC,
        4 => libc::AF_INET,
        6 => libc::AF_INET6,
        _ => return Err(invalid("invalid address family")),
    };
    for (hint, flag) in [
        (V4MAPPED, libc::AI_V4MAPPED),
        (ALL, libc::AI_ALL),
        (ADDRCONFIG, libc::AI_ADDRCONFIG),
    ] {
        if wanted.hints & hint != 0 {
            asked.ai_flags |= flag;
        }
    }
    if wanted.hints & !(V4MAPPED | ALL | ADDRCONFIG) != 0 {
        return Err(invalid("invalid resolver hints"));
    }
    let mut found = std::ptr::null_mut();
    // SAFETY: a string, a request and room for the answer, which all outlive the call.
    let code = unsafe { libc::getaddrinfo(name.as_ptr(), std::ptr::null(), &asked, &mut found) };
    if code != 0 {
        return Err(unknown_host(host, code));
    }
    let found = Found(found);
    let mut addresses = Vec::new();
    let mut next = found.0;
    while !next.is_null() {
        // SAFETY: an entry of the list, which lives as long as `found`.
        let entry = unsafe { &*next };
        // SAFETY: the entry says which address it has.
        let address =
            unsafe { address_at(entry.ai_addr, entry.ai_family, entry.ai_addrlen as usize) };
        if let Some(Address::Inet(mut address)) = address {
            address.set_port(wanted.port);
            addresses.push(address);
        }
        next = entry.ai_next;
    }
    if addresses.is_empty() {
        return Err(unknown_host(host, libc::EAI_NONAME));
    }
    Ok(addresses)
}

/// The number that Node has for a kind of address.
fn family_of(ip: IpAddr) -> i32 {
    if ip.is_ipv4() { 4 } else { 6 }
}

fn literal(host: &str) -> Option<IpAddr> {
    let inner = host
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'));
    inner.unwrap_or(host).parse().ok()
}

/// Whether `host` always means this computer, whatever a name server says.
pub fn is_this_computer(host: &str) -> bool {
    match literal(host) {
        Some(ip) => ip.is_loopback() || ip.is_unspecified(),
        None => host == "localhost" || host.ends_with(".localhost"),
    }
}

/// The most bytes that a name can have in a question to a name server, and each of its parts.
const LONGEST_NAME: usize = 253;
const LONGEST_LABEL: usize = 63;

/// Whether a name server can be asked for `host`.
pub fn fits_name_server(host: &str) -> bool {
    let name = host.strip_suffix('.').unwrap_or(host);
    name.len() <= LONGEST_NAME && name.split('.').all(|label| label.len() <= LONGEST_LABEL)
}

fn unknown_host(host: &str, code: i32) -> Failure {
    let name = match code {
        libc::EAI_NONAME | libc::EAI_NODATA => {
            let message = format!("getaddrinfo ENOTFOUND {host}");
            return Failure::new("Error", message, Some("ENOTFOUND"))
                .with_syscall("getaddrinfo")
                .with_hostname(host);
        }
        libc::EAI_AGAIN => "EAI_AGAIN",
        libc::EAI_BADFLAGS => "EAI_BADFLAGS",
        libc::EAI_FAIL => "EAI_FAIL",
        libc::EAI_FAMILY => "EAI_FAMILY",
        libc::EAI_MEMORY => "EAI_MEMORY",
        _ => "EAI_SYSTEM",
    };
    // SAFETY: answers a string that is never freed.
    let detail = unsafe { CStr::from_ptr(libc::gai_strerror(code)) }.to_string_lossy();
    let message = format!("getaddrinfo {name} {host}: {detail}");
    Failure::new("Error", message, Some(name))
        .with_syscall("getaddrinfo")
        .with_hostname(host)
}

/// What a lookup answers.
pub fn found_json(addresses: &[SocketAddr]) -> Vec<u8> {
    let list: Vec<Value> = addresses
        .iter()
        .map(|address| {
            let ip = address.ip();
            json!({ "address": ip.to_string(), "family": family_of(ip) })
        })
        .collect();
    Value::Array(list).to_string().into_bytes()
}
