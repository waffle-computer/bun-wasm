const told = (error) => error instanceof SuppressedError ? `(${told(error.error)} over ${told(error.suppressed)})` : error instanceof TypeError ? 'TypeError' : error.message;
for (const name of ['body', 'dispose', 'number', 'method'])
  await import(`./${name}.mjs`).then(() => console.log(name, 'fulfilled'), (error) => console.log(name, told(error)));
