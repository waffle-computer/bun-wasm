for (const file of ['./direct.mjs', './arrow.mjs', './nested.mjs']) { try { const m = await import(file); console.log(file, m.value); } catch (error) { console.log(file, error.name); } }
