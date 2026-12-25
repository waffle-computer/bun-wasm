# Worker module resolution

Class **Upstream test input**. `tests/fixtures/worker-relative-require/processChild.js.txt` contains Next.js 16.4.3's unchanged `dist/compiled/jest-worker/processChild.js`. The npm tarball has SHA-256 `d37409b7530c4873cd14c0619a7b8734777fd0dc2cae627bb592e5a82f74f8f4`. The adjacent file contains the bundled MIT license.

Class **Original test adapter**. `main.cts` copies the script into a package directory. The package and the working directory have different files with the requested name. The test checks the module-relative lookup in both the worker method and its teardown.
