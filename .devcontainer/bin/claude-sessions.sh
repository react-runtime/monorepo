#!/usr/bin/env bash
# The Claude Code sessions the command "Claude: Resume Sessions Left Open" reopens, kept
# up to date.
#
# The SessionStart and SessionEnd hooks of the dev-container plugin run `hook` (the hook's JSON on
# stdin), which keeps ~/.claude/resume-sessions.json, untracked, listing the sessions open in this
# project and, once a dev container has stopped, the ones it was running. The command, from the
# claude-sessions extension (extensions/claude-sessions/), runs `claim`, which claims every session
# left open that no other claim holds, and opens a terminal resuming each. `list` prints the list;
# `sync` updates it by hand.
#
# A session is open while its process holds its entry in ~/.claude/sessions/<pid>.json. A clean exit
# deletes the entry; a killed process leaves it, and a container stop kills every one (pid 1's shell
# exits on SIGTERM, so no SessionEnd hook runs). So a session open at the last update and gone since
# is kept, as left open, while its entry is still there, and dropped when it is not. A session left
# open stays on the list, through any number of later containers, until it is resumed (it is open
# again) or closed. `hook` prints nothing, since a
# SessionStart hook's output reaches its session's context: errors go to
# ~/.claude/resume-sessions.log, each failing tool's own message followed by a line with the time,
# the command and its exit status.
#
# Bash gathers what the list is made from (facts, a tagged line each) and one jq program per call
# makes the list from them (PROGRAM). Needs jq (the Dockerfile installs it), flock and setsid
# (util-linux).

set -euo pipefail
shopt -s nullglob

SELF=$(readlink -f -- "${BASH_SOURCE[0]}")
ROOT=${DEVCONTAINER_WORKSPACE:-${CLAUDE_PROJECT_DIR:-$PWD}}
CLAUDE=$HOME/.claude
REGISTRY=$CLAUDE/sessions
PROJECTS=$CLAUDE/projects
STATE=$CLAUDE/resume-sessions.json
LOCK=$CLAUDE/resume-sessions.lock
LOG=$CLAUDE/resume-sessions.log
# How long a claim on a session holds while its claude starts and registers; another
# claim meanwhile (the command run twice, or in a second window) passes the session
# over, and one after it can take it again.
CLAIM_SECONDS=120
# SessionEnd reasons after which the session is over at once. After any other (a
# signal, a closed terminal) a watcher waits for the process to exit and then looks at
# its entry, since a kill and a clean exit both end that way.
OVER_AT_ONCE='["clear", "resume", "logout", "prompt_input_exit"]'
# A session's name (/rename) or generated title in its transcript, as a JSON string.
TITLE='"type":"(custom|ai)-title","(customTitle|aiTitle)":"([^"\\]|\\.)*"'

ticks='' out='' answer='' hook_input=''
# The sessions `claim` was named, as a JSON array; null, every session left open.
only=null

# The list as it stands now, from the list as last kept and the facts below. Its first
# output line is the answer for $mode, and what follows, if anything, the list to keep:
#   update: "watch<TAB>PID<TAB>START" when a SessionEnd needs a watcher, else empty;
#           the list when it changed.
#   claim:  the sessions it claims, [{"session", "cwd"}] on one line (of $only alone,
#           when it names some); the list.
#   list:   "SESSION<TAB>WHAT" a line each, left open first, then the number left open;
#           no list.
read -rd '' PROGRAM <<'JQ' || true
[inputs | split("\t")] as $lines
| def tagged($tag): $lines[] | select(.[0] == $tag) | .[1:];
  # Every use collected in [...]: in jq 1.6 a try that has produced a value catches the
  # errors raised after it in the pipeline too, so an open one would swallow them.
  def parsed: join("\t") | try fromjson catch null;
  def in_project: . == $root or startswith($root + "/");
  ([tagged("R") | {key: .[0], value: (.[1:] | parsed)}] | from_entries) as $registry
