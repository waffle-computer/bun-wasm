# Each `bun build` of the lists: what it says, and a hash of every file that it writes.
for list in */cases.txt; do
  project=${list%/*}
  while read -r arguments; do
    case $arguments in '' | \#*) continue ;; esac
    echo "== $project: $arguments"
    (
      cd "$project" || exit
      rm -rf out
      eval "bun build $arguments" 2>&1 < /dev/null | sed 's/ in [0-9]*ms/ in Nms/'
      [ ! -d out ] || find out -type f | sort | xargs sha256sum
    )
  done < "$list"
done
