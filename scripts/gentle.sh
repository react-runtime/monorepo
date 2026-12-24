# gentle: sourced at the start of a heavy script, `. scripts/gentle.sh && <the script>`, so it
# never overloads the machine it runs on. POSIX sh, as npm and pnpm run scripts with it; sourced, not
# run, so what it sets holds for every command of the script after it.
#
# Memory first: a small dev container freezes when it runs out, and nice and
# ionice cannot help with that, as a process waiting for its pages to come back from swap waits
# whatever its priority. So every heavy script, a nested one too (each task
# Turborepo runs), waits until GENTLE_MEMORY megabytes are available (3072 unset), and does not
# start if they are not within GENTLE_WAIT seconds (900 unset): its `&&` stops there.
#
# Then, unless an outer script already did (GENTLE_ACTIVE):
# - it waits while the load average (1 minute) is at or above GENTLE_LOAD (the cores, unset),
#   then goes on (a busy CPU is what nice is for);
# - it lowers the script's shell to the lowest CPU priority (nice 19) and to idle I/O, which every
#   command after it inherits;
# - it caps Vitest's workers (VITEST_MAX_WORKERS, 2 unset); the root's scripts run Turborepo
#   one task at a time (`--concurrency=${GENTLE_JOBS:-1}`), as two type-aware tasks at once need
#   twice the memory; turbo.json passes the marks through to its tasks.
#
# In CI it does nothing: a runner is the job's own. Without /proc (macOS) it waits for nothing;
# without ionice it lowers the CPU priority alone.
gentle_ok=1
if [ -z "${CI:-}" ]; then
  gentle_need=${GENTLE_MEMORY:-3072}
  gentle_limit=${GENTLE_LOAD:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 8)}
  gentle_waited=0
  gentle_said=""
  while :; do
    gentle_free=$(awk '/^MemAvailable:/ { print int($2 / 1024) }' /proc/meminfo 2>/dev/null)
    gentle_free=${gentle_free:-$gentle_need}
    gentle_load=$(cut -d ' ' -f 1 /proc/loadavg 2>/dev/null || echo 0)
    if [ "$gentle_free" -lt "$gentle_need" ]; then
      gentle_why="memory"
    elif [ -z "${GENTLE_ACTIVE:-}" ] &&
      awk -v load="$gentle_load" -v limit="$gentle_limit" 'BEGIN { exit !(load >= limit) }'; then
      gentle_why="load"
    else
      break
    fi
    if [ "$gentle_waited" -ge "${GENTLE_WAIT:-900}" ]; then
      if [ "$gentle_why" = "memory" ]; then
        echo "gentle: only $gentle_free MB of memory available after ${gentle_waited}s, under $gentle_need MB: not starting, as it would push the container into swap (free some memory, or set GENTLE_MEMORY)" >&2
        gentle_ok=0
      else
        echo "gentle: the load is still $gentle_load after ${gentle_waited}s: going on at the lowest priority" >&2
      fi
      break
    fi
    if [ "$gentle_said" != "$gentle_why" ]; then
      if [ "$gentle_why" = "memory" ]; then
        echo "gentle: $gentle_free MB of memory available, under $gentle_need MB: waiting for memory to free up" >&2
      else
        echo "gentle: the load is $gentle_load, at or above $gentle_limit: waiting for it to fall" >&2
      fi
      gentle_said=$gentle_why
    fi
    sleep 10
    gentle_waited=$((gentle_waited + 10))
  done
  if [ "$gentle_ok" = 1 ] && [ -z "${GENTLE_ACTIVE:-}" ]; then
    renice -n 19 -p $$ >/dev/null 2>&1 || true
    ionice -c 3 -p $$ >/dev/null 2>&1 || true
    GENTLE_ACTIVE=1
    VITEST_MAX_WORKERS=${VITEST_MAX_WORKERS:-2}
    export GENTLE_ACTIVE VITEST_MAX_WORKERS
  fi
  unset gentle_need gentle_limit gentle_waited gentle_said gentle_free gentle_load gentle_why
fi
[ "$gentle_ok" = 1 ] && unset gentle_ok
