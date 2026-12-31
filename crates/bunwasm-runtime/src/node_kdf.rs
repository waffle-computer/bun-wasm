//! node:crypto's memory-hard key derivations, as in Bun's `Scrypt` and `Argon2`
//! (`src/runtime/node/node_crypto_binding.rs`): scrypt on BoringSSL and argon2 on the
//! `rust-argon2` that `Bun.password` uses. `js/node_kdf.ts` checks the arguments.

use std::ptr;

use bunwasm_crypto_sys::node::{EVP_PBE_scrypt, EVP_PBE_validate_scrypt_params};

use crate::data::{Args, NativeError, NativeResult, Val};
use crate::natives::Table;
use crate::node_cipher::clear_errors;

const SUCCESS: i32 = 1;

/// The numbers `js/node_kdf.ts` passes for Bun's `kArgon2Types`.
const ARGON2_VARIANTS: [argon2::Variant; 3] = [
    argon2::Variant::Argon2d,
    argon2::Variant::Argon2i,
    argon2::Variant::Argon2id,
];

#[derive(Clone, Copy)]
struct ScryptCost {
    n: u64,
    r: u64,
    p: u64,
    max_memory: usize,
}

impl ScryptCost {
    fn read(a: &Args, first: usize) -> Result<Self, NativeError> {
        Ok(Self {
            n: a.num(first)? as u64,
            r: a.num(first + 1)? as u64,
            p: a.num(first + 2)? as u64,
            max_memory: a.num(first + 3)? as usize,
        })
    }

    fn is_valid(self) -> bool {
        // SAFETY: BoringSSL reads no password, salt or output of length zero.
        let result = unsafe {
            EVP_PBE_validate_scrypt_params(
                ptr::null(),
                0,
                ptr::null(),
                0,
                self.n,
                self.r,
                self.p,
                self.max_memory,
                ptr::null_mut(),
                0,
            )
        };
        clear_errors();
        result == SUCCESS
    }
}

fn zeroed(len: usize) -> Result<Vec<u8>, NativeError> {
    let mut out = Vec::new();
    out.try_reserve_exact(len)
        .map_err(|_| NativeError::range_error("Out of memory"))?;
    out.resize(len, 0);
    Ok(out)
}

/// `None` when BoringSSL cannot derive the key.
fn scrypt(
    password: &[u8],
    salt: &[u8],
    cost: ScryptCost,
    len: usize,
) -> Result<Option<Vec<u8>>, NativeError> {
    let mut key = zeroed(len)?;
    if len == 0 {
        return Ok(Some(key));
    }
    // SAFETY: the three slices are live for the lengths given with them.
    let result = unsafe {
        EVP_PBE_scrypt(
            password.as_ptr().cast(),
            password.len(),
            salt.as_ptr(),
            salt.len(),
            cost.n,
            cost.r,
            cost.p,
            cost.max_memory,
            key.as_mut_ptr(),
            key.len(),
        )
    };
    clear_errors();
    Ok((result == SUCCESS).then_some(key))
}

/// (variant, message, nonce, secret, associated data, lanes, tag length, KiB, passes);
/// null when the memory cannot be allocated.
fn argon2_hash(a: &Args) -> NativeResult {
    let variant = *ARGON2_VARIANTS
        .get(a.num(0)? as usize)
        .ok_or_else(|| NativeError::type_error("Unknown argon2 type"))?;
    let memory = a.num(7)? as u32;
    if crate::password::ensure_memory(memory).is_err() {
        return Ok(Val::Null);
    }
    let config = argon2::Config {
        ad: a.bytes(4)?,
        secret: a.bytes(3)?,
        hash_length: a.num(6)? as u32,
        lanes: a.num(5)? as u32,
        mem_cost: memory,
        time_cost: a.num(8)? as u32,
        thread_mode: argon2::ThreadMode::Sequential,
        variant,
        version: argon2::Version::Version13,
    };
    let key = argon2::hash_raw(a.bytes(1)?, a.bytes(2)?, &config);
    Ok(key.map_or(Val::Null, Val::Bytes))
}

pub(crate) fn install(t: &mut Table) {
    // (N, r, p, maxmem)
    t.add("nodeCrypto.scryptValid", |a| {
        Ok(Val::Bool(ScryptCost::read(&a, 0)?.is_valid()))
    });
    // (password, salt, N, r, p, maxmem, keylen)
    t.add("nodeCrypto.scrypt", |a| {
        let key = scrypt(
            a.bytes(0)?,
            a.bytes(1)?,
            ScryptCost::read(&a, 2)?,
            a.num(6)? as usize,
        )?;
        Ok(key.map_or(Val::Null, Val::Bytes))
    });
    t.add("nodeCrypto.argon2", |a| argon2_hash(&a));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    fn cost(n: u64, r: u64, p: u64) -> ScryptCost {
        ScryptCost {
            n,
            r,
            p,
            max_memory: 32 * 1024 * 1024,
        }
    }

    // RFC 7914, section 12.
    #[test]
    fn scrypt_matches_the_rfc() {
        let key = scrypt(b"", b"", cost(16, 1, 1), 64).unwrap().unwrap();
        assert!(hex(&key).starts_with("77d6576238657b203b19ca42c18a0497f16b4844e3074ae8"));
        assert!(cost(16384, 8, 1).is_valid());
        assert!(!cost(15, 8, 1).is_valid());
        assert!(!cost(1 << 20, 8, 1).is_valid());
    }

    // RFC 9106, section 5.3.
    #[test]
    fn argon2id_matches_the_rfc() {
        let key = argon2_hash(&Args(&[
            Val::Num(2.0),
            Val::Bytes(vec![1; 32]),
            Val::Bytes(vec![2; 16]),
            Val::Bytes(vec![3; 8]),
            Val::Bytes(vec![4; 12]),
            Val::Num(4.0),
            Val::Num(32.0),
            Val::Num(32.0),
            Val::Num(3.0),
        ]))
        .unwrap();
        let Val::Bytes(key) = key else { panic!() };
        assert_eq!(
            hex(&key),
            "0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659"
        );
    }
}
