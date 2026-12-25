//! The bytes of an answer: its head, and a body with one of the three ways to say where it ends.
use crate::socket::Stream;
use crate::{AGAIN, ERROR};

/// Why an answer can't be read.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Malformed {
    /// It isn't HTTP.
    Protocol,
    Header,
    ContentLength,
}

/// Bun gives up when what comes before a body is longer. The lines between chunks may not be longer either.
pub const MOST_HEAD: usize = 1024 * 1024;

/// What has come and nobody has read yet.
#[derive(Default)]
pub struct Input {
    bytes: Vec<u8>,
    from: usize,
}

const FILL_BYTES: usize = 64 * 1024;

impl Input {
    pub fn unread(&self) -> &[u8] {
        &self.bytes[self.from..]
    }

    pub fn consume(&mut self, count: usize) {
        self.from += count;
        if self.from == self.bytes.len() {
            self.bytes.clear();
            self.from = 0;
        }
    }

    pub fn add(&mut self, bytes: &[u8]) {
        self.bytes.extend_from_slice(bytes);
    }

    /// Adds what `stream` has now. 0 at its end.
    pub fn fill(&mut self, stream: &mut Stream) -> Result<usize, i32> {
        self.bytes.drain(..self.from);
        self.from = 0;
        let held = self.bytes.len();
        self.bytes.resize(held + FILL_BYTES, 0);
        let received = stream.read(&mut self.bytes[held..]);
        self.bytes.truncate(held + *received.as_ref().unwrap_or(&0));
        received
    }

    /// Moves what fits into `into`.
    pub fn take(&mut self, into: &mut [u8]) -> usize {
        let unread = self.unread();
        let count = unread.len().min(into.len());
        into[..count].copy_from_slice(&unread[..count]);
        self.consume(count);
        count
    }
}

pub struct Head {
    pub status: u16,
    pub reason: String,
    /// Names in lower case, and values with one character for each byte.
    pub headers: Vec<(String, String)>,
}

/// One character for each byte, as browsers and Bun read a header.
fn latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|&byte| char::from(byte)).collect()
}

const HEADERS_AT_FIRST: usize = 64;

impl Head {
    /// Takes a head from the front of `input`, or nothing while a part of it is missing.
    pub fn take(input: &mut Input) -> Result<Option<Head>, Malformed> {
        let mut room = HEADERS_AT_FIRST;
        let (head, length) = loop {
            let mut headers = vec![httparse::EMPTY_HEADER; room];
            let mut response = httparse::Response::new(&mut headers);
            match response.parse(input.unread()) {
                Ok(httparse::Status::Complete(length)) => break (Head::of(&response), length),
                Ok(httparse::Status::Partial) => return Ok(None),
                Err(httparse::Error::TooManyHeaders) => room *= 4,
                Err(httparse::Error::HeaderName | httparse::Error::HeaderValue) => {
                    return Err(Malformed::Header);
                }
                Err(_) => return Err(Malformed::Protocol),
            }
        };
        input.consume(length);
        Ok(Some(head))
    }

    fn of(response: &httparse::Response<'_, '_>) -> Head {
        let headers = response.headers.iter();
        Head {
            status: response.code.unwrap_or_default(),
            reason: response.reason.unwrap_or_default().to_owned(),
            headers: headers
                .map(|header| (header.name.to_ascii_lowercase(), latin1(header.value)))
                .collect(),
        }
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        let found = self.headers.iter().find(|(each, _)| each == name);
        found.map(|(_, value)| value.as_str())
    }

    /// How the body ends that comes behind this head.
    pub fn body(&self) -> Result<Body, Malformed> {
        let codings = self.header("transfer-encoding").unwrap_or_default();
        if codings.to_ascii_lowercase().contains("chunked") {
            return Ok(Body::Chunks(Chunk::Size));
        }
        let mut lengths = self
            .headers
            .iter()
            .filter(|(name, _)| name == "content-length")
            .map(|(_, value)| content_length(value));
        let Some(length) = lengths.next() else {
            return Ok(Body::UntilTheEnd);
        };
        if lengths.any(|other| other != length) {
            return Err(Malformed::ContentLength);
        }
        Ok(Body::Length(length?))
    }
}

fn content_length(value: &str) -> Result<u64, Malformed> {
    if !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(Malformed::ContentLength);
    }
    value.parse().map_err(|_| Malformed::ContentLength)
}

/// What has to come next in a chunked body.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Chunk {
    Size,
    Data(u64),
    /// The line end behind a chunk.
    Behind,
    /// Lines behind the last chunk, until an empty one. They have had so many bytes.
    Trailers(usize),
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Body {
    /// So many bytes are left.
    Length(u64),
    Chunks(Chunk),
    /// It goes on until the connection ends.
    UntilTheEnd,
}

