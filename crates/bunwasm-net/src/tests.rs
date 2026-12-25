//! Everything over sockets of this computer, natively.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::{Duration, Instant};

use super::*;

/// Calls `f` until it stops returning AGAIN and LATER, polling in between.
pub fn wait(net: &mut Net, mut f: impl FnMut(&mut Net) -> i32) -> i32 {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let result = f(net);
        if !matches!(result, AGAIN | LATER) {
            return result;
        }
        assert!(Instant::now() < deadline, "timed out waiting");
        net.poll(if result == AGAIN { 1000 } else { 10 });
    }
}

pub fn json(answer: Result<Vec<u8>, i32>) -> serde_json::Value {
    serde_json::from_slice(&answer.expect("bytes")).unwrap()
}

pub fn read_all(net: &mut Net, handle: i32) -> Vec<u8> {
    let mut out = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        match wait(net, |net| net.read(handle, &mut buf)) {
            0 => return out,
            n if n > 0 => out.extend_from_slice(&buf[..n as usize]),
            n => panic!("read failed: {n}"),
        }
    }
}

#[test]
fn listen_accept_echo_and_close() {
    let mut net = Net::default();
    let listener = net.listen("127.0.0.1", 0);
    assert!(listener > 0);
    let port = net.local_port(listener) as u16;

    let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
    let conn = wait(&mut net, |net| net.accept(listener));
    assert!(conn > 0);
    let peer = json(net.peer_addr(conn));
    assert_eq!(peer["address"], "127.0.0.1");
    assert_eq!(peer["family"], "IPv4");

    client.write_all(b"ping").unwrap();
    let mut buf = [0u8; 16];
    let n = wait(&mut net, |net| net.read(conn, &mut buf));
    assert_eq!(&buf[..n as usize], b"ping");

    assert_eq!(net.write(conn, b"pong"), 4);
    assert_eq!(net.close(conn), 0);
    assert_eq!(net.read(conn, &mut buf), BADF);
    let mut reply = Vec::new();
    client.read_to_end(&mut reply).unwrap();
    assert_eq!(reply, b"pong");

    // Closing the listener frees the port: new connections are refused.
    assert_eq!(net.close(listener), 0);
    assert!(TcpStream::connect(("127.0.0.1", port)).is_err());
    assert_eq!(net.close(listener), BADF);
}

#[test]
fn listen_reports_address_in_use() {
    let mut net = Net::default();
    let first = net.listen("127.0.0.1", 0);
    let port = net.local_port(first);
    assert_eq!(net.listen("127.0.0.1", port), ERROR);
    let error = json(net.error(0));
    assert_eq!(error["code"], "EADDRINUSE");
    assert_eq!(
        error["message"],
        format!("Failed to start server. Is port {port} in use?")
    );
}

#[test]
fn connect_write_backpressure_and_refused() {
    let mut net = Net::default();
    let listener = net.listen("127.0.0.1", 0);
    let port = net.local_port(listener);
    let conn = net.connect("127.0.0.1", port);
    let server = wait(&mut net, |net| net.accept(listener));

    // Writes return AGAIN until connected, then queue until the high-water
    // mark (the server side doesn't read yet, so the kernel buffers fill up).
    let chunk = vec![7u8; 256 * 1024];
    let mut sent = 0usize;
    let mut again_after_connect = false;
    while !again_after_connect {
        match net.write(conn, &chunk) {
            AGAIN if sent > 0 => again_after_connect = true,
            AGAIN => {
                net.poll(100);
            }
            n => sent += n as usize,
        }
    }
    assert!(sent >= 1 << 20, "queued {sent}");
    assert_eq!(net.close(conn), 0);
    assert_eq!(read_all(&mut net, server).len(), sent);

    let refused = net.connect("127.0.0.1", 9);
    assert_eq!(wait(&mut net, |net| net.write(refused, b"x")), ERROR);
    let error = json(net.error(refused));
    assert_eq!(error["code"], "ECONNREFUSED");
    assert_eq!(error["message"], "connect ECONNREFUSED 127.0.0.1:9");
}

