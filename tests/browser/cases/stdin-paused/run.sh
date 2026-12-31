# A program that has paused its input leaves the rest of it to others that have the same.
{ echo one; sleep 1; echo two; } | { bun first.ts; echo "then: $(cat)"; }
{ echo Ann; sleep 1; echo for cat; } | bun question.ts
