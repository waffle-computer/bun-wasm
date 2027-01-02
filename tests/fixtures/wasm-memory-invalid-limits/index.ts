// A memory whose maximum is below its initial size is refused before `shared` is read.
let reads = 0;
try {
  new WebAssembly.Memory({ initial: 2, maximum: 1, get shared() { reads++; return false; } });
  console.log("made");
} catch (error) {
  console.log((error as Error).name, "after", reads, "reads of shared");
}
