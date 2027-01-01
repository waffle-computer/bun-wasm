# A program that needs only the beginning of a long input ends, whether or not the writer is still there.
bun -e 'await Bun.write("long", "a line of the long input\n".repeat(100_000))'
ways="reader|two reads|loop over a stream|loop over console|no read|readable|header|ref|pause|loop|interface"
IFS='|'
for way in $ways; do
  bun reader.ts "$way" file < long
  cat long | bun reader.ts "$way" pipe
  { cat long; sleep 0.3; } 2> errors | bun reader.ts "$way" "pipe that stays open"
done