| ([tagged("P") | {key: .[0], value: .[1]}] | from_entries) as $ticks
| ([tagged("T") | {key: .[0], value: true}] | from_entries) as $transcribed
| ([tagged("S") | parsed | objects] | .[0]
   // {left: {}, open: {}, claimed: {}}) as $state
# Parsed outside `//`, which would swallow its error and play a bad input as a sync.
| ([tagged("H") | join("\t") | fromjson] | .[0] // {}) as $hook
| ($hook.session_id // "" | tostring) as $session
| ($hook.hook_event_name == "SessionEnd") as $ended
| ($ended and any($over_at_once[]; . == $hook.reason)) as $over_now
| (if $over_now then [$session] else [] end) as $over
| def over: . as $id | any($over[]; . == $id);
  # Whether the process seen holding the session was killed: its entry is left.
  def remains($id; $seen):
    $registry[$seen.pid | tostring] as $entry
    | ($entry | type) == "object" and $entry.sessionId == $id
      and ($entry.procStart | tostring) == $seen.procStart;
  # This project's interactive sessions whose process is running, oldest first.
  (reduce ($registry[] | objects
      | select((.kind // "interactive") == "interactive")
      | select(.sessionId | type == "string")
      | select(.cwd | type == "string" and in_project)
      | select($ticks[.pid | tostring] == (.procStart | tostring))) as $entry
    ({}; .[$entry.sessionId] = {
      pid: $entry.pid,
      procStart: ($entry.procStart | tostring),
      cwd: $entry.cwd,
      startedAt: ($entry.startedAt // 0)
    })
   | to_entries | sort_by(.value.startedAt) | from_entries) as $running
| ($running | with_entries(select(.key | over | not))) as $live
| ($state.left // {}) as $kept
| (reduce (($state.open // {}) | to_entries[]) as $was ($kept;
      if ($live | has($was.key) | not) and remains($was.key; $was.value)
      then .[$was.key] = {cwd: $was.value.cwd, startedAt: $was.value.startedAt}
      else . end)
   | with_entries(select(.key as $id
       | ($live | has($id) | not) and ($id | over | not) and $transcribed[$id] == true))
  ) as $left
| now as $now
| (($state.claimed // {}) | with_entries(select(.key as $id
      | ($now - .value) < $claim_seconds and ($left | has($id))))) as $claimed
| {left: $left, open: $live, claimed: $claimed} as $new
# Left open first, oldest first, then open: the order `claim` takes and `list` prints.
| ([$new.left | to_entries | sort_by(.value.startedAt // 0) | .[]
    | [.key, .value, "left open"]]
   + [$new.open | to_entries | .[] | [.key, .value, "open"]]) as $order
| if $mode == "update" then
    (if $ended and ($over_now | not) and ($running | has($session))
     then "watch\t\($running[$session].pid)\t\($running[$session].procStart)"
     else "" end),
    (if $new == $state then empty else $new end)
  elif $mode == "claim" then
    [$order[] | select(.[0] as $id
       | ($new.left | has($id)) and ($new.claimed | has($id) | not)
         and ($only == null or any($only[]; . == $id)))
     | {session: .[0], cwd: .[1].cwd}] as $free
    | ($free | tojson), (reduce $free[] as $s ($new; .claimed[$s.session] = $now))
  else
    ($order[] | "\(.[0])\t\(.[2])"), "\($new.left | length)"
  end
JQ

# A title line from title_of, decoded; "untitled" for a session without one.
read -rd '' DECODE <<'JQ' || true
if . == "" then "untitled" else (try fromjson catch "untitled") end
| if type == "string" then gsub("[\r\n\t]"; " ") else "untitled" end
JQ

# A process's start time in ticks since boot (stat field 22) into $ticks; fails if gone.
# The name in parentheses may hold spaces and parentheses, so fields count from its end.
start_ticks() {
  local stat fields
  [[ $1 =~ ^[0-9]+$ ]] || return 1
  { IFS= read -r stat < "/proc/$1/stat"; } 2> /dev/null || return 1
  read -ra fields <<< "${stat##*') '}"
  ticks=${fields[19]-}
  [[ -n $ticks ]]
}

# What PROGRAM reads, a tagged line each: the hook's input (H), the list as last kept
# (S), each registry entry by the pid its file is named by (R), that pid's start while it
# runs (P), and each session with a transcript (T). A newline inside JSON is only
# whitespace, so a file's JSON goes on one line; a file that is gone reads as empty.
facts() {
  local path pid text
  if [[ -n $hook_input ]]; then printf 'H\t%s\n' "${hook_input//$'\n'/ }"; fi
  text=''
  { IFS= read -rd '' text < "$STATE"; } 2> /dev/null || true
  printf 'S\t%s\n' "${text//$'\n'/ }"
  for path in "$REGISTRY"/*.json; do
    pid=${path##*/}
    pid=${pid%.json}
    text=''
    { IFS= read -rd '' text < "$path"; } 2> /dev/null || true
    printf 'R\t%s\t%s\n' "$pid" "${text//$'\n'/ }"
    if start_ticks "$pid"; then printf 'P\t%s\t%s\n' "$pid" "$ticks"; fi
  done
  for path in "$PROJECTS"/*/*.jsonl; do
    path=${path##*/}
    printf 'T\t%s\n' "${path%.jsonl}"
  done
}

lock() {
  exec 9>> "$LOCK"
  flock 9
}

unlock() {
  exec 9>&-
}

# PROGRAM's answer for $1 into $answer, under the lock, the list it gives kept.
step() {
  out=$(facts | jq -nrR --indent 1 --arg mode "$1" --arg root "$ROOT" \
    --argjson over_at_once "$OVER_AT_ONCE" \
    --argjson claim_seconds "$CLAIM_SECONDS" --argjson only "$only" "$PROGRAM")
  answer=${out%%$'\n'*}
  if [[ $1 != list && $out == *$'\n'* ]]; then
    printf '%s\n' "${out#*$'\n'}" > "$STATE.tmp"
    mv -f "$STATE.tmp" "$STATE"
  fi
}

update() {
  lock
  step update
  unlock
}

hook() {
  local pid start
  IFS= read -rd '' hook_input || true
  update
  if [[ $answer == watch$'\t'* ]]; then
    IFS=$'\t' read -r _ pid start <<< "$answer"
    setsid "$BASH" "$SELF" await "$pid" "$start" < /dev/null > /dev/null 2>&1 &
  fi
}

await_exit() {
  local pid=$1 start=$2
  while ((SECONDS < 600)) && start_ticks "$pid" && [[ $ticks == "$start" ]]; do
    sleep 0.5
  done
  update
}

# The raw JSON string of the session's name (/rename), else of its latest generated
# title, in its transcripts; nothing when it has neither.
title_of() {
  local files=("$PROJECTS"/*/"$1".jsonl)
  ((${#files[@]})) || return 0
  { LC_ALL=C grep -aohE "$TITLE" -- "${files[@]}" || true; } | LC_ALL=C awk '
    index($0, "\"type\":\"custom-") == 1 { custom = $0 }
    index($0, "\"type\":\"ai-") == 1 { ai = $0 }
    END {
      title = custom != "" ? custom : ai
      if (title != "") { sub(/^"type":"[a-z]+-title","[A-Za-z]+":/, "", title); print title }
    }'
}

# Claims every session left open that no other claim holds, or those of them named, for
# CLAIM_SECONDS, and prints them for the extension, a JSON object a line: {"session",
# "cwd", "title"}. A named session that is not left open, or is claimed, is passed over.
claim() {
  local ids=() raws=() id
  if (($#)); then only=$(printf '%s\n' "$@" | jq -Rsc 'split("\n") | map(select(. != ""))'); fi
  lock
  step claim
  unlock
  mapfile -t ids < <(jq -r '.[].session' <<< "$answer")
  ((${#ids[@]})) || return 0
  for id in "${ids[@]}"; do raws+=("$(title_of "$id")"); done
  printf '%s\n' "${raws[@]}" | jq -cnR --argjson claimed "$answer" "def title: $DECODE;
    [inputs | title] as \$titles | \$claimed | to_entries[] | .value + {title: \$titles[.key]}"
}

show() {
  local lines=() sessions=() whats=() raws=() titles=() line session what i
  lock
  step list
  unlock
  mapfile -t lines <<< "$out"
  unset 'lines[-1]'
  for line in "${lines[@]}"; do
    IFS=$'\t' read -r session what <<< "$line"
    sessions+=("$session")
    whats+=("$what")
    raws+=("$(title_of "$session")")
  done
  if ((${#sessions[@]} == 0)); then
    echo "No sessions."
    return 0
  fi
  mapfile -t titles < <(printf '%s\n' "${raws[@]}" | jq -rR "$DECODE")
  for i in "${!sessions[@]}"; do
    printf '%2d  %-9s  %s  %s\n' $((i + 1)) "${whats[i]}" "${sessions[i]}" \
      "${titles[i]-untitled}"
  done
}

# A logged command's failure, after the messages of what failed.
logged_exit() {
  local status=$1
  if ((status != 0)); then
    printf '%(%Y-%m-%d %H:%M:%S)T [%s] exit %d\n' -1 "$ARGS" "$status" >&2
  fi
}

ARGS="$*"
case ${1-} in
  claim) shift; claim "$@" ;;
  list) show ;;
  hook | sync | await)
    exec > /dev/null 2>> "$LOG"
    trap 'logged_exit $?' EXIT
    case $1 in
      hook) hook ;;
      sync) update ;;
      await) await_exit "$2" "$3" ;;
    esac
    ;;
  *)
    echo "usage: ${0##*/} hook | sync | claim [SESSION ...] | list" >&2
    exit 2
    ;;
esac