/// A port where so many clients wait that further connections stay on their way.
fn full_port(net: &mut Net) -> i32 {
    let listener = net.listen("127.0.0.1", 0);
    let port = net.local_port(listener);
    let Some(Handle::Listener(listener)) = net.handles.get(&listener) else {
        unreachable!("a listener")
    };
    // SAFETY: takes numbers. From now on one client may wait.
    assert_eq!(
        unsafe { libc::listen(listener.socket().descriptor(), 0) },
        0
    );
    for _ in 0..4 {
        net.connect("127.0.0.1", port);
    }
    std::thread::sleep(Duration::from_millis(100));
    port
}

/// It runs in a process with one thread, as a guest has. The signal of a child goes to any thread otherwise.
#[test]
fn a_child_that_ends_makes_no_connection() {
    fn check() {
        let mut net = Net::default();
        let port = full_port(&mut net);
        let connection = net.connect("127.0.0.1", port);
        assert_eq!(net.write(connection, &[]), AGAIN);
        let child = bunwasm_process::spawn(&bunwasm_process::Program {
            file: "/bin/true",
            search: None,
            argv: &["true".to_owned()],
            env: &[],
            cwd: ".",
            descriptors: &[bunwasm_process::Source::Nothing; 3],
            detached: false,
        });
        assert!(child.is_ok());
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(net.write(connection, &[]), AGAIN);
    }
    // SAFETY: the child runs only `check` and leaves without the parent's exit handlers.
    let pid = unsafe { libc::fork() };
    if pid == 0 {
        let failed = std::panic::catch_unwind(check).is_err();
        // SAFETY: ends the child.
        unsafe { libc::_exit(i32::from(failed)) };
    }
    let mut status = 0;
    // SAFETY: room for a number.
    assert_eq!(unsafe { libc::waitpid(pid, &mut status, 0) }, pid);
    assert_eq!(status, 0);
}

pub fn whole(bytes: &[u8]) -> Upload {
    Upload::Whole(bytes.to_vec())
}

/// A one-shot HTTP server on a loopback port; returns the port.
fn http_server(response: &'static [u8]) -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buf = [0u8; 4096];
        let _ = stream.read(&mut buf);
        stream.write_all(response).unwrap();
    });
    port
}

/// The head of the answer, or what became of the request.
pub fn answer(net: &mut Net, fetch: i32) -> Result<serde_json::Value, serde_json::Value> {
    match wait(net, |net| fetch_head_ready(net, fetch)) {
        0 => Ok(json(net.fetch_head(fetch))),
        _ => Err(json(net.error(fetch))),
    }
}

