#!/usr/bin/env node
// Lints memory/projects/*.md. Exit code 1 when any note has warnings.
// Usage: node scripts/lint-notes.mjs [--quiet]
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lintMemory } from "./lib/notes-lint.mjs";

const MEMORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "memory");
const quiet = process.argv.includes("--quiet");
const res = lintMemory(MEMORY);
let total = 0;
for (const [name, warnings] of Object.entries(res)) {
  total += warnings.length;
  if (!warnings.length) { if (!quiet) console.log(`ok      note ${name}`); continue; }
  console.log(`WARN    note ${name} (${warnings.length})`);
  for (const w of warnings) console.log(`          ${w.line ? `projects/${name}.md:${w.line}  ` : ""}${w.msg}`);
}
process.exit(total ? 1 : 0);
