// A skin tone and a soft hyphen, alone and after a figure.
for (const text of ["👦🏽", "🏽", "✌🏽", "👩\u200d👦🏽", "x🏽", "\u00ad", "a\u00adb"]) console.log(JSON.stringify(text), Bun.stringWidth(text));
