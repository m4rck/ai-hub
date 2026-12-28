// Checks project notes against the format the dashboard and the agents rely on.
// Used by scripts/lint-notes.mjs (CLI, doctor.sh) and by the dashboard (warnings on project pages).
import fs from "node:fs";
import path from "node:path";

const CHECK = /^(\s*)[-*]\s*\[(.?)\]\s*(.*)$/;
const VALID = new Set([" ", "~", "x", "X", "!", "-"]);
const MAX_LINE = 160;
const MAX_BYTES = 6000;
const MAX_STATUS = 5;

export function lintNote(name, text, indexNames = null) {
  const out = [];
  const warn = (line, msg) => out.push({ line, msg });
  const lines = text.split("\n");
  const sections = [];
  lines.forEach((l, i) => { const m = l.match(/^## (.+)$/); if (m) sections.push({ title: m[1].trim(), line: i + 1 }); });
  const has = (t) => sections.some((s) => s.title === t);

  if (!/^---\n(?:[\s\S]*?\n)?title:/.test(text)) warn(1, "missing front matter with a title");
  if (!/^- \*\*Path:\*\*/m.test(text)) warn(0, "missing '- **Path:**' field");
  const backlog = /^- \*\*Tasks:\*\*/m.test(text); // tasks tracked in the project's own backlog files
  for (const t of ["Status", "Pending", "Sessions"]) if (!has(t)) warn(0, `missing section '## ${t}'`);
  if (!backlog && !has("Epics") && !has("Tasks")) warn(0, "no work tracked: add '## Epics' and/or '## Tasks'");
  const ts = sections.find((s) => s.title === "Tasks");
  if (ts) {
    const end = (sections.find((s) => s.line > ts.line) || { line: lines.length + 1 }).line;
    let hasTask = false;
    for (let i = ts.line; i < end - 1; i++) {
      const l = lines[i], n = i + 1;
      if (!l.trim()) continue;
      const m = l.match(CHECK);
      if (!m) { warn(n, "'## Tasks' holds only checklist items (tasks without an epic); move prose to '## Details'"); continue; }
      const [, indent, mark, title] = m;
      if (!VALID.has(mark)) warn(n, `unknown marker '[${mark}]': use [ ] [~] [x] [!] [-]`);
      if (indent.length === 0) hasTask = true;
      else if (indent.length !== 2) warn(n, `indent subtasks by exactly 2 spaces (found ${indent.length})`);
      else if (!hasTask) warn(n, "subtask without a parent task above it");
      if (!title.trim()) warn(n, "empty task title");
      if (l.length > MAX_LINE) warn(n, `task line is ${l.length} chars: keep it under ${MAX_LINE}, move detail to '## Details'`);
    }
  }
  if (indexNames && !indexNames.includes(name)) warn(0, "project is not listed in index.md");

  const size = Buffer.byteLength(text, "utf8");
  if (size > MAX_BYTES) warn(0, `note is ${(size / 1024).toFixed(1)} KB: keep it under ${MAX_BYTES / 1000} KB (fold old status, drop done subtasks and stale sessions)`);
  const body = (title) => {
    const s = sections.find((x) => x.title === title);
    if (!s) return [];
    const end = (sections.find((x) => x.line > s.line) || { line: lines.length + 1 }).line;
    return lines.slice(s.line, end - 1).map((l, i) => ({ l, n: s.line + i + 1 }));
  };
  const status = body("Status").filter(({ l }) => /^- /.test(l));
  if (status.length > MAX_STATUS) warn(status[0].n, `'## Status' has ${status.length} lines: keep at most ${MAX_STATUS}, fold older ones into one summary line`);
  for (const { l, n } of body("Details")) if (/^- \d{4}-\d{2}-\d{2}/.test(l)) warn(n, "dated snapshot in '## Details': state the current fact instead");
  for (const { l, n } of body("Sessions")) if (/SUPERSEDED/i.test(l)) warn(n, "superseded session: remove it");

  const ep = sections.find((s) => s.title === "Epics");
  if (ep) {
    const end = (sections.find((s) => s.line > ep.line) || { line: lines.length + 1 }).line;
    let epic = null, epicTasks = 0, hasTask = false;
    const closeEpic = () => { if (epic && !epicTasks) warn(epic.line, `epic '${epic.name}' has no tasks`); };
    for (let i = ep.line; i < end - 1; i++) {
      const l = lines[i], n = i + 1;
      if (/^### /.test(l)) { closeEpic(); epic = { name: l.slice(4).trim(), line: n }; epicTasks = 0; hasTask = false; continue; }
      if (/^#### /.test(l)) { warn(n, "use checklist items for tasks, not '####' headings"); continue; }
      const m = l.match(CHECK);
      if (!m) continue;
      const [, indent, mark, title] = m;
      if (!epic) { warn(n, "task outside any epic: add a '### <epic>' heading above it"); continue; }
      if (!l.trimStart().startsWith("- ")) warn(n, "checklist items start with '- ', not '*'");
      if (!VALID.has(mark)) warn(n, `unknown marker '[${mark}]': use [ ] [~] [x] [!] [-]`);
      if (indent.length === 0) { epicTasks++; hasTask = true; }
      else if (indent.length === 2) { if (!hasTask) warn(n, "subtask without a parent task above it"); }
      else warn(n, `indent subtasks by exactly 2 spaces (found ${indent.length})`);
      if (!title.trim()) warn(n, "empty task title");
      if (l.length > MAX_LINE) warn(n, `task line is ${l.length} chars: keep it under ${MAX_LINE}, move detail to '## Details'`);
    }
    closeEpic();
    if (!lines.slice(ep.line, end - 1).some((l) => /^### /.test(l))) warn(ep.line, "'## Epics' has no '### <epic>' yet");
  }
  return out;
}

export function lintMemory(memoryDir) {
  const index = fs.readFileSync(path.join(memoryDir, "index.md"), "utf8");
  const names = index.split("\n").filter((l) => /^\|/.test(l) && !/^\|\s*(Project|-)/.test(l)).map((l) => l.split("|")[1].trim());
  const dir = path.join(memoryDir, "projects");
  const result = {};
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".md") && !f.startsWith("_"))) {
    const name = f.replace(/\.md$/, "");
    result[name] = lintNote(name, fs.readFileSync(path.join(dir, f), "utf8"), names);
  }
  for (const n of names) if (!(n in result)) result[n] = [{ line: 0, msg: "listed in index.md but has no note" }];
  return result;
}
