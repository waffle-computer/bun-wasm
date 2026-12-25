//! What a server or many requests at once may not do to the program.
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::os::fd::AsRawFd;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use super::tests::{Folder, answer, fetch_head_ready, get, read_all, wait, whole};
use super::*;

/// Hands every client to `serve` when its request is there.
fn server(serve: fn(TcpStream)) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for client in listener.incoming() {
            std::thread::spawn(move || {
                let mut client = client.unwrap();
                let _ = client.read(&mut [0u8; 4096]);
                serve(client);
            });
        }
    });
    port
}

/// Sends `first`, and then `again` until the client has had enough.
fn send_without_end(mut client: TcpStream, first: &str, again: &str) {
    let again = again.repeat(4096);
    let mut sent = client.write_all(first.as_bytes());
    while sent.is_ok() {
        sent = client.write_all(again.as_bytes());
    }
}

#[test]
fn a_server_that_never_comes_to_its_answer_is_a_failure() {
    type Serve = fn(TcpStream);
    let servers: [(Serve, &str); 3] = [
        (
            |client| send_without_end(client, "HTTP/1.1 200 OK\r\n", "x-a: a\r\n"),
            "Malformed_HTTP_Response",
        ),
        (
            |client| send_without_end(client, "HTTP/1.1 200 OK\r\nx-a: ", "aaaaaaaa"),
            "ResponseHeadersTooLarge",
        ),
        (
            |client| send_without_end(client, "", "HTTP/1.1 103 Early Hints\r\n\r\n"),
            "ResponseHeadersTooLarge",
        ),
    ];
    let mut net = Net::default();
    for (serve, code) in servers {
        let handle = get(&mut net, server(serve));
        let error = answer(&mut net, handle).unwrap_err();
        assert_eq!(error["code"], code);
    }
}

#[test]
fn an_answer_has_at_most_256_headers() {
    fn answer_with(mut client: TcpStream, count: usize) {
        let more = "x-a: a\r\n".repeat(count - 1);
        let head = format!("HTTP/1.1 200 OK\r\n{more}content-length: 0\r\n\r\n");
        client.write_all(head.as_bytes()).unwrap();
    }
    let mut net = Net::default();
    let most = get(&mut net, server(|client| answer_with(client, 256)));
    assert_eq!(answer(&mut net, most).unwrap()["status"], 200);
    let more = get(&mut net, server(|client| answer_with(client, 257)));
    let error = answer(&mut net, more).unwrap_err();
    assert_eq!(error["code"], "Malformed_HTTP_Response");
}

/// A timer or an abort can come between two calls.
#[test]
fn an_answer_that_takes_long_gives_the_turn_back() {
    let port = server(|client| send_without_end(client, "HTTP/1.1 200 OK\r\nx-a: ", "aaaaaaaa"));
    let mut net = Net::default();
    let handle = get(&mut net, port);
    let mut turns = 0;
    while fetch_head_ready(&mut net, handle) == AGAIN {
        turns += 1;
        net.poll(1000);
    }
    // One call takes in 64 KiB.
    assert!(turns >= 16, "only {turns} turns");
}

#[test]
fn a_body_without_an_end_gives_the_turn_back_and_can_be_given_up() {
    const CHUNKED: &str = "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n";
    let servers: [fn(TcpStream); 2] = [
        |client| send_without_end(client, "HTTP/1.1 200 OK\r\n\r\n", "aaaaaaaa"),
        |client| send_without_end(client, CHUNKED, "1\r\na\r\n"),
    ];
    let mut net = Net::with_places(SERVICE, Places::new(1));
    for serve in servers {
        let handle = get(&mut net, server(serve));
        answer(&mut net, handle).unwrap();
        let mut bytes = [0u8; 1000];
        for _ in 0..100 {
            let count = wait(&mut net, |net| net.read(handle, &mut bytes));
            assert!((1..=1000).contains(&count), "{count}");
        }
        assert_eq!(net.close(handle), 0);
        assert_eq!(net.read(handle, &mut bytes), BADF);
    }
}

