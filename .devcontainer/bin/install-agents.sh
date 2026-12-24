#!/bin/sh
# Claude Code at exactly the version versions.env pins, as a pnpm global package in $PNPM_HOME
# (/opt/agents in the image: outside $HOME, whose pnpm store is a volume that would hide what the
# image holds).
set -eu

script_dir=$(cd "$(dirname "$0")" && pwd)
# shellcheck disable=SC1091 # beside this script's folder
. "$script_dir/../versions.env"
: "${CLAUDE_CODE_VERSION:?}"
: "${PNPM_HOME:?the folder to install the agents in}"
export PATH="$PNPM_HOME/bin:$PATH"
mkdir -p "$PNPM_HOME/bin"

# A longer fetch timeout (60 s by default) for a large package; --allow-build as its postinstall
# fetches a binary. pnpm's one-day release delay holds.
pnpm add -g \
  --store-dir="$PNPM_HOME/store" --fetch-timeout=300000 \
  --allow-build=@anthropic-ai/claude-code \
  "@anthropic-ai/claude-code@$CLAUDE_CODE_VERSION"