#[test]
fn fetch_reports_the_reason_phrase_and_how_the_body_is_packed() {
    let port = http_server(
        b"HTTP/1.1 418 I'm a Teapot\r\nContent-Encoding: GZip\r\nContent-Length: 6\r\n\r\npacked",
    );
    let mut net = Net::default();
    let meta =
        format!(r#"{{"method":"GET","url":"http://127.0.0.1:{port}/x","headers":[["x-a","1"]]}}"#);
    let handle = net.fetch(meta.as_bytes(), whole(b""));
    let head = answer(&mut net, handle).unwrap();
    assert_eq!(head["status"], 418);
    assert_eq!(head["statusText"], "I'm a Teapot");
    assert_eq!(head["redirected"], false);
    assert_eq!(head["bodyEncoding"], "gzip");
    assert_eq!(read_all(&mut net, handle), b"packed");
    assert_eq!(net.close(handle), 0);
}

pub fn fetch_head_ready(net: &mut Net, fetch: i32) -> i32 {
    net.fetch_head(fetch).map_or_else(|code| code, |_| 0)
}

fn waiting_fetch(net: &mut Net) -> (i32, i32, i32) {
    let listener = net.listen("127.0.0.1", 0);
    assert!(listener > 0);
    let port = net.local_port(listener);
    let meta = format!(r#"{{"url":"http://127.0.0.1:{port}/"}}"#);
    let fetch = net.fetch(meta.as_bytes(), whole(b""));
    assert!(fetch > 0);
    // Asking for the answer is what connects and sends the request.
    let asked = |net: &mut Net| assert!(matches!(net.fetch_head(fetch), Err(AGAIN)));
    let peer = wait(net, |net| {
        asked(net);
        net.accept(listener)
    });
    assert!(peer > 0);
    let mut request = Vec::new();
    let mut buf = [0u8; 4096];
    while !request.windows(4).any(|bytes| bytes == b"\r\n\r\n") {
        let count = wait(net, |net| {
            asked(net);
            net.read(peer, &mut buf)
        });
        assert!(count > 0);
        request.extend_from_slice(&buf[..count as usize]);
    }
    (fetch, listener, peer)
}

/// Keep the peer open without a complete response, then close only the fetch
/// handle. The peer must observe EOF before it sends any more response bytes.
fn assert_fetch_abort_disconnects(after_headers: bool) {
    let mut net = Net::default();
    let (fetch, listener, peer) = waiting_fetch(&mut net);
    let mut buf = [0u8; 4096];
    if after_headers {
        let headers = b"HTTP/1.1 200 OK\r\nContent-Length: 1024\r\n\r\n";
        assert_eq!(net.write(peer, headers), headers.len() as i32);
        assert_eq!(wait(&mut net, |net| fetch_head_ready(net, fetch)), 0);
    }
    assert_eq!(net.close(fetch), 0);
    assert_eq!(wait(&mut net, |net| net.read(peer, &mut buf)), 0);
    assert_eq!(net.close(fetch), BADF);
    assert_eq!(net.close(peer), 0);
    assert_eq!(net.close(listener), 0);
    assert!(net.handles.is_empty());
}

#[test]
fn fetch_abort_disconnects_before_response_headers() {
    assert_fetch_abort_disconnects(false);
}

#[test]
fn fetch_abort_disconnects_during_response_body_read() {
    assert_fetch_abort_disconnects(true);
}

#[test]
fn fetch_abort_does_not_cancel_another_pending_request() {
    let mut net = Net::default();
    let (cancelled, first_listener, first_peer) = waiting_fetch(&mut net);
    let (active, second_listener, second_peer) = waiting_fetch(&mut net);
    let mut buf = [0u8; 4096];
    assert_eq!(net.close(cancelled), 0);
    assert_eq!(wait(&mut net, |net| net.read(first_peer, &mut buf)), 0);
    assert!(matches!(net.fetch_head(active), Err(AGAIN)));
    let response = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok";
    assert_eq!(net.write(second_peer, response), response.len() as i32);
    assert_eq!(wait(&mut net, |net| fetch_head_ready(net, active)), 0);
    assert_eq!(json(net.fetch_head(active))["status"], 200);
    assert_eq!(read_all(&mut net, active), b"ok");
    for handle in [
        active,
        first_peer,
        second_peer,
        first_listener,
        second_listener,
    ] {
        assert_eq!(net.close(handle), 0);
    }
    assert!(net.handles.is_empty());
}

/// A one-shot server that records the request until `complete` says it has
/// all of it, then sends `response`. The thread returns what it recorded.
fn recording_server(
    complete: fn(&[u8]) -> bool,
    response: &'static [u8],
) -> (u16, std::thread::JoinHandle<Vec<u8>>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let thread = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut recorded = Vec::new();
        let mut buf = [0u8; 4096];
        while !complete(&recorded) {
            let count = stream.read(&mut buf).unwrap();
            assert!(count > 0, "the client closed early: {recorded:?}");
            recorded.extend_from_slice(&buf[..count]);
        }
        stream.write_all(response).unwrap();
        recorded
    });
    (port, thread)
}

fn request_body(recorded: &[u8]) -> (String, String) {
    let text = String::from_utf8_lossy(recorded).into_owned();
    let end = text.find("\r\n\r\n").expect("a request head");
    (
        text[..end].to_ascii_lowercase(),
        text[end + 4..].to_string(),
    )
}

/// Writes `chunks` to a `fetch_stream` handle, ends the body and returns the head.
fn stream_upload(net: &mut Net, handle: i32, chunks: &[&[u8]]) -> serde_json::Value {
    for chunk in chunks {
        assert_eq!(
            wait(net, |net| net.write(handle, chunk)),
            chunk.len() as i32
        );
    }
    assert_eq!(net.shutdown(handle), 0);
    assert_eq!(wait(net, |net| fetch_head_ready(net, handle)), 0);
    json(net.fetch_head(handle))
}

