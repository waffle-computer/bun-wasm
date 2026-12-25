//! Measure descriptor reads through the browser adapter's exported call and result buffers.

use super::{Fixture as Browser, call, decode};
use crate::Val;
use crate::compression::tests::measure;
use std::fs::{self, File, OpenOptions};
use std::hint::black_box;
use std::io::Write;
use std::io::{Seek, SeekFrom};
use std::os::fd::AsRawFd;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

const MIB: usize = 1 << 20;
const SIZE: usize = 40 * MIB;
const LIMIT: usize = 8 * MIB;

struct Fixture(PathBuf);

impl Fixture {
    fn new(data: &[u8]) -> Self {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
        let path = std::env::temp_dir().join(format!(
            "bun-wasm-io-copy-{}-{}",
            std::process::id(),
            stamp.as_nanos()
        ));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .unwrap();
        let fixture = Self(path);
        file.write_all(data).unwrap();
        fixture
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_file(&self.0).unwrap();
    }
}

// Match the shared JS regular-file loop's requests, then run the real native and
// browser codec. This deliberately does not stand in for executing that JS.
fn read_pieces(index: u32, fd: i32, target: &mut [u8], position: Option<usize>) -> usize {
    let mut count = 0;
    while count < target.len() {
        let want = MIB.min(target.len() - count);
        let at = position.map_or(-1.0, |at| (at + count) as f64);
        let (status, wire) = call(index, &[fd.into(), (want as f64).into(), at.into()]);
        assert_eq!(status, 0);
        let value = decode(&wire);
        let Val::Bytes(bytes) = value else {
            panic!("read must return bytes")
        };
        assert!(bytes.len() <= want);
        target[count..count + bytes.len()].copy_from_slice(&bytes);
        count += bytes.len();
        if bytes.len() < want {
            return count;
        }
    }
    count
}

fn allocation_sample(whole_copy_control: bool) -> (usize, usize) {
    // Legitimate caller-owned input/destination allocations precede measurement.
    let data: Vec<u8> = (0..SIZE).map(|i| (i % 251) as u8).collect();
    let fixture = Fixture::new(&data);
    let mut file = File::open(&fixture.0).unwrap();
    file.seek(SeekFrom::Start(0)).unwrap();
    let mut target = vec![0x9d; SIZE + 5];
    let browser = Browser::new();
    let index = browser.index("read");
    let (_, largest, peak) = measure(|| {
        if whole_copy_control {
            let copy = fs::read(&fixture.0).unwrap();
            assert_eq!(copy.len(), SIZE);
            black_box(&copy);
        }
        assert_eq!(
            read_pieces(index, file.as_raw_fd(), &mut target, Some(0)),
            SIZE
        );
        assert_eq!(&target[..SIZE], data.as_slice());
        assert_eq!(&target[SIZE..], &[0x9d; 5]);
        assert_eq!(file.stream_position().unwrap(), 0);
        assert_eq!(
            read_pieces(index, file.as_raw_fd(), &mut target[..3 * MIB], None),
            3 * MIB
        );
        assert_eq!(&target[..3 * MIB], &data[..3 * MIB]);
        assert_eq!(
            read_pieces(index, file.as_raw_fd(), &mut target[..3 * MIB], None),
            3 * MIB
        );
        assert_eq!(&target[..3 * MIB], &data[3 * MIB..6 * MIB]);
        assert_eq!(
            read_pieces(index, file.as_raw_fd(), &mut target[..SIZE], Some(MIB)),
            SIZE - MIB
        );
        assert_eq!(&target[..SIZE - MIB], &data[MIB..]);
        assert_eq!(file.stream_position().unwrap(), (6 * MIB) as u64);
    });
    println!(
        "whole_copy_control={whole_copy_control}, largest={largest}, peak={peak}, limit={LIMIT}"
    );
    (largest, peak)
}

fn assert_bounded((largest, peak): (usize, usize)) {
    assert!(
        largest < LIMIT && peak < LIMIT,
        "shared read allocated a whole-request-sized temporary: largest={largest}, peak={peak}, limit={LIMIT}"
    );
}

#[test]
fn bounded_read_and_transport_stay_below_whole_request_allocation() {
    assert_bounded(allocation_sample(false));
}

#[test]
#[should_panic(expected = "shared read allocated a whole-request-sized temporary")]
fn hidden_whole_copy_fails_the_same_read_allocation_limit() {
    let sample = allocation_sample(true);
    assert!(
        sample.0 >= SIZE,
        "positive control must observe the 40 MiB copy"
    );
    assert_bounded(sample);
}
