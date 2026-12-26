#!/usr/bin/env bash
set -euo pipefail
export PORT="${VK_PORT:-3333}"
exec npx -y vibe-kanban@latest "$@"
