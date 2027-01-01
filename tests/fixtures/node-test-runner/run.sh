# Bun's own node:test. What failed and how is on the error output; the frames within Bun are not compared.
bun test ./runner.test.ts 2> report; echo "status $?"
grep -E '^\((pass|fail|skip|todo)\) |^(error|AssertionError): | code: ' report
grep -E '^ [0-9]+ (pass|fail|skip|todo)$' report
rm report
