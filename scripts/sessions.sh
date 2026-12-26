#!/usr/bin/env bash
# Lista las sesiones recientes de OpenCode de cada proyecto registrado en memory/index.md
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
N="${1:-3}"
grep -E '^\| [^-P]' "$ROOT/memory/index.md" | while IFS='|' read -r _ name path _; do
  name="$(echo "$name" | xargs)"; dir="$(echo "$path" | xargs)"; dir="${dir/#\~/$HOME}"
  [ -d "$dir" ] || { echo "## $name (ruta no encontrada: $dir)"; continue; }
  echo "## $name  ($dir)"
  (cd "$dir" && opencode session list --format json -n "$N" 2>/dev/null) | node -e '
    const s=JSON.parse(require("fs").readFileSync(0)||"[]");
    if(!s.length) console.log("  (sin sesiones)");
    for(const x of s) console.log(`  ${new Date(x.updated).toISOString().slice(0,16).replace("T"," ")}  ${x.id}  ${x.title}`);'
done
