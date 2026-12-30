//! Map an opening parenthesis, or the `new` of a construction, to the start of its callee without
//! copying the entire source line into JavaScript. Columns are 1-based UTF-16 offsets.

use std::collections::HashMap;
use std::rc::Rc;

/// Lines up to this byte length are cheap to scan directly without allocating a checkpoint table.
const SMALL_LINE_BYTES: usize = 256;
/// UTF-16 code units between stored byte-offset checkpoints on long non-ASCII lines.
const CHECKPOINT_STRIDE: usize = 128;
/// Maximum number of recently indexed files retained per `source_generation`.
const MAX_CACHED_SOURCES: usize = 8;

/// The column Bun prints for `column` (1-based) on `line`.
#[cfg(test)]
pub(crate) fn apply(line: &str, column: usize) -> usize {
    let Some(unit) = column.checked_sub(1) else {
        return column;
    };
    let Some(offset) = byte_offset(line, unit) else {
        return column;
    };
    callee(line.as_bytes(), offset, column)
}

/// Cached line boundaries and lazy per-line UTF-16 checkpoints for one loaded source.
pub(crate) struct SourceIndex {
    /// `[start, end)` byte range of each line (0-based), matching `str::lines()`.
    lines: Vec<(usize, usize)>,
    /// Lazy UTF-16 offset tables for long lines (`len > SMALL_LINE_BYTES`).
    utf16: HashMap<usize, LineUtf16>,
}

impl SourceIndex {
    pub(crate) fn new(text: &str) -> Self {
        Self {
            lines: line_ranges(text),
            utf16: HashMap::new(),
        }
    }

    pub(crate) fn line<'a>(&self, text: &'a str, index: usize) -> Option<&'a str> {
        let &(start, end) = self.lines.get(index)?;
        Some(&text[start..end])
    }

    pub(crate) fn apply_column(
        &mut self,
        text: &str,
        line_index: usize,
        column: usize,
    ) -> Option<usize> {
        let &(start, end) = self.lines.get(line_index)?;
        let line = &text[start..end];
        let Some(unit) = column.checked_sub(1) else {
            return Some(column);
        };
        let offset = if line.len() <= SMALL_LINE_BYTES {
            byte_offset(line, unit)
        } else {
            self.utf16
                .entry(line_index)
                .or_insert_with(|| LineUtf16::new(line))
                .byte_offset(line, unit)
        };
        let Some(offset) = offset else {
            return Some(column);
        };
        Some(callee(line.as_bytes(), offset, column))
    }
}

/// Bounded LRU cache of [`SourceIndex`] values keyed by `(file, generation, text pointer)`.
#[derive(Default)]
pub(crate) struct SourceIndexCache {
    entries: Vec<CachedSource>,
}

struct CachedSource {
    file: String,
    generation: u32,
    text: Rc<str>,
    index: SourceIndex,
}

impl SourceIndexCache {
    pub(crate) fn clear(&mut self) {
        self.entries.clear();
    }

    pub(crate) fn get_or_insert(
        &mut self,
        file: &str,
        generation: u32,
        text: &Rc<str>,
    ) -> &mut SourceIndex {
        if let Some(pos) = self
            .entries
            .iter()
            .position(|e| e.generation == generation && e.file == file && Rc::ptr_eq(&e.text, text))
        {
            if pos != 0 {
                self.entries[..=pos].rotate_right(1);
            }
            return &mut self.entries[0].index;
        }
        if let Some(pos) = self.entries.iter().position(|e| e.file == file) {
            self.entries.remove(pos);
        } else if self.entries.len() >= MAX_CACHED_SOURCES {
            self.entries.pop();
        }
        self.entries.insert(
            0,
            CachedSource {
                file: file.to_owned(),
                generation,
                text: text.clone(),
                index: SourceIndex::new(text),
            },
        );
        &mut self.entries[0].index
    }
}

/// `[start, end)` byte spans of each line in `text`, matching `str::lines()` exactly.
fn line_ranges(text: &str) -> Vec<(usize, usize)> {
    let bytes = text.as_bytes();
    let mut lines = Vec::new();
    let mut start = 0;
    while start < bytes.len() {
        let Some(rel) = bytes[start..].iter().position(|&b| b == b'\n') else {
            lines.push((start, bytes.len()));
            break;
        };
        let nl = start + rel;
        let end = if nl > start && bytes[nl - 1] == b'\r' {
            nl - 1
        } else {
            nl
        };
        lines.push((start, end));
        start = nl + 1;
    }
    lines
}

