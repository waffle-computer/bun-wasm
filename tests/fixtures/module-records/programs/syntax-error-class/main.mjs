for (const file of ['./bad.mjs', './arguments.mjs', './link.mjs']) { try { await import(file); } catch (error) { console.log(file, error.name); } }
