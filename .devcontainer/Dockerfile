# The dev container's image, built on your machine from this repository alone. Its Features (Node,
# GitHub's CLI, Docker's) are devcontainer.json's, added on top.
ARG NODE_VERSION=26.13.1
FROM node:${NODE_VERSION}-bookworm AS build
ARG PNPM_VERSION
RUN npm install -g "pnpm@${PNPM_VERSION}"

# Claude Code, in the folder it has in the final image: pnpm's commands hold absolute paths.
FROM build AS agents
COPY .devcontainer/versions.env /opt/devcontainer/versions.env
COPY .devcontainer/bin/install-agents.sh /opt/devcontainer/bin/install-agents.sh
RUN PNPM_HOME=/opt/agents sh /opt/devcontainer/bin/install-agents.sh

# The VS Code extensions and the plugins' relay, from their sources (the root's .dockerignore lists
# what is sent, so a change to the published packages' sources builds nothing again).
FROM build AS local
WORKDIR /src
COPY . .
RUN --mount=type=cache,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir=/pnpm-store --filter . --filter './.devcontainer/**...'
RUN pnpm run package && pnpm --filter relay-claude-common run build
RUN set -eu; out=/opt/devcontainer; mkdir -p "$out/extensions" "$out/plugins/relay-claude-common"; \
    cp .devcontainer/extensions/*/*.vsix "$out/extensions/"; \
    cd .devcontainer/plugins; \
    cp -R .claude-plugin dev-container relay-claude-typescript relay-claude-vscode "$out/plugins/"; \
    cp -R relay-claude-common/dist "$out/plugins/relay-claude-common/dist"

FROM mcr.microsoft.com/devcontainers/base:bookworm
# jq: bin/claude-sessions.sh. python3: the dev-container plugin's hook. xdg-utils: xdg-open, which
# Claude Code's sign-in runs.
RUN apt-get update && export DEBIAN_FRONTEND=noninteractive \
    && apt-get -y install --no-install-recommends jq python3 xdg-utils \
    && rm -rf /var/lib/apt/lists/*
# Login shells, whose /etc/profile resets PATH.
RUN printf '%s\n' 'export PATH="/opt/agents/bin:/home/vscode/.local/share/pnpm/bin:$PATH:/home/vscode/.local/share/workspace-bin"' > /etc/profile.d/99-devcontainer.sh
COPY --from=agents --chown=vscode:vscode /opt/agents /opt/agents
COPY --from=local /opt/devcontainer /opt/devcontainer
COPY .devcontainer/bin/ /opt/devcontainer/bin/