/// Why no byte of a body came.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Dry {
    Again,
    /// The connection broke, or ended too early.
    Broken,
}

impl From<i32> for Dry {
    fn from(code: i32) -> Dry {
        match code {
            AGAIN => Dry::Again,
            _ => Dry::Broken,
        }
    }
}

const LINE_END: &[u8] = b"\r\n";

impl Body {
    pub const EMPTY: Body = Body::Length(0);

    pub fn is_over(&self) -> bool {
        *self == Body::EMPTY
    }

    /// Fills `into` with what has come. No bytes at the end, and [`Dry`] when none are there yet.
    pub fn read(
        &mut self,
        input: &mut Input,
        stream: &mut Stream,
        into: &mut [u8],
    ) -> Result<usize, Dry> {
        let mut count = 0;
        while count < into.len() && !self.is_over() {
            match self.step(input, stream, &mut into[count..]) {
                Ok(more) => count += more,
                // Whatever is wrong shows again in the next call.
                Err(_) if count > 0 => break,
                Err(dry) => return Err(dry),
            }
        }
        Ok(count)
    }

    fn step(
        &mut self,
        input: &mut Input,
        stream: &mut Stream,
        into: &mut [u8],
    ) -> Result<usize, Dry> {
        match *self {
            Body::Length(left) => {
                let count = data(left, input, stream, into)?;
                *self = Body::Length(left - count as u64);
                Ok(count)
            }
            Body::UntilTheEnd => {
                // Nobody can tell a connection that broke from one that ended, and Bun doesn't try.
                let count = match some(input, stream, into) {
                    Err(Dry::Broken) => 0,
                    other => other?,
                };
                if count == 0 {
                    *self = Body::EMPTY;
                }
                Ok(count)
            }
            Body::Chunks(Chunk::Data(left)) => {
                let count = data(left, input, stream, into)?;
                *self = Body::Chunks(match left - count as u64 {
                    0 => Chunk::Behind,
                    left => Chunk::Data(left),
                });
                Ok(count)
            }
            Body::Chunks(line) => {
                if let Some(next) = between(line, input)? {
                    *self = next;
                } else if input.unread().len() > MOST_HEAD || input.fill(stream)? == 0 {
                    return Err(Dry::Broken);
                }
                Ok(0)
            }
        }
    }
}

/// Bytes from the input, or past it straight from the connection. 0 at its end.
fn some(input: &mut Input, stream: &mut Stream, into: &mut [u8]) -> Result<usize, Dry> {
    match input.take(into) {
        0 => Ok(stream.read(into)?),
        count => Ok(count),
    }
}

/// At most `left` bytes, and at least one.
fn data(left: u64, input: &mut Input, stream: &mut Stream, into: &mut [u8]) -> Result<usize, Dry> {
    let most = usize::try_from(left).unwrap_or(usize::MAX).min(into.len());
    match some(input, stream, &mut into[..most])? {
        0 => Err(Dry::Broken),
        count => Ok(count),
    }
}

/// Reads one line between two chunks. Nothing while a part of it is missing, and one that is wrong stays.
fn between(line: Chunk, input: &mut Input) -> Result<Option<Body>, Dry> {
    let unread = input.unread();
    if line == Chunk::Size {
        let Ok(parsed) = httparse::parse_chunk_size(unread) else {
            return Err(Dry::Broken);
        };
        let httparse::Status::Complete((length, size)) = parsed else {
            return Ok(None);
        };
        input.consume(length);
        let next = if size == 0 {
            Chunk::Trailers(0)
        } else {
            Chunk::Data(size)
        };
        return Ok(Some(Body::Chunks(next)));
    }
    let Some(end) = unread.windows(2).position(|pair| pair == LINE_END) else {
        return Ok(None);
    };
    let next = match (line, end) {
        (Chunk::Trailers(_), 0) => Body::EMPTY,
        (Chunk::Trailers(bytes), _) if bytes + end <= MOST_HEAD => {
            Body::Chunks(Chunk::Trailers(bytes + end))
        }
        (Chunk::Behind, 0) => Body::Chunks(Chunk::Size),
        _ => return Err(Dry::Broken),
    };
    input.consume(end + LINE_END.len());
    Ok(Some(next))
}

/// [`ERROR`] or [`AGAIN`], for those who ask with numbers.
impl From<Dry> for i32 {
    fn from(dry: Dry) -> i32 {
        match dry {
            Dry::Again => AGAIN,
            Dry::Broken => ERROR,
        }
    }
}
