#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TS="$(date +%Y%m%d%H%M%S)"

echo "==> Basic Memory: proyecto 'ai-hub' -> $ROOT/memory"
uvx basic-memory project add ai-hub "$ROOT/memory" || echo "   (ya existía)"

echo "==> Copilot CLI (~/.copilot/mcp-config.json)"
CP="$HOME/.copilot/mcp-config.json"
mkdir -p "$(dirname "$CP")"
if [ -f "$CP" ]; then cp "$CP" "$CP.$TS.bak"; else echo '{"mcpServers":{}}' > "$CP"; fi
node -e '
const fs=require("fs"),[p,s]=process.argv.slice(1);
const a=JSON.parse(fs.readFileSync(p)),b=JSON.parse(fs.readFileSync(s));
a.mcpServers={...(a.mcpServers||{}),...b.mcpServers};
fs.writeFileSync(p,JSON.stringify(a,null,2)+"\n");' "$CP" "$ROOT/config/copilot-mcp-config.json"

echo "==> VS Code"
code --add-mcp "$(cat "$ROOT/config/vscode-mcp.json")" || echo "   Añádelo a mano desde config/vscode-mcp.json"

echo "==> OpenCode"
if grep -q basic-memory "$HOME/.config/opencode/opencode.jsonc" 2>/dev/null; then
  echo "   (ya presente)"
else
  echo "   Añade el bloque de config/opencode.mcp.jsonc a ~/.config/opencode/opencode.jsonc"
fi

echo "==> Skill orchestrator -> ~/.config/opencode/skills/orchestrator"
mkdir -p "$HOME/.config/opencode/skills"
ln -sfn "$ROOT/skills/orchestrator" "$HOME/.config/opencode/skills/orchestrator"

echo "==> Instrucciones globales (enlaces)"
ln -sf "$ROOT/instructions/AGENTS.md" "$HOME/.config/opencode/AGENTS.md"
ln -sf "$ROOT/instructions/AGENTS.md" "$HOME/.copilot/copilot-instructions.md"
echo "==> Autocommit de la memoria"
"$ROOT/scripts/install-autocommit.sh"

echo "Listo. Prueba: ./scripts/sessions.sh"
