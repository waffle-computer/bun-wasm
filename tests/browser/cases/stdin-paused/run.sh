# A program that has paused its input leaves the rest of it to others that have the same.
# rest NAME TEXT: what the writer says when the program NAME has let the input go.
rest() { while ! [ -e "released-$1" ]; do sleep 0.02; done; echo "$2"; echo > "sent-$1"; }
{ echo one; rest first two; } | { bun first.ts; echo "then: $(cat)"; }
{ echo Ann; rest question "for cat"; } | bun question.ts
{ echo first; rest loop next; } | bun leaves.ts loop
rest reader next | bun leaves.ts reader
rest late next | bun leaves.ts late