enum LineUtf16 {
    /// Every byte is ASCII, so UTF-16 code unit `u` is byte `u`.
    Ascii,
    /// Checkpoints `(utf16_unit, byte_offset)` spaced every `CHECKPOINT_STRIDE` UTF-16 units.
    /// Invariant: for every `k`, `k * CHECKPOINT_STRIDE <= checkpoints[k].0 <= k * CHECKPOINT_STRIDE + 1`.
    Checkpoints {
        total_units: usize,
        checkpoints: Vec<(usize, usize)>,
    },
}

impl LineUtf16 {
    fn new(line: &str) -> Self {
        if line.is_ascii() {
            return Self::Ascii;
        }
        let mut checkpoints = Vec::with_capacity(line.len() / CHECKPOINT_STRIDE + 1);
        checkpoints.push((0, 0));
        let mut units = 0;
        let mut next_mark = CHECKPOINT_STRIDE;
        for (byte, ch) in line.char_indices() {
            if units >= next_mark {
                checkpoints.push((units, byte));
                next_mark = checkpoints.len() * CHECKPOINT_STRIDE;
            }
            units += ch.len_utf16();
        }
        Self::Checkpoints {
            total_units: units,
            checkpoints,
        }
    }

    fn byte_offset(&self, line: &str, unit: usize) -> Option<usize> {
        let Self::Checkpoints {
            total_units,
            checkpoints,
        } = self
        else {
            return (unit < line.len()).then_some(unit);
        };
        if unit >= *total_units {
            return None;
        }
        let mut idx = (unit / CHECKPOINT_STRIDE).min(checkpoints.len() - 1);
        if checkpoints[idx].0 > unit {
            idx -= 1;
        }
        let (mut units, start_byte) = checkpoints[idx];
        for (rel, ch) in line[start_byte..].char_indices() {
            if units == unit {
                return Some(start_byte + rel);
            }
            units += ch.len_utf16();
            if units > unit {
                return None;
            }
        }
        None
    }
}

/// The white space that may follow a `new` before its callee.
const MAX_NEW_BYTES: usize = 64;

