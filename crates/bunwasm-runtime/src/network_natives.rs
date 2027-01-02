//! The network natives of `net.js` and its neighbours, over `bunwasm_net`: its numbers and texts as
//! they are, and bytes as a Uint8Array.
use bunwasm_net::{self as net, Upload};

use crate::data::{Args, NativeResult, Val};
use crate::natives::Table;
use crate::process_natives::subscriptions;

const DEFAULT_READ_BYTES: f64 = 65536.0;

/// The text, or the negative code instead.
fn text(result: Result<Vec<u8>, i32>) -> NativeResult {
    Ok(result.map_or_else(Val::from, |bytes| {
        String::from_utf8_lossy(&bytes).into_owned().into()
    }))
}

/// 0 at the end.
fn read(args: Args<'_>) -> NativeResult {
    let handle = args.i32(0)?;
    let room = args.opt_num(1).unwrap_or(DEFAULT_READ_BYTES).max(1.0) as usize;
    let mut bytes = vec![0; room];
    let count = net::with(|net| net.read(handle, &mut bytes));
    if count <= 0 {
        return Ok(count.into());
    }
    bytes.truncate(count as usize);
    Ok(Val::Bytes(bytes))
}

fn fetch(args: Args<'_>, body: Upload) -> NativeResult {
    let meta = args.str(0)?.as_bytes();
    Ok(net::with(|net| net.fetch(meta, body)).into())
}

pub fn install(t: &mut Table) {
    // What to wait for, as `procPoll` takes it.
    t.add("hostWants", |a| {
        let (handle, writes) = (a.i32(0)?, a.bool(1));
        Ok(subscriptions(&net::with(|net| {
            net.wait_for(handle, writes)
        })))
    });
    t.add("hostFetch", |a| {
        let body = if a.is_missing(1) { &[] } else { a.bytes(1)? };
        fetch(a, Upload::Whole(body.to_vec()))
    });
    // `hostWrite` and `hostShutdown` send the body of this one.
    t.add("hostFetchStream", |a| fetch(a, Upload::Written));
    t.add("hostFetchHead", |a| {
        let handle = a.i32(0)?;
        text(net::with(|net| net.fetch_head(handle)))
    });
    t.add("hostLookup", |a| {
        let (name, family, hints) = (a.str(0)?, a.i32(1)?, a.i32(2)?);
        text(net::with(|net| net.lookup(name, family, hints)))
    });
    t.add("hostError", |a| {
        let handle = a.i32(0)?;
        text(net::with(|net| net.error(handle)))
    });
    t.add("hostLocalAddr", |a| {
        let handle = a.i32(0)?;
        text(net::with(|net| net.local_addr(handle)))
    });
    t.add("hostPeerAddr", |a| {
        let handle = a.i32(0)?;
        text(net::with(|net| net.peer_addr(handle)))
    });
    t.add("hostRead", read);
    t.add("hostWrite", |a| {
        let (handle, bytes) = (a.i32(0)?, a.bytes(1)?);
        Ok(net::with(|net| net.write(handle, bytes)).into())
    });
    t.add("hostShutdown", |a| {
        let handle = a.i32(0)?;
        Ok(net::with(|net| net.shutdown(handle)).into())
    });
    t.add("hostClose", |a| {
        let handle = a.i32(0)?;
        Ok(net::with(|net| net.close(handle)).into())
    });
    t.add("hostListen", |a| {
        let (host, port) = (a.str(0)?, a.i32(1)?);
        Ok(net::with(|net| net.listen(host, port)).into())
    });
    // The socket's file goes when the server closes.
    t.add("hostListenPath", |a| {
        let path = a.str(0)?;
        Ok(net::with(|net| net.listen_path(path, true)).into())
    });
    t.add("hostLocalPort", |a| {
        let handle = a.i32(0)?;
        Ok(net::with(|net| net.local_port(handle)).into())
    });
    t.add("hostAccept", |a| {
        let listener = a.i32(0)?;
        Ok(net::with(|net| net.accept(listener)).into())
    });
    t.add("hostConnect", |a| {
        let (host, port) = (a.str(0)?, a.i32(1)?);
        Ok(net::with(|net| net.connect(host, port)).into())
    });
    t.add("hostConnectPath", |a| {
        let path = a.str(0)?;
        Ok(net::with(|net| net.connect_path(path)).into())
    });
}
