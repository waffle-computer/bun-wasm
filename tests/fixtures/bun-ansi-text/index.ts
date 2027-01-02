// Bun.stringWidth, stripANSI, wrapAnsi and sliceAnsi on colors, links, wide and joined characters.
const RED = "\x1b[31m", BOLD = "\x1b[1m", OFF = "\x1b[0m", DEFAULT = "\x1b[39m";
const LINK = "\x1b]8;;https://example.com\x07link text\x1b]8;;\x07";
const TEXTS = [
  "plain words that go on for a while", `${RED}red words that go on${DEFAULT} and plain ones`, `${BOLD}${RED}both${OFF} none`, LINK,
  "日本語のテキスト", "a👩‍👩‍👧b🇮🇱c👍🏽d", "e\u0301te\u0301 cafe\u0301", "tab\there", "", "x\r\ny\nz", "   led by spaces", "trailing   ",
  `averyverylongwordwithoutanyspaces ${RED}short${DEFAULT}`, "\u200b\u00adhidden", "\ud800 alone", `${RED}日本${DEFAULT}語 mixed`, "\x1b[38;5;196mcolor\x1b[39m \x1b[48;2;1;2;3mback\x1b[49m",
];
const show = value => JSON.stringify(value);
for (const text of TEXTS) {
  console.log(show(text));
  console.log(" width", Bun.stringWidth(text), Bun.stringWidth(text, { countAnsiEscapeCodes: true }), Bun.stringWidth(text, { ambiguousIsNarrow: false }), show(Bun.stripANSI(text)));
  for (const options of [undefined, { hard: true }, { trim: false }, { wordWrap: false }, { hard: true, wordWrap: false, trim: false }]) console.log(" wrap", show(Bun.wrapAnsi(text, 8, options)));
  for (const range of [[0, 4], [2, 6], [-4], [3], [0, -3], [1, 5, "…"], [-5, undefined, "…"], [0, 100], [5, 2]]) console.log(" slice", JSON.stringify(range), show(Bun.sliceAnsi(text, ...range)));
}
for (const columns of [0, 1, -1, 3.7, NaN, Infinity, "4", undefined]) console.log("columns", String(columns), show(Bun.wrapAnsi("some words here", columns)));
