# What differs from run to run in the output of a fixture. For `sed -E -f`.
# Durations. Native Bun prints none for tests below 10 microseconds.
s/\[[0-9]+(\.[0-9]+)?m?s\]/[TIME]/g
s/\x1b\[0m\x1b\[2m\[(\x1b\[1m|\x1b\[0m\x1b\[33m)?[0-9]+(\.[0-9]+)?ms\x1b\[0m\x1b\[2m\]\x1b\[0m/[TIME]/g
s/^(\((pass|fail|skip|todo)\) .*) \[TIME\]$/\1/
s/^(\x1b\[0m\x1b\[3[12]m(✓|✗)\x1b\[0m.*) \[TIME\]$/\1/
s/^Bundled ([0-9]+) modules? in [0-9]+ms/Bundled \1 modules in Nms/
# Versions.
s/^bun test v[^ ]+ \([0-9a-f]+\)/bun test vVERSION/
s/^(\x1b\[0m\x1b\[1mbun test \x1b\[0m\x1b\[2m)v[^ ]+ \([0-9a-f]+\)/\1vVERSION/
s/^(\x1b\[2m)?Bun v[0-9.]+ \([^)]*\)(\x1b\[0m)?$/\1Bun vVERSION (PLATFORM)\2/
# The dim working directory before a stack frame's file.
s#\x1b\[2m/\x1b\[0m\x1b\[36m#/#g
