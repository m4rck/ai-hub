#!/usr/bin/env bash
for c in node npx uvx git code opencode copilot; do
  command -v "$c" >/dev/null && echo "ok      $c" || echo "MISSING $c"
done
COLUMNS=200 uvx basic-memory project list 2>/dev/null | grep -q ai-hub && echo "ok      basic-memory ai-hub" || echo "MISSING basic-memory ai-hub"
grep -q basic-memory ~/.copilot/mcp-config.json 2>/dev/null && echo "ok      copilot MCP" || echo "MISSING copilot MCP"
grep -q basic-memory ~/.config/opencode/opencode.jsonc 2>/dev/null && echo "ok      opencode MCP" || echo "MISSING opencode MCP"
[ -L ~/.config/opencode/skills/orchestrator ] && echo "ok      skill orchestrator" || echo "MISSING skill orchestrator"
node "$(dirname "$0")/lint-notes.mjs" --quiet && echo "ok      notes format"
launchctl print "gui/$(id -u)/com.ai-hub.memory-autocommit" >/dev/null 2>&1 && echo "ok      memory autocommit" || echo "MISSING memory autocommit"
VSI="$HOME/Library/Application Support/Code/User/prompts/ai-hub.instructions.md"
[ -f "$VSI" ] && tail -n +6 "$VSI" | cmp -s - "$(dirname "$0")/../instructions/AGENTS.md" && echo "ok      vscode instructions" || echo "MISSING vscode instructions (run setup.sh to refresh)"
curl -s -m 5 -o /dev/null http://localhost:4747/ && echo "ok      dashboard :4747" || echo "MISSING dashboard (run scripts/install-dashboard.sh)"