#[test]
fn fetch_stream_sends_each_write_as_one_chunk_and_skips_empty_writes() {
    let ok = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok";
    let (port, server) = recording_server(|bytes| bytes.ends_with(b"0\r\n\r\n"), ok);
    let mut net = Net::default();
    let meta = format!(r#"{{"method":"POST","url":"http://127.0.0.1:{port}/"}}"#);
    let handle = net.fetch(meta.as_bytes(), Upload::Written);
    assert!(handle > 0);
    let head = stream_upload(&mut net, handle, &[b"", b"AAAA", b"", b"BBBB"]);
    assert_eq!(head["status"], 200);
    assert_eq!(read_all(&mut net, handle), b"ok");
    assert_eq!(net.write(handle, b"late"), ERROR);
    let (head, body) = request_body(&server.join().unwrap());
    assert!(head.contains("transfer-encoding: chunked"), "{head}");
    assert!(!head.contains("content-length"), "{head}");
    assert_eq!(body, "4\r\nAAAA\r\n4\r\nBBBB\r\n0\r\n\r\n");
    assert_eq!(net.close(handle), 0);
}

#[test]
fn fetch_stream_keeps_the_callers_content_length() {
    let ok = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok";
    let (port, server) = recording_server(|bytes| bytes.ends_with(b"AAAABBBB"), ok);
    let mut net = Net::default();
    let meta = format!(
        r#"{{"method":"POST","url":"http://127.0.0.1:{port}/","headers":[["content-length","8"]]}}"#
    );
    let handle = net.fetch(meta.as_bytes(), Upload::Written);
    let head = stream_upload(&mut net, handle, &[b"AAAA", b"", b"BBBB"]);
    assert_eq!(head["status"], 200);
    let (head, body) = request_body(&server.join().unwrap());
    assert!(head.contains("content-length: 8"), "{head}");
    assert!(!head.contains("transfer-encoding"), "{head}");
    assert_eq!(body, "AAAABBBB");
    assert_eq!(net.close(handle), 0);
}

#[test]
fn fetch_stream_rejects_a_body_that_does_not_match_its_content_length() {
    // (declared length, bytes produced when the request fails, whether "bc" may reach the wire)
    for (declared, produced, sends_all) in [(2, 3, false), (5, 3, true)] {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut recorded = Vec::new();
            let _ = stream.read_to_end(&mut recorded);
            recorded
        });
        let mut net = Net::default();
        let meta = format!(
            r#"{{"method":"POST","url":"http://127.0.0.1:{port}/","headers":[["content-length","{declared}"]]}}"#
        );
        let handle = net.fetch(meta.as_bytes(), Upload::Written);
        assert_eq!(net.write(handle, b"a"), 1);
        assert_eq!(net.write(handle, b"bc"), 2);
        assert_eq!(net.shutdown(handle), 0);
        assert_eq!(wait(&mut net, |net| fetch_head_ready(net, handle)), ERROR);
        let error = json(net.error(handle));
        assert_eq!(error["name"], "Error", "{error}");
        assert_eq!(error["code"], "ERR_HTTP_CONTENT_LENGTH_MISMATCH", "{error}");
        assert_eq!(
            error["message"],
            format!(
                "Request body of {produced} bytes does not match the Content-Length of {declared}"
            )
        );
        assert_eq!(net.close(handle), 0);
        // The chunk past the declared length is never sent.
        let recorded = String::from_utf8_lossy(&server.join().unwrap()).into_owned();
        assert!(sends_all || !recorded.contains("bc"), "{recorded}");
    }
}

