# The program goes on only when somebody has read its first line.
{ bun index.ts; echo $? > status; } | while read -r line; do
  echo "$line"
  : > /ack
done
exit "$(cat status)"
