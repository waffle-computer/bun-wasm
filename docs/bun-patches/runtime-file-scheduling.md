# Runtime test scheduling

Class **Host feature**, original test adapter. `scripts/runtime-file-checks.ts` runs one serial batch and starts separate processes only for tests that request isolation in [their manifests](../check-discovery.md). Each process has its own temporary directory. The runner reports failures and terminates its children during teardown.
