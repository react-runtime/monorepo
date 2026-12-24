#!/usr/bin/env bash
# Every command in the pnpm workspace's node_modules/.bin folders, by name, from any shell or
# program in the dev container. Each command has a shim in SHIMS, which is on PATH
# (devcontainer.json's remoteEnv and the Dockerfile's /etc/profile.d). A shim runs the
# command from the nearest node_modules/.bin above the current folder that has it: inside a project
# or any of its subfolders, that project's own version; elsewhere, the workspace root's. The root
# package.json's devDependencies hold the tools worth having anywhere, which work on any project's
# files. Shims, not a shell hook, so that a program starting a command finds it as a shell does:
# Claude Code's language-server plugins start their servers this way.
#
#   workspace-bin.sh sync   make the shims again from the .bin folders. setup.sh runs it.
#   NAME [ARGS]             a shim, a link named NAME to this script: run the command.

set -euo pipefail

SELF=$(readlink -f -- "${BASH_SOURCE[0]}")
ROOT=${DEVCONTAINER_WORKSPACE:-$PWD}
SHIMS=$HOME/.local/share/workspace-bin

# Each project's node_modules, the root's included: hidden folders are
# passed over, and nothing inside a node_modules is looked at.
project_modules() {
  find "$ROOT" \( -name '.*' -a ! -path "$ROOT" \) -prune \
    -o -type d -name node_modules -prune -print | sort
}

sync() {
  local fresh modules name rel
  mkdir -p "${SHIMS%/*}"
  fresh=$(mktemp -d "${SHIMS}.XXXXXX")
  while IFS= read -r modules; do
    [[ -d $modules/.bin ]] || continue
    rel=${modules%/node_modules}
    rel=${rel#"$ROOT"}
    rel=${rel#/}
    for name in "$modules"/.bin/*; do
      name=${name##*/}
      [[ -e $fresh/$name ]] || ln -s "$SELF" "$fresh/$name"
      # Where each command is, for the message of a shim that finds it nowhere near.
      printf '%s\t%s\n' "$name" "${rel:-the workspace root}" >> "$fresh/.where"
    done
  done < <(project_modules)
  chmod 755 "$fresh"
  rm -rf "$SHIMS.old"
  [[ ! -e $SHIMS ]] || mv "$SHIMS" "$SHIMS.old"
  mv "$fresh" "$SHIMS"
  rm -rf "$SHIMS.old"
  echo "workspace-bin: $(find "$SHIMS" -maxdepth 1 -type l | wc -l) commands in $SHIMS"
}

# The nearest node_modules/.bin/NAME above the current folder, else the workspace root's. Every
# `tsc` there is Effect's TypeScript 7 (the root postinstall's `effect-tsgo patch
# --typescript`), so a terminal's is too.
run() {
  local name=$1 dir=$PWD candidate
  shift
  while :; do
    candidate=$dir/node_modules/.bin/$name
    if [[ -x $candidate && $(readlink -f -- "$candidate") != "$SELF" ]]; then
      exec "$candidate" "$@"
    fi
    [[ $dir != / ]] || break
    dir=${dir%/*}
    dir=${dir:-/}
  done
  candidate=$ROOT/node_modules/.bin/$name
  [[ ! -x $candidate ]] || exec "$candidate" "$@"
  local places
  places=$(awk -F '\t' -v n="$name" '$1 == n { printf "%s%s", sep, $2; sep = ", " }' "$SHIMS/.where" 2>/dev/null || true)
  echo "$name: no node_modules/.bin above $PWD has it, nor the workspace root's${places:+; it is in $places}" >&2
  exit 127
}

name=${0##*/}
if [[ $name == workspace-bin.sh ]]; then
  case ${1-} in
    sync) sync ;;
    *)
      echo "usage: ${0##*/} sync" >&2
      exit 2
      ;;
  esac
else
  run "$name" "$@"
fi