#[test]
fn a_request_that_fails_frees_its_place() {
    let refused = TcpListener::bind("127.0.0.1:0").unwrap().local_addr();
    let refused = refused.unwrap().port();
    let ports = [
        refused,
        server(|client| send_without_end(client, "HTTP/1.1 200 OK\r\n", "x-a: a\r\n")),
        server(|mut client| client.write_all(b"HTTP/1.1 200 OK\r\n").unwrap()),
        server(|mut client| client.write_all(b"no HTTP\r\n\r\n").unwrap()),
    ];
    let mut net = Net::with_places("/no/service.sock", Places::new(1));
    let mut handles: Vec<_> = ports.iter().map(|&port| get(&mut net, port)).collect();
    // Nobody answers for the first, and the second is too long for a name.
    for host in ["a.invalid", &"a".repeat(64)] {
        let meta = format!(r#"{{"url":"http://{host}/"}}"#);
        handles.push(net.fetch(meta.as_bytes(), whole(b"")));
    }
    let good = get(
        &mut net,
        server(|mut client| {
            client
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n")
                .unwrap()
        }),
    );
    for handle in handles {
        assert!(answer(&mut net, handle).is_err());
    }
    // Nobody has closed the others.
    assert!(answer(&mut net, good).is_ok());
}

#[test]
fn a_chunked_body_that_never_comes_to_its_end_is_a_failure() {
    const HEAD: &str = "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n2\r\nok\r\n";
    let servers: [fn(TcpStream); 3] = [
        |client| send_without_end(client, &format!("{HEAD}0\r\n"), "x-a: a\r\n"),
        |client| send_without_end(client, &format!("{HEAD}0\r\n"), "aaaaaaaa"),
        |client| send_without_end(client, &format!("{HEAD}3;a="), "aaaaaaaa"),
    ];
    let mut net = Net::default();
    for serve in servers {
        let handle = get(&mut net, server(serve));
        answer(&mut net, handle).unwrap();
        let mut bytes = [0u8; 64];
        assert_eq!(wait(&mut net, |net| net.read(handle, &mut bytes)), 2);
        assert_eq!(wait(&mut net, |net| net.read(handle, &mut bytes)), ERROR);
    }
}

#[test]
fn a_chunk_that_is_longer_than_its_size_is_a_failure() {
    let port = server(|mut client| {
        let head = "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n";
        let chunks = "5\r\nhelloXX\r\n\r\n3\r\nfoo\r\n0\r\n\r\n";
        client
            .write_all(format!("{head}{chunks}").as_bytes())
            .unwrap();
    });
    let mut net = Net::default();
    let handle = get(&mut net, port);
    answer(&mut net, handle).unwrap();
    let mut bytes = [0u8; 64];
    assert_eq!(wait(&mut net, |net| net.read(handle, &mut bytes)), 5);
    assert_eq!(wait(&mut net, |net| net.read(handle, &mut bytes)), ERROR);
}

/// Bun takes the end of the connection for the end of the body, however it comes.
#[test]
fn a_body_without_a_length_ends_when_the_connection_breaks() {
    let port = server(|mut client| {
        client.write_all(b"HTTP/1.1 200 OK\r\n\r\npart").unwrap();
        std::thread::sleep(Duration::from_millis(50));
        let linger = libc::linger {
            l_onoff: 1,
            l_linger: 0,
        };
        // SAFETY: reads the record. With it, closing breaks the connection.
        let set = unsafe {
            let (level, option) = (libc::SOL_SOCKET, libc::SO_LINGER);
            let size = size_of::<libc::linger>() as _;
            libc::setsockopt(
                client.as_raw_fd(),
                level,
                option,
                (&raw const linger).cast(),
                size,
            )
        };
        assert_eq!(set, 0);
    });
    let mut net = Net::default();
    for pause in [0, 200] {
        let handle = get(&mut net, port);
        answer(&mut net, handle).unwrap();
        std::thread::sleep(Duration::from_millis(pause));
        assert_eq!(read_all(&mut net, handle), b"part");
    }
}

/// Goes on with all requests in turns, as the event loop does, until each has an answer.
fn answer_all(net: &mut Net, handles: &[i32]) {
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut missing = handles.to_vec();
    while !missing.is_empty() {
        assert!(Instant::now() < deadline, "no answer for {missing:?}");
        let before = missing.len();
        let mut wait_ms = 1000;
        missing.retain(|&handle| {
            let code = fetch_head_ready(net, handle);
            assert_ne!(
                code,
                ERROR,
                "{:?}",
                net.error(handle).map(String::from_utf8)
            );
            if code == LATER {
                wait_ms = 10;
            }
            code != 0
        });
        if missing.len() == before {
            net.poll(wait_ms);
        }
    }
}

#[test]
fn only_so_many_requests_are_under_way_at_once() {
    const PLACES: usize = 3;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (open, most) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let seen = most.clone();
    std::thread::spawn(move || {
        for client in listener.incoming() {
            let (open, most) = (open.clone(), most.clone());
            std::thread::spawn(move || {
                let mut client = client.unwrap();
                let _ = client.read(&mut [0u8; 4096]);
                most.fetch_max(open.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(10));
                open.fetch_sub(1, Ordering::SeqCst);
                let _ = client.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n");
            });
        }
    });
    let mut net = Net::with_places(SERVICE, Places::new(PLACES));
    let handles: Vec<_> = (0..20).map(|_| get(&mut net, port)).collect();
    answer_all(&mut net, &handles);
    assert_eq!(seen.load(Ordering::SeqCst), PLACES);
}

#[test]
fn answers_that_nobody_reads_make_room() {
    const LONG: usize = 1 << 20;
    let servers: [fn(TcpStream); 4] = [
        |mut client| {
            client
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 1048576\r\n\r\n")
                .unwrap();
            client.write_all(&vec![b'a'; LONG]).unwrap();
        },
        |mut client| {
            client
                .write_all(b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n3\r\nabc")
                .unwrap();
            std::thread::sleep(Duration::from_millis(30));
            client.write_all(b"\r\n2\r\nde\r\n0\r\n\r\n").unwrap();
        },
        |mut client| {
            client
                .write_all(b"HTTP/1.1 200 OK\r\n\r\nuntil the end")
                .unwrap()
        },
        // It says 9 bytes and sends 4.
        |mut client| {
            client
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 9\r\n\r\npart")
                .unwrap()
        },
    ];
    let ports = servers.map(server);
    let mut net = Net::with_places(SERVICE, Places::new(1));
    let handles: Vec<_> = ports
        .iter()
        .cycle()
        .take(9)
        .map(|&port| get(&mut net, port))
        .collect();
    answer_all(&mut net, &handles);
    let [long, chunked, open, cut] = handles[4..8] else {
        unreachable!("four of them")
    };
    assert_eq!(read_all(&mut net, long), vec![b'a'; LONG]);
    assert_eq!(read_all(&mut net, chunked), b"abcde");
    assert_eq!(read_all(&mut net, open), b"until the end");
    let mut bytes = [0u8; 64];
    assert_eq!(wait(&mut net, |net| net.read(cut, &mut bytes)), 4);
    assert_eq!(wait(&mut net, |net| net.read(cut, &mut bytes)), ERROR);
    // The last one has the only place, and closing it is enough for the next.
    let next = get(&mut net, ports[1]);
    assert_eq!(net.close(handles[8]), 0);
    answer_all(&mut net, &[next]);
}

/// Otherwise it would sleep until more comes, and that may be never.
#[test]
fn whoever_waits_for_a_body_gets_it() {
    let port = server(|mut client| {
        client
            .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 9\r\n\r\n")
            .unwrap();
        std::thread::sleep(Duration::from_millis(50));
        client.write_all(b"part").unwrap();
        std::thread::sleep(Duration::from_secs(20));
    });
    let mut net = Net::with_places(SERVICE, Places::new(1));
    let (first, second) = (get(&mut net, port), get(&mut net, port));
    answer(&mut net, first).unwrap();
    let mut bytes = [0u8; 64];
    assert_eq!(net.read(first, &mut bytes), AGAIN);
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(fetch_head_ready(&mut net, second), AGAIN);
    let wanted = net.wait_for(first, false);
    assert_eq!(bunwasm_process::poll(&wanted, 0), Ok(true));
    assert_eq!(net.read(first, &mut bytes), 4);
}

#[test]
fn a_service_with_too_many_clients_is_asked_again() {
    let folder = Folder::new("crowded");
    let path = folder.file("fetch.sock");
    let listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
    // SAFETY: takes numbers. One client may wait, and Linux adds one.
    assert_eq!(unsafe { libc::listen(listener.as_raw_fd(), 1) }, 0);
    let mut net = Net::with_service(&path);
    let handles: Vec<_> = (0..6)
        .map(|_| net.fetch(br#"{"url":"https://example.test/"}"#, whole(b"")))
        .collect();
    let codes = handles
        .iter()
        .map(|&handle| fetch_head_ready(&mut net, handle));
    let codes: Vec<_> = codes.collect();
    assert_eq!((codes[0], codes[5]), (AGAIN, LATER));
    std::thread::spawn(move || {
        for client in listener.incoming() {
            let mut client = client.unwrap();
            let _ = client.read(&mut [0u8; 4096]);
            client
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n")
                .unwrap();
        }
    });
    answer_all(&mut net, &handles);
}
