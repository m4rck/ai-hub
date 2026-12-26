#!/usr/bin/env bash
for c in node npx uvx git code opencode copilot; do
  command -v "$c" >/dev/null && echo "ok    $c" || echo "FALTA $c"
done
COLUMNS=200 uvx basic-memory project list 2>/dev/null | grep -q ai-hub && echo "ok    basic-memory ai-hub" || echo "FALTA basic-memory ai-hub"
grep -q basic-memory ~/.copilot/mcp-config.json 2>/dev/null && echo "ok    copilot MCP" || echo "FALTA copilot MCP"
grep -q basic-memory ~/.config/opencode/opencode.jsonc 2>/dev/null && echo "ok    opencode MCP" || echo "FALTA opencode MCP"
[ -L ~/.config/opencode/skills/orchestrator ] && echo "ok    skill orchestrator" || echo "FALTA skill orchestrator"
