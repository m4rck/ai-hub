#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TS="$(date +%Y%m%d%H%M%S)"

echo "==> Basic Memory: project 'ai-hub' -> $ROOT/memory"
uvx basic-memory project add ai-hub "$ROOT/memory" || echo "   (already registered)"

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
code --add-mcp "$(cat "$ROOT/config/vscode-mcp.json")" || echo "   Add it by hand from config/vscode-mcp.json"

echo "==> OpenCode"
if grep -q basic-memory "$HOME/.config/opencode/opencode.jsonc" 2>/dev/null; then
  echo "   (already present)"
else
  echo "   Add the block in config/opencode.mcp.jsonc to ~/.config/opencode/opencode.jsonc"
fi

echo "==> Skill orchestrator -> ~/.config/opencode/skills/orchestrator"
mkdir -p "$HOME/.config/opencode/skills"
ln -sfn "$ROOT/skills/orchestrator" "$HOME/.config/opencode/skills/orchestrator"

echo "==> Global instructions (symlinks)"
ln -sf "$ROOT/instructions/AGENTS.md" "$HOME/.config/opencode/AGENTS.md"
ln -sf "$ROOT/instructions/AGENTS.md" "$HOME/.copilot/copilot-instructions.md"

echo "==> VS Code Copilot Chat instructions (user prompts folder)"
VSP="$HOME/Library/Application Support/Code/User/prompts"
mkdir -p "$VSP"
{ printf -- '---\napplyTo: "**"\ndescription: ai-hub shared memory rules\n---\n\n'; cat "$ROOT/instructions/AGENTS.md"; } > "$VSP/ai-hub.instructions.md"

echo "==> Dashboard service (launchd, port 4747)"
"$ROOT/scripts/install-dashboard.sh"

echo "==> Memory autocommit"
"$ROOT/scripts/install-autocommit.sh"

echo "Done. Try: ./scripts/sessions.sh"
