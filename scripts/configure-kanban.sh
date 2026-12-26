#!/usr/bin/env bash
# Configura el perfil OPENCODE de Vibe Kanban para usar el OpenCode instalado.
set -euo pipefail
VK="http://localhost:${VK_PORT:-3333}/api"
OC="$(command -v opencode)"
TMP="$(mktemp)"
curl -sf "$VK/profiles" | node -e '
const c=JSON.parse(JSON.parse(require("fs").readFileSync(0)).data.content);
c.executors.OPENCODE.DEFAULT.OPENCODE.base_command_override=process.argv[1];
process.stdout.write(JSON.stringify(c));' "$OC" > "$TMP"
curl -sf -X PUT -H 'Content-Type: application/json' --data-binary @"$TMP" "$VK/profiles"
rm -f "$TMP"
echo
echo "OPENCODE -> $OC"