/// `text[column - 1] === "("`, then the identifier characters (`[\w$]`) before it. Otherwise what
/// follows `new` and white space.
fn callee(bytes: &[u8], offset: usize, column: usize) -> usize {
    if bytes.get(offset) != Some(&b'(') {
        return column + new_and_space(bytes.get(offset..).unwrap_or_default());
    }
    // Identifier characters are ASCII, one byte and one code unit each, so counting bytes
    // backwards counts code units. Any byte of a non-ASCII character ends the run, as its
    // UTF-16 units are not `[\w$]` either.
    let name = bytes[..offset]
        .iter()
        .rev()
        .take_while(|&&byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$')
        .count();
    if name == 0 { column } else { column - name }
}

/// How many bytes `new` and the white space after it have. None of them when it is another word.
fn new_and_space(bytes: &[u8]) -> usize {
    let Some(rest) = bytes[..bytes.len().min(MAX_NEW_BYTES)].strip_prefix(b"new") else {
        return 0;
    };
    let space = rest
        .iter()
        .take_while(|byte| matches!(byte, b' ' | b'\t'))
        .count();
    if space == 0 { 0 } else { b"new".len() + space }
}

/// The byte offset of UTF-16 code unit `unit` in `line`. None when `unit` is past the last
/// unit or falls on the second unit of a surrogate pair, where JavaScript would read a lone
/// surrogate that matches no rule.
fn byte_offset(line: &str, unit: usize) -> Option<usize> {
    let bytes = line.as_bytes();
    // Most code is ASCII up to the column: there a byte is a code unit.
    if unit < bytes.len() && bytes[..unit].is_ascii() {
        return Some(unit);
    }
    let mut units = 0;
    for (offset, ch) in line.char_indices() {
        if units == unit {
            return Some(offset);
        }
        units += ch.len_utf16();
        if units > unit {
            return None;
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    // The JavaScript rules this module replaces (inspect.js), over UTF-16 code units.
    fn callee_js(text: &str, column: usize) -> usize {
        let units: Vec<u16> = text.encode_utf16().collect();
        if column == 0 || column > units.len() {
            return column;
        }
        if units[column - 1] != u16::from(b'(') {
            let rest: Vec<u16> = units[column - 1..].iter().copied().take(64).collect();
            let spaces = |from: &[u16]| {
                from.iter()
                    .take_while(|&&unit| unit == 0x20 || unit == 9)
                    .count()
            };
            let is_new = rest.starts_with(&[0x6e, 0x65, 0x77]);
            let space = if is_new { spaces(&rest[3..]) } else { 0 };
            return if space == 0 {
                column
            } else {
                column + 3 + space
            };
        }
        let word = |unit: u16| {
            u8::try_from(unit).is_ok_and(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'$')
        };
        let mut start = column - 1;
        while start > 0 && word(units[start - 1]) {
            start -= 1;
        }
        if start < column - 1 {
            start + 1
        } else {
            column
        }
    }

    const LINES: &[&str] = &[
        "  invoke(",
        "  throw new Error(\"async failure\");",
        "  throw new\t \tError();",
        "  throw newer();",
        "  throw new 1;",
        "  throw new  ;",
        "new Foo",
        "(",
        "a.$b_9(c)",
        "é(x) ηλ(y) 🦊f(z) 🦊(w)",
        "x 🦊 new Thing() 🦊new Other()",
        "",
    ];

    #[test]
    fn rules_match_the_javascript_rules_at_every_column() {
        for line in LINES {
            let units = line.encode_utf16().count();
            for column in 0..=units + 2 {
                assert_eq!(
                    apply(line, column),
                    callee_js(line, column),
                    "callee {line:?} {column}"
                );
            }
        }
    }

    #[test]
    fn rules_move_columns_as_bun_prints_them() {
        assert_eq!(apply("  invoke(", 9), 3);
        assert_eq!(apply("  (x)", 3), 3);
        assert_eq!(apply("  throw new Error();", 9), 13);
        assert_eq!(apply("  throw newer();", 9), 9);
    }

    #[test]
    fn a_long_minified_line_is_read_in_place() {
        let line = format!("{};fail(1)", "x".repeat(130_000));
        assert_eq!(apply(&line, 130_006), 130_002);
    }

    #[test]
    fn source_index_lines_match_str_lines() {
        let samples = [
            "",
            "\n",
            "\r\n",
            "\r",
            "a",
            "a\n",
            "a\r\n",
            "a\r\rb",
            "a\r\r\n",
            "a\r\nb\nc\r",
            "a\n\n",
            "\n\r\n",
            "a\u{2028}b\u{2029}c\nlast",
        ];
        for sample in samples {
            let index = SourceIndex::new(sample);
            let expected: Vec<&str> = sample.lines().collect();
            let actual: Vec<&str> = (0..expected.len())
                .map(|i| index.line(sample, i).unwrap())
                .collect();
            assert_eq!(actual, expected, "lines for {sample:?}");
            assert_eq!(index.line(sample, expected.len()), None);
        }
    }

    #[test]
    fn indexed_lookup_matches_unindexed_across_checkpoint_boundaries() {
        let ascii_long = format!("{}invoke(1); throw new Error();", "x".repeat(400));
        let surrogate_at_boundary = format!(
            "{}🦊f(1);{}🦊new Thing();{}🦊",
            "a".repeat(CHECKPOINT_STRIDE - 1),
            "b".repeat(CHECKPOINT_STRIDE - 5),
            "c".repeat(CHECKPOINT_STRIDE - 3),
        );
        let all_surrogates = format!("{}f(1)new X()", "🦊".repeat(CHECKPOINT_STRIDE + 5));
        let bmp_and_astral = format!("'é';{}🦊new\tThing();", "f();".repeat(90));
        for line in [
            ascii_long,
            surrogate_at_boundary,
            all_surrogates,
            bmp_and_astral,
        ] {
            assert!(line.len() > SMALL_LINE_BYTES);
            let mut index = SourceIndex::new(&line);
            let units = line.encode_utf16().count();
            for column in 0..=units + 2 {
                assert_eq!(
                    index.apply_column(&line, 0, column),
                    Some(callee_js(&line, column)),
                    "indexed callee col {column}"
                );
            }
            assert_eq!(index.utf16.len(), 1);
        }
    }

    #[test]
    fn repeated_lookups_on_long_unicode_line_reuse_index() {
        let calls = 31_500;
        let source = format!("'é';{}", "f();".repeat(calls));
        let mut index = SourceIndex::new(&source);
        for i in 0..calls {
            assert_eq!(index.apply_column(&source, 0, 6 + 4 * i), Some(5 + 4 * i));
        }
        assert_eq!(index.utf16.len(), 1);
    }
}
