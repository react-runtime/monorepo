#!/usr/bin/env bash
# Signs gh in with the host's GitHub credential, which VS Code's git credential helper relays from
# the host while a window is attached (devcontainer.json's postAttachCommand). Once: the login is
# kept in the ~/.config/gh volume. Never asks and never fails: without a credential on the host,
# it says what to run instead.
set -uo pipefail

gh auth status -h github.com >/dev/null 2>&1 && exit 0

token=$(printf 'protocol=https\nhost=github.com\n\n' |
  GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never git credential fill 2>/dev/null |
  sed -n 's/^password=//p')

if [ -n "$token" ] && printf '%s' "$token" | gh auth login -h github.com --with-token 2>/dev/null; then
  echo "gh-login: signed in to github.com with the host's git credential"
else
  echo "gh-login: the host's git has no GitHub credential gh can use; run: gh auth login" >&2
fi
exit 0
