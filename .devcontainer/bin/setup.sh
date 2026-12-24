#!/usr/bin/env bash
# What the container needs once made (devcontainer.json's postCreateCommand). Only the folders'
# ownership is fatal; any other step that fails says what to run by hand.
set -euo pipefail

HOME_OF_IMAGE=/opt/devcontainer
WORKSPACE=${DEVCONTAINER_WORKSPACE:-$PWD}

# The volumes mounted under $HOME make Docker create their parents, as root, and a new volume where
# the image has no folder is root's: each handed to the user before anything writes there.
sudo mkdir -p "$HOME/.local/share/pnpm" "$HOME/.local/state" "$HOME/.config"
sudo chown "$(id -un):$(id -gn)" "$HOME/.local" "$HOME/.local/share" "$HOME/.local/state" \
  "$HOME/.local/share/pnpm" "$HOME/.config"
findmnt -rn -o TARGET | while IFS= read -r target; do
  case "$target" in
    "$HOME"/* | "$WORKSPACE/node_modules") sudo chown "$(id -un):$(id -gn)" "$target" ;;
  esac
done

cd "$WORKSPACE"

if [ -d .githooks ]; then
  git config core.hooksPath .githooks || echo "setup: git's hooks path was not set" >&2
fi

if [ -f pnpm-lock.yaml ]; then
  pnpm install --frozen-lockfile \
    || echo "setup: pnpm install failed: run it by hand at the repository root" >&2
  bash "$HOME_OF_IMAGE/bin/workspace-bin.sh" sync \
    || echo "setup: workspace-bin.sh sync failed: no workspace commands on PATH" >&2
fi

# Claude Code's plugins, for the user: ~/.claude is a volume, so one kept from an older image is
# brought to this image's. .claude/settings.local.json's enabledPlugins turns one off.
claude_plugins() {
  local plugin
  claude plugin marketplace add "$HOME_OF_IMAGE/plugins" || return 1
  claude plugin marketplace update devcontainer || return 1
  for plugin in dev-container relay-claude-typescript relay-claude-vscode; do
    claude plugin install "$plugin@devcontainer" --scope user || return 1
    claude plugin update "$plugin@devcontainer" --scope user || return 1
  done
}
claude_plugins \
  || echo "setup: Claude Code's plugins were not all installed: claude plugin marketplace add $HOME_OF_IMAGE/plugins" >&2
