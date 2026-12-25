bun install --silent
# The JSON has no times in what is printed of it.
report() { bun -e 'const { numPassedTests, numFailedTests, testResults } = await Bun.file("report.json").json(); console.log(numPassedTests, numFailedTests, testResults.flatMap(file => file.assertionResults).map(({ title, status }) => title + ": " + status).sort());'; }
for pool in forks threads; do
  bun run --silent vitest run right.test.ts --pool=$pool --maxWorkers=1 --reporter=json --outputFile=report.json > output 2>&1; echo "$pool: $?"
  report || cat output
  rm -f report.json
done
bun run --silent vitest run wrong.test.ts --maxWorkers=1 --reporter=json --outputFile=report.json > output 2>&1; echo "wrong: $?"
report || cat output
