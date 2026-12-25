function show(error) { console.log(`${error.constructor.name}: ${error.message}`); }

async function main() {
  try { require('./tla-throws.mjs'); } catch (error) { show(error); }
  await new Promise(resolve => setTimeout(resolve, 20));
  console.log('done');
}
main().catch(error => { throw error; });
