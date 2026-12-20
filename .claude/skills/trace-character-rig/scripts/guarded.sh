#!/usr/bin/env bash
# guarded.sh <max_rss_mb> <timeout_s> <cmd...>
# Run cmd at lowest CPU/IO priority; kill it if its RSS (incl. children) or wall time exceeds the
# limits. Prints peak RSS. Needed because Buffer memory (sharp/resvg) is outside the V8 heap, so
# --max-old-space-size alone does not cap it.
set -u
MAX=$1; TO=$2; shift 2
nice -n 19 ionice -c3 "$@" &
PID=$!
START=$(date +%s); PEAK=0; KILLED=""
tree_rss() { # RSS of PID and all descendants, MB
  local pids="$1" all="$1" next
  while [ -n "$pids" ]; do
    next=$(for p in $pids; do pgrep -P "$p"; done 2>/dev/null | tr '\n' ' ')
    all="$all $next"; pids="$next"
  done
  ps -o rss= -p $(echo $all | tr ' ' ',') 2>/dev/null | awk '{s+=$1} END {print int(s/1024)}'
}
while kill -0 "$PID" 2>/dev/null; do
  RSS=$(tree_rss "$PID"); RSS=${RSS:-0}
  [ "$RSS" -gt "$PEAK" ] && PEAK=$RSS
  if [ "$RSS" -gt "$MAX" ]; then KILLED="rss ${RSS}MB > ${MAX}MB"; fi
  if [ $(( $(date +%s) - START )) -gt "$TO" ]; then KILLED="timeout ${TO}s"; fi
  if [ -n "$KILLED" ]; then
    echo "[guard] $KILLED -> kill"
    pkill -9 -P "$PID" 2>/dev/null; kill -9 "$PID" 2>/dev/null
    break
  fi
  sleep 0.2
done
wait "$PID" 2>/dev/null; CODE=$?
echo "[guard] exit=$CODE peak_rss=${PEAK}MB elapsed=$(( $(date +%s) - START ))s${KILLED:+ KILLED($KILLED)}"
exit $CODE
