# Direct eval inside CommonJS

Class **Original test adapter**. `tests/fixtures/eval-relative-require/main.cts` models the dynamic lookup used by Next.js 16.4.3 in `dist/compiled/@vercel/nft/index.js`. The fixture generates two CommonJS files and checks that direct eval sees each file's own require function. It includes no upstream implementation.