#[test]
fn fetch_stream_reports_backpressure_until_the_body_is_sent() {
    // Nobody reads the upload, so the queue fills and `write` asks the guest to wait.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let mut net = Net::default();
    let meta = format!(r#"{{"method":"PUT","url":"http://127.0.0.1:{port}/"}}"#);
    let handle = net.fetch(meta.as_bytes(), Upload::Written);
    let chunk = vec![b'x'; 64 * 1024];
    let mut accepted = 0usize;
    while net.write(handle, &chunk) != AGAIN {
        accepted += chunk.len();
        assert!(accepted <= 64 << 20, "write never reported backpressure");
    }
    assert_eq!(net.close(handle), 0);
    drop(listener);
}

#[test]
fn fetch_stream_follows_only_a_303_redirect() {
    let moved = b"HTTP/1.1 307 Temporary Redirect\r\nLocation: /next\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    let (port, _server) = recording_server(|bytes| bytes.ends_with(b"0\r\n\r\n"), moved);
    let mut net = Net::default();
    let meta = format!(r#"{{"method":"POST","url":"http://127.0.0.1:{port}/start"}}"#);
    let handle = net.fetch(meta.as_bytes(), Upload::Written);
    assert_eq!(net.write(handle, b"data"), 4);
    assert_eq!(net.shutdown(handle), 0);
    assert_eq!(wait(&mut net, |net| fetch_head_ready(net, handle)), ERROR);
    let error = json(net.error(handle));
    assert_eq!(
        error["message"],
        "Request body is a ReadableStream and cannot be replayed for this redirect"
    );
    assert!(
        error.get("code").is_none_or(|code| code.is_null()),
        "{error}"
    );
    assert_eq!(net.close(handle), 0);

    // A fetch with a buffered body takes no writes.
    let buffered = net.fetch(br#"{"url":"http://127.0.0.1:9/"}"#, whole(b""));
    assert_eq!(net.write(buffered, b"x"), BADF);
    assert_eq!(net.shutdown(buffered), BADF);
    assert_eq!(net.close(buffered), 0);
}

#[test]
fn fetch_sends_no_fragment_and_reads_header_bytes_as_latin1() {
    let response = b"HTTP/1.1 200 OK\r\nX-Name: caf\xc3\xa9 \xe9\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    let (port, server) = recording_server(|bytes| bytes.ends_with(b"\r\n\r\n"), response);
    let mut net = Net::default();
    let fragment = "f".repeat(70_000);
    let meta = format!(r#"{{"url":"http://127.0.0.1:{port}/path?q=1#{fragment}"}}"#);
    let handle = net.fetch(meta.as_bytes(), whole(b""));
    assert_eq!(wait(&mut net, |net| fetch_head_ready(net, handle)), 0);
    let head = json(net.fetch_head(handle));
    assert_eq!(
        head["url"],
        format!("http://127.0.0.1:{port}/path?q=1#{fragment}")
    );
    assert_eq!(head["redirected"], false);
    let name = head["headers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|pair| pair[0] == "x-name")
        .map(|pair| pair[1].clone());
    assert_eq!(name.unwrap(), "caf\u{c3}\u{a9} \u{e9}");
    let (request, _) = request_body(&server.join().unwrap());
    assert!(request.starts_with("get /path?q=1 http/1.1"), "{request}");
    assert_eq!(net.close(handle), 0);
}

#[test]
fn fetch_errors() {
    let mut net = Net::default();
    let handle = net.fetch(br#"{"url":"http://127.0.0.1:9/"}"#, whole(b""));
    assert!(handle > 0);
    let error = answer(&mut net, handle).unwrap_err();
    assert_eq!(error["code"], "ECONNREFUSED");
    let message = "ECONNREFUSED: Unable to connect. Is the computer able to access the url?";
    assert_eq!(error["message"], message);

    assert_eq!(net.fetch(br#"{"url":"ftp://x/"}"#, whole(b"")), ERROR);
    assert_eq!(json(net.error(0))["code"], "ERR_INVALID_ARG_VALUE");
}

/// The head of a fetch from a one-shot server: `Ok(head)` or `Err(error)`.
fn fetch_once(
    response: &'static [u8],
    redirect: &str,
) -> Result<serde_json::Value, serde_json::Value> {
    let port = http_server(response);
    let mut net = Net::default();
    let meta = format!(r#"{{"url":"http://127.0.0.1:{port}/start","redirect":"{redirect}"}}"#);
    let handle = net.fetch(meta.as_bytes(), whole(b""));
    assert!(handle > 0);
    answer(&mut net, handle)
}

#[test]
fn fetch_reports_malformed_responses_with_buns_codes() {
    let cases: [(&[u8], &str); 4] = [
        (b"HTTP/1.1 302 Found\r\nLocation: /a\x0bb\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", "Malformed_HTTP_Response"),
        (b"HTTP/1.1 302 Found\r\nLocation: /a\x7fb\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", "Malformed_HTTP_Response"),
        (b"HTTP/1.1 200 OK\r\nSet-Cookie: sid=1;\r\n Secure; HttpOnly\r\nContent-Length: 2\r\n\r\nok", "Malformed_HTTP_Response"),
        (b"HTTP/1.1 200 OK\r\nContent-Length: 1_0\r\nConnection: close\r\n\r\n0123456789", "InvalidContentLength"),
    ];
    for (response, code) in cases {
        let error = fetch_once(response, "follow").expect_err("a malformed response is rejected");
        assert_eq!(error["code"], code, "{error}");
        let message = error["message"].as_str().unwrap();
        assert!(
            message.starts_with(&format!("{code} fetching \"http://127.0.0.1:")),
            "{message}"
        );
    }
}

#[test]
fn fetch_redirect_error_rejects_only_redirect_statuses() {
    for status in [301, 302, 303, 307, 308] {
        let response =
            format!("HTTP/1.1 {status} X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        let error = fetch_once(Box::leak(response.into_bytes().into_boxed_slice()), "error")
            .expect_err("a redirect status is rejected");
        assert_eq!(error["code"], "UnexpectedRedirect", "{status}");
    }
    for status in [300, 304, 305, 306] {
        let response = format!(
            "HTTP/1.1 {status} X\r\nLocation: /elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        let head = fetch_once(Box::leak(response.into_bytes().into_boxed_slice()), "error")
            .expect("a 3xx that is not a redirect is returned");
        assert_eq!(head["status"], status);
    }
}

#[test]
fn fetch_rejects_a_redirect_to_a_non_http_scheme() {
    for location in ["file:/etc/hosts", "file:hosts", "data:text/plain,hi"] {
        let response = format!(
            "HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        let error = fetch_once(
            Box::leak(response.into_bytes().into_boxed_slice()),
            "follow",
        )
        .expect_err("the redirect is not followed");
        assert_eq!(error["code"], "UnsupportedRedirectProtocol", "{location}");
    }
}

#[test]
fn a_lookup_keeps_the_family() {
    let mut net = Net::default();
    let local = json(net.lookup("localhost", 6, 0));
    let addresses = local.as_array().unwrap();
    assert!(!addresses.is_empty());
    assert!(addresses.iter().all(|address| address["family"] == 6));

    let found = json(net.lookup("10.1.2.3", 0, 0));
    assert_eq!(found[0]["address"], "10.1.2.3");
    assert_eq!(found[0]["family"], 4);
}

#[test]
fn a_failed_lookup_names_the_host_and_the_call() {
    let mut net = Net::default();
    let hostname = "bun-wasm-native-dns.invalid";
    assert_eq!(net.lookup(hostname, 0, 0), Err(ERROR));
    let error = json(net.error(0));
    assert_eq!(error["code"], "ENOTFOUND");
    assert_eq!(error["syscall"], "getaddrinfo");
    assert_eq!(error["hostname"], hostname);
}

#[test]
fn a_name_that_no_server_can_know_fails_in_the_lookup() {
    let mut net = Net::default();
    let hostname = format!("{}.com", "a".repeat(64));
    let meta = format!(r#"{{"url":"https://{hostname}/"}}"#);
    let handle = net.fetch(meta.as_bytes(), whole(b""));
    assert_eq!(net.fetch_head(handle), Err(ERROR));
    let error = json(net.error(handle));
    assert_eq!(error["name"], "TypeError");
    assert_eq!(error["code"], "ENOTFOUND");
    assert_eq!(error["hostname"], hostname);
}

/// A server that sends each part on its own, some time after the one before it.
fn slow_server(parts: &'static [&'static [u8]]) -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut request = [0u8; 4096];
        let _ = stream.read(&mut request);
        for part in parts {
            stream.write_all(part).unwrap();
            std::thread::sleep(Duration::from_millis(20));
        }
    });
    port
}

pub fn get(net: &mut Net, port: u16) -> i32 {
    net.fetch(
        format!(r#"{{"url":"http://127.0.0.1:{port}/"}}"#).as_bytes(),
        whole(b""),
    )
}

#[test]
fn a_chunked_body_may_be_cut_anywhere() {
    let port = slow_server(&[
        b"HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nTransfer-En",
        b"coding: chunked\r\n\r\n5;name=value\r",
        b"\nhel",
        b"lo\r",
        b"\nA\r\n, chunks..\r\n0\r\nx-trailer: 1\r\n",
        b"\r\n",
    ]);
    let mut net = Net::default();
    let handle = get(&mut net, port);
    assert_eq!(answer(&mut net, handle).unwrap()["status"], 200);
    assert_eq!(read_all(&mut net, handle), b"hello, chunks..");
}

#[test]
fn a_body_that_ends_too_early_is_a_failure() {
    let answers: [&[&[u8]]; 3] = [
        &[b"HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nshort"],
        &[b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n9\r\nshort"],
        &[b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nshortX"],
    ];
    for parts in answers {
        let mut net = Net::default();
        let handle = get(&mut net, slow_server(parts));
        answer(&mut net, handle).unwrap();
        let mut bytes = [0; 64];
        assert_eq!(wait(&mut net, |net| net.read(handle, &mut bytes)), 5);
        assert_eq!(
            wait(&mut net, |net| net.read(handle, &mut bytes)),
            ERROR,
            "{parts:?}"
        );
        assert_eq!(json(net.error(handle))["code"], "ECONNRESET");
    }
}

#[test]
fn a_body_without_a_length_goes_on_until_the_connection_ends() {
    let port = slow_server(&[b"HTTP/1.1 200 OK\r\n\r\nuntil ", b"the end"]);
    let mut net = Net::default();
    let handle = get(&mut net, port);
    answer(&mut net, handle).unwrap();
    assert_eq!(read_all(&mut net, handle), b"until the end");
}

#[test]
fn a_server_that_hangs_up_without_an_answer_is_a_failure() {
    let mut net = Net::default();
    let handle = get(&mut net, slow_server(&[b"HTTP/1.1 200"]));
    let error = answer(&mut net, handle).unwrap_err();
    assert_eq!(error["code"], "ECONNRESET");
}

pub struct Folder(std::path::PathBuf);

impl Folder {
    pub fn new(name: &str) -> Folder {
        let name = format!("bunwasm-net-{name}-{}", std::process::id());
        let path = std::env::temp_dir().join(name);
        std::fs::create_dir_all(&path).unwrap();
        Folder(path)
    }

    pub fn file(&self, name: &str) -> String {
        self.0.join(name).to_str().unwrap().to_owned()
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).ok();
    }
}

#[test]
fn a_server_at_a_path_removes_its_file_when_it_closes() {
    let folder = Folder::new("path");
    let path = folder.file("server");
    let mut net = Net::default();
    let listener = net.listen_path(&path, true);
    assert!(listener > 0);
    assert_eq!(json(net.local_addr(listener))["path"], path);
    assert_eq!(net.listen_path(&path, true), ERROR);
    assert_eq!(json(net.error(0))["code"], "EADDRINUSE");

    let client = net.connect_path(&path);
    assert_eq!(wait(&mut net, |net| net.write(client, b"hi")), 2);
    assert_eq!(json(net.peer_addr(client))["path"], path);
    let server = wait(&mut net, |net| net.accept(listener));
    // Nobody gave the client's end a name.
    let peer = json(net.peer_addr(server));
    assert_eq!(peer["family"], "Unix");
    assert!(peer["path"].is_null());
    assert_eq!(net.shutdown(client), 0);
    assert_eq!(read_all(&mut net, server), b"hi");

    assert_eq!(net.close(listener), 0);
    assert!(!std::path::Path::new(&path).exists());
    let late = net.connect_path(&path);
    assert_eq!(net.write(late, b""), ERROR);
    assert_eq!(json(net.error(late))["code"], "ENOENT");
}

#[test]
fn ports_that_do_not_exist_are_refused() {
    let mut net = Net::default();
    for port in [-1, 65_536] {
        assert_eq!(net.connect("127.0.0.1", port), ERROR);
        assert_eq!(json(net.error(0))["code"], "ERR_SOCKET_BAD_PORT");
        assert_eq!(net.listen("127.0.0.1", port), ERROR);
        assert_eq!(json(net.error(0))["code"], "ERR_SOCKET_BAD_PORT");
    }
}

/// Answers one request at a path, as the service of the page does. The thread returns what came.
fn service(path: &str, answer: &'static [u8]) -> std::thread::JoinHandle<String> {
    let listener = std::os::unix::net::UnixListener::bind(path).unwrap();
    std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut request = [0u8; 4096];
        let count = stream.read(&mut request).unwrap();
        stream.write_all(answer).unwrap();
        String::from_utf8_lossy(&request[..count]).into_owned()
    })
}

#[test]
fn requests_for_other_computers_go_to_the_service() {
    let folder = Folder::new("service");
    let path = folder.file("fetch.sock");
    let asked = service(
        &path,
        b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\ncontent-encoding: gzip\r\nx-fetch-url: https://example.test/end\r\nx-fetch-redirected: 1\r\n\r\n2\r\nok\r\n0\r\n\r\n",
    );
    let mut net = Net::with_service(&path);
    let meta = br#"{"url":"https://example.test/a?b#c","headers":[["x-a","1"],["X-Fetch-Redirect","manual"]],"credentialPolicy":"package"}"#;
    let handle = net.fetch(meta, whole(b""));
    let head = answer(&mut net, handle).unwrap();
    assert_eq!(head["url"], "https://example.test/end");
    assert_eq!(head["redirected"], true);
    // The body is unpacked by now, though the header still says how it came.
    assert_eq!(head["bodyEncoding"], serde_json::Value::Null);
    assert_eq!(
        head["headers"],
        serde_json::json!([["content-encoding", "gzip"]])
    );
    assert_eq!(read_all(&mut net, handle), b"ok");
    let asked = asked.join().unwrap();
    assert!(
        asked.starts_with("GET https://example.test/a?b HTTP/1.1\r\n"),
        "{asked}"
    );
    for line in [
        "Host: example.test",
        "x-fetch-redirect: follow",
        "x-fetch-credentials: package",
        "x-a: 1",
    ] {
        assert!(asked.contains(&format!("{line}\r\n")), "{line}: {asked}");
    }
    // What the program itself says to the service has no place in a script's headers.
    assert!(!asked.contains("X-Fetch-Redirect"), "{asked}");
}

#[test]
fn the_service_can_say_why_a_request_failed() {
    let folder = Folder::new("failure");
    let path = folder.file("fetch.sock");
    let failure = br#"HTTP/1.1 502 Bad Gateway
x-fetch-failure: {"name":"TypeError","message":"Failed to fetch caf\u00e9"}
content-length: 0

"#;
    let asked = service(&path, failure);
    let mut net = Net::with_service(&path);
    let handle = net.fetch(br#"{"url":"http://example.test/"}"#, whole(b""));
    let error = answer(&mut net, handle).unwrap_err();
    assert_eq!(error["message"], "Failed to fetch caf\u{e9}");
    asked.join().unwrap();
}

#[test]
fn a_redirect_drops_the_body_and_keeps_its_own_kind_of_header() {
    let next = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = next.local_addr().unwrap().port();
    let second = std::thread::spawn(move || {
        let (mut stream, _) = next.accept().unwrap();
        let mut request = [0u8; 4096];
        let count = stream.read(&mut request).unwrap();
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")
            .unwrap();
        String::from_utf8_lossy(&request[..count]).into_owned()
    });
    let moved = format!(
        "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{port}/next\r\nContent-Length: 0\r\n\r\n"
    );
    let first = http_server(Box::leak(moved.into_bytes().into_boxed_slice()));
    let mut net = Net::default();
    let meta = format!(
        r#"{{"method":"POST","url":"http://127.0.0.1:{first}/#part","headers":[["authorization","secret"],["content-type","text/plain"],["x-a","1"]]}}"#
    );
    let handle = net.fetch(meta.as_bytes(), whole(b"body"));
    let head = answer(&mut net, handle).unwrap();
    assert_eq!(head["redirected"], true);
    assert_eq!(head["url"], format!("http://127.0.0.1:{port}/next#part"));
    let request = second.join().unwrap().to_ascii_lowercase();
    assert!(request.starts_with("get /next http/1.1\r\n"), "{request}");
    assert!(request.contains("x-a: 1\r\n"), "{request}");
    for gone in ["authorization", "content-type", "content-length", "body"] {
        assert!(!request.contains(gone), "{gone}: {request}");
    }
}
