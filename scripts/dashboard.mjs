#!/usr/bin/env node
// Read-only web dashboard for the projects in memory/index.md.
// Usage: node scripts/dashboard.mjs [port]   (default 4747, localhost only)
//
// Routes: /                     project overview
//         /p/<project>          detail: progress, trend, tasks, note, report, sessions, commits
//         /p/<project>/t/<id>   task detail
//         /api, /api/p/<project>, /api/p/<project>/t/<id>   same as JSON
//
// Per-project sources (lines in its note at memory/projects/<name>.md):
//   - **Progress:** <relative path to STATUS.md>   ("| Total" tables, with status-history.csv next to it)
//   - **Tasks:** <relative glob, e.g. docs/backlog/*.yaml>   (YAML lists with id, title, status)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { lintNote } from "./lib/notes-lint.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MEMORY = path.join(ROOT, "memory");
const COPILOT_STATE = path.join(process.env.COPILOT_HOME || path.join(os.homedir(), ".copilot"), "session-state");
const PORT = Number(process.argv[2] || 4747);
const WORKING_MS = 5 * 60 * 1000;

const home = (p) => p.replace(/^~/, os.homedir());
const run = (cmd, args, cwd) => {
  try { return execFileSync(cmd, args, { cwd, encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { return ""; }
};

// ---------- memory ----------

function readIndex() {
  const text = fs.readFileSync(path.join(MEMORY, "index.md"), "utf8");
  return text.split("\n")
    .filter((l) => /^\|/.test(l) && !/^\|\s*(Project|-)/.test(l))
    .map((l) => l.split("|").slice(1, -1).map((c) => c.trim()))
    .map(([name, dir, status]) => ({ name, dir: home(dir), status }));
}

function section(md, title) {
  const m = md.match(new RegExp(`^## ${title}\\s*\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, "m"));
  return m ? m[1].split("\n").map((l) => l.replace(/^- /, "").trim()).filter(Boolean) : [];
}

function readNote(name) {
  const f = path.join(MEMORY, "projects", `${name}.md`);
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "";
}

function noteField(note, label) {
  const m = note.match(new RegExp(`^- \\*\\*${label}:\\*\\*\\s*\`?([^\\s\`]+)`, "m"));
  return m ? m[1] : "";
}

// ---------- sessions ----------

// Last non-empty assistant message, reading only the tail of a large events file.
function copilotSession(id) {
  const dir = path.join(COPILOT_STATE, id);
  const ev = path.join(dir, "events.jsonl");
  if (!fs.existsSync(ev)) return null;
  const { size, mtimeMs } = fs.statSync(ev);
  const len = Math.min(size, 3_000_000);
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(ev, "r");
  fs.readSync(fd, buf, 0, len, size - len);
  fs.closeSync(fd);
  let last = "";
  for (const line of buf.toString("utf8").split("\n").slice(1)) {
    if (!line.includes('"assistant.message"')) continue;
    try { const c = JSON.parse(line).data?.content; if (c && c.trim()) last = c.trim(); } catch {}
  }
  const open = fs.readdirSync(dir).some((n) => n.startsWith("inuse.") && n.endsWith(".lock"));
  const meta = fs.existsSync(path.join(dir, "workspace.yaml")) ? fs.readFileSync(path.join(dir, "workspace.yaml"), "utf8") : "";
  const idle = Date.now() - mtimeMs;
  return {
    tool: "Copilot CLI", id, title: (meta.match(/^name:\s*(.*)$/m) || [])[1] || id,
    updated: mtimeMs, state: idle < WORKING_MS ? "working" : open ? "waiting" : "closed",
    last, resume: `copilot --resume ${id}`,
  };
}

const OC_LIST = new Map();
function opencodeList(dir) {
  const hit = OC_LIST.get(dir);
  if (hit && Date.now() - hit.at < 10_000) return hit.out;
  const out = run("opencode", ["session", "list", "--format", "json", "-n", "50"], dir);
  OC_LIST.set(dir, { out, at: Date.now() });
  return out;
}

function opencodeSessions(dir, n = 2) {
  const out = JSON.stringify(JSON.parse(opencodeList(dir) || "[]").slice(0, n));
  try {
    return JSON.parse(out || "[]").map((s) => ({
      tool: "OpenCode", id: s.id, title: s.title, updated: s.updated,
      state: Date.now() - s.updated < WORKING_MS ? "working" : "closed",
      last: "", resume: `cd ${dir} && opencode -s ${s.id}`,
    }));
  } catch { return []; }
}

function opencodeNoted(note) {
  const out = [];
  for (const m of note.matchAll(/cd (\S+) && opencode -s (ses_\w+)/g)) {
    const [, dir, id] = m;
    let list = [];
    try { list = JSON.parse(opencodeList(home(dir)) || "[]"); } catch {}
    const s = list.find((x) => x.id === id);
    if (s) out.push({ tool: "OpenCode", id, title: s.title, updated: s.updated,
      state: Date.now() - s.updated < WORKING_MS ? "working" : "closed", last: "", resume: `cd ${dir} && opencode -s ${id}` });
  }
  return out;
}

function sessionsFor(p, note, local = 2) {
  const copilot = [...note.matchAll(/^(?!.*SUPERSEDED).*copilot --resume ([0-9a-f-]{20,})/gm)].map((m) => copilotSession(m[1])).filter(Boolean);
  const noted = opencodeNoted(note);
  const own = fs.existsSync(p.dir) ? opencodeSessions(p.dir, local).filter((s) => !noted.some((n) => n.id === s.id)) : [];
  return [...copilot, ...noted, ...own].sort((a, b) => b.updated - a.updated);
}

// ---------- progress and tasks ----------

function statusFile(p, note) {
  const rel = noteField(note, "Progress") || "docs/progress/STATUS.md";
  const f = path.join(p.dir, rel);
  return fs.existsSync(f) ? f : "";
}

function progress(file) {
  if (!file) return [];
  const rows = fs.readFileSync(file, "utf8").split("\n").filter((l) => /^\| Total /.test(l));
  const pct = (l) => Number((l.match(/([\d.]+)%\s*\|\s*$/) || [])[1]);
  const out = [];
  if (rows[0]) { const c = rows[0].split("|").map((x) => x.trim()); out.push({ label: `Tasks (${c[5]}/${Number(c[7]) - Number(c[6])})`, pct: pct(rows[0]) }); }
  if (rows[1]) out.push({ label: "Parity", pct: pct(rows[1]) });
  return out;
}

// Why each blocked task is blocked: the "Why" column of a "### Blocked" table in the progress report,
// falling back to the sentence of the task's notes that says blocked/deferred/superseded.
function blockedReasons(file) {
  if (!file) return {};
  const m = fs.readFileSync(file, "utf8").match(/^### Blocked\s*\n([\s\S]*?)(?=^#{1,3} |(?![\s\S]))/m);
  const out = {};
  if (!m) return out;
  for (const l of m[1].split("\n").filter((x) => /^\|/.test(x) && !/^\|\s*(Ticket|-)/.test(x))) {
    const [ticket, why] = l.split("|").slice(1, -1).map((c) => c.trim());
    const id = (ticket.match(/`([^`]+)`/) || [])[1];
    if (id && why) out[id] = why.replace(/^Blocked:\s*/i, "");
  }
  return out;
}

function reasonFromNotes(notes) {
  const sentences = String(notes || "").replace(/\s+/g, " ").split(/(?<=\.)\s+/);
  return sentences.find((x) => /\b(blocked|deferred|superseded|waiting|until)\b/i.test(x)) || "";
}

function history(file) {
  const f = file && path.join(path.dirname(file), "status-history.csv");
  if (!f || !fs.existsSync(f)) return [];
  const [head, ...rows] = fs.readFileSync(f, "utf8").trim().split("\n");
  const cols = head.split(",");
  return rows.map((r) => Object.fromEntries(r.split(",").map((v, i) => [cols[i], v])))
    .map((r) => ({ date: r.date, commit: r.commit,
      tickets: 100 * r.tickets_done / r.tickets_total, parity: 100 * r.parity_matched / r.parity_total }))
    .filter((r) => Number.isFinite(r.tickets));
}

function globFiles(dir, pattern) {
  const d = path.join(dir, path.dirname(pattern));
  if (!fs.existsSync(d)) return [];
  const re = new RegExp("^" + path.basename(pattern).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
  return fs.readdirSync(d).filter((n) => re.test(n)).sort().map((n) => path.join(d, n));
}

function tasks(p, note) {
  const pattern = noteField(note, "Tasks");
  if (!pattern || !fs.existsSync(p.dir)) return [];
  const out = [];
  for (const f of globFiles(p.dir, pattern)) {
    let doc;
    try { doc = YAML.parse(fs.readFileSync(f, "utf8")); } catch { continue; }
    if (!Array.isArray(doc)) continue;
    for (const t of doc) if (t && t.id) out.push({ ...t, file: path.relative(p.dir, f), area: String(t.id).split("-")[0] });
  }
  return out;
}

function gitInfo(dir, { worktrees: wt = true } = {}) {
  if (!fs.existsSync(path.join(dir, ".git"))) return null;
  const lines = run("git", ["status", "--porcelain", "--branch"], dir).split("\n").filter(Boolean);
  const branch = (lines[0] || "").replace(/^## /, "").replace(/\.\.\..*$/, "").replace(/^No commits yet on /, "");
  const dirty = lines.length - 1;
  const worktrees = wt ? run("git", ["worktree", "list", "--porcelain"], dir).split("\n").filter((l) => l.startsWith("worktree ")).length - 1 : 0;
  return { branch, dirty, worktrees: Math.max(0, worktrees) };
}

function commits(dir, args = [], n = 15) {
  const out = run("git", ["log", `-${n}`, "--format=%h%x1f%ct%x1f%an%x1f%s", ...args], dir);
  return out ? out.split("\n").map((l) => { const [hash, t, author, subject] = l.split("\x1f"); return { hash, time: t * 1000, author, subject }; }) : [];
}

// Repos of a multi-repo project: "- **Repos:** web, web-v2" (relative to the project path).
function repos(p, note) {
  const m = note.match(/^- \*\*Repos:\*\*\s*(.+)$/m);
  if (!m) return [];
  return m[1].split(",").map((x) => x.trim().replace(/`/g, "")).filter(Boolean).map((name) => {
    const dir = path.join(p.dir, name);
    const g = gitInfo(dir, { worktrees: false });
    const last = g ? commits(dir, [], 1)[0] : null;
    return { name, dir, exists: fs.existsSync(dir), ...(g || {}), last };
  });
}

function repoCommits(rs, n = 15) {
  return rs.filter((r) => r.branch !== undefined).flatMap((r) => commits(r.dir, [], n).map((c) => ({ ...c, repo: r.name })))
    .sort((a, b) => b.time - a.time).slice(0, n);
}

// Epics in the note:
//   ## Epics
//   ### <name>
//   - Status: doing            (optional; otherwise derived from its tasks)
//   - Goal: <one line>         (optional)
//   - [ ] task  [~] doing  [x] done  [!] blocked  [-] dropped
//     - [ ] subtask           (indented under its task; same markers)
const MARK = { " ": "todo", "~": "doing", "x": "done", "X": "done", "!": "blocked", "-": "out" };
function checklist(lines) {
  const items = [];
  for (const l of lines) {
    const m = l.match(/^(\s*)- \[([ ~xX!-])\]\s*(.+)$/);
    if (!m) continue;
    const item = { title: m[3].trim(), status: MARK[m[2]], subtasks: [] };
    if (m[1].length >= 2 && items.length) items.at(-1).subtasks.push(item);
    else items.push(item);
  }
  return items;
}

// Tasks that belong to no epic: checklist under "## Tasks" (same markers and subtasks as epics).
function looseTasks(note) {
  const m = note.match(/^## Tasks\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m);
  return m ? checklist(m[1].split("\n")) : [];
}

function epics(note) {
  const m = note.match(/^## Epics\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m);
  if (!m) return [];
  return m[1].split(/^### /m).slice(1).map((block) => {
    const [head, ...lines] = block.split("\n");
    const field = (k) => (lines.find((l) => new RegExp(`^- ${k}:`, "i").test(l)) || "").replace(/^- \w+:\s*/i, "").trim();
    const items = checklist(lines);
    const c = countBy(items, "status");
    const derived = !items.length ? "todo" : c.blocked ? "blocked" : c.doing ? "doing" : items.every((t) => t.status === "done" || t.status === "out") ? "done" : c.done ? "doing" : "todo";
    const st = field("Status").toLowerCase();
    return { name: head.trim(), status: MARK[st] || (TASK[st] ? st : derived), goal: field("Goal"), tasks: items, counts: c };
  });
}

// Stale-while-revalidate cache: answer from the last result and recompute after the response is sent,
// so git/opencode/copilot reads (≈1.5 s for several repos) never block a page view. First hit computes inline.
const CACHE = new Map();
const FRESH_MS = 15_000;
let DATA_AT = Date.now(); // when the data shown on the current page was computed
function cached(key, fn, force = false) {
  const hit = CACHE.get(key);
  if (force) { OC_LIST.clear(); const value = fn(); CACHE.set(key, { value, at: Date.now() }); DATA_AT = Date.now(); return value; }
  if (hit) DATA_AT = hit.at;
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.value;
  if (hit) {
    if (!hit.refreshing) { hit.refreshing = true; setImmediate(() => { try { CACHE.set(key, { value: fn(), at: Date.now() }); } catch { hit.refreshing = false; } }); }
    return hit.value;
  }
  const value = fn();
  CACHE.set(key, { value, at: Date.now() });
  DATA_AT = Date.now();
  return value;
}

// ---------- model ----------

function findProject(name) { return readIndex().find((p) => p.name === name); }

function summary(p) {
  const note = readNote(p.name);
  const exists = fs.existsSync(p.dir);
  const status = exists ? statusFile(p, note) : "";
  const ts = exists ? tasks(p, note) : [];
  const ep = epics(note);
  return {
    ...p, exists, epics: ep.map(({ name, status }) => ({ name, status })),
    lint: lintNote(p.name, note, readIndex().map((x) => x.name)).length,
    pending: section(note, "Pending").slice(0, 3),
    progress: progress(status),
    taskCounts: countBy(ts.length ? ts : [...ep.flatMap((e) => e.tasks), ...looseTasks(note)], "status"),
    git: exists ? gitInfo(p.dir) : null,
    repos: exists ? repos(p, note) : [],
    sessions: sessionsFor(p, note),
  };
}

function detail(p) {
  const note = readNote(p.name);
  const exists = fs.existsSync(p.dir);
  const status = exists ? statusFile(p, note) : "";
  const ts = exists ? tasks(p, note) : [];
  return {
    ...p, exists, note, epics: epics(note), loose: looseTasks(note),
    lint: lintNote(p.name, note, readIndex().map((x) => x.name)),
    progress: progress(status),
    history: history(status),
    report: status ? { file: path.relative(p.dir, status), text: fs.readFileSync(status, "utf8") } : null,
    tasks: ts.map(({ id, title, status, area, depends, file, notes }) => ({ id, title, status, area, depends: depends || [], file,
      why: status === "blocked" ? (blockedReasons(statusFile(p, note))[id] || reasonFromNotes(notes)) : "" })),
    git: exists ? gitInfo(p.dir) : null,
    repos: exists ? repos(p, note) : [],
    commits: [],
    sessions: sessionsFor(p, note, 10),
  };
}

function withCommits(d) {
  d.commits = d.repos.length ? repoCommits(d.repos) : d.exists ? commits(d.dir) : [];
  return d;
}

function taskDetail(p, id) {
  const note = readNote(p.name);
  const ts = tasks(p, note);
  const t = ts.find((x) => x.id === id);
  if (!t) return null;
  const byId = Object.fromEntries(ts.map((x) => [x.id, x]));
  const branches = run("git", ["branch", "-a", "--list", `*${id}*`, "--format=%(refname:short)"], p.dir).split("\n").filter(Boolean);
  return {
    project: p.name, ...t,
    depends: (t.depends || []).map((d) => ({ id: d, status: byId[d]?.status || "?", title: byId[d]?.title || "" })),
    dependents: ts.filter((x) => (x.depends || []).includes(id)).map((x) => ({ id: x.id, status: x.status, title: x.title })),
    branches,
    commits: commits(p.dir, ["--all", "--fixed-strings", `--grep=${id}`], 30),
    inReport: extractMentions(statusFile(p, note), id),
    why: t.status === "blocked" ? (blockedReasons(statusFile(p, note))[id] || reasonFromNotes(t.notes)) : "",
  };
}

function extractMentions(file, id) {
  if (!file) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter((l) => l.includes(id)).slice(0, 10);
}

function countBy(list, key) {
  const out = {};
  for (const x of list) out[x[key]] = (out[x[key]] || 0) + 1;
  return out;
}

// ---------- HTML ----------
// Look: web-v2 DESIGN.md (wemuf) — monochrome first, pill controls, flat bordered surfaces,
// status by label + colour, tabular figures. Tokens below mirror its tokens.css.

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const enc = encodeURIComponent;
const pct = (n) => `${Number(n).toLocaleString("en-GB", { maximumFractionDigits: 1 })}%`;

const SESSION = { working: ["Working", "success"], waiting: ["Waiting for you", "warning"], closed: ["Idle", "neutral"] };
const TASK = { doing: ["In progress", "info"], blocked: ["Blocked", "danger"], todo: ["To do", "neutral"], done: ["Done", "success"], out: ["Dropped", "muted"] };
const ORDER = ["doing", "blocked", "todo", "done", "out"];
const badge = ([label, tone]) => `<span class="badge" data-tone="${tone}"><i></i>${esc(label)}</span>`;
const taskBadge = (s) => badge(TASK[s] || [s, "neutral"]);
const sessionBadge = (s) => badge(SESSION[s] || [s, "neutral"]);

// Minimal Markdown: headings, lists, tables, code blocks, links, bold and inline code.
function md(text) {
  const inline = (s) => esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  const lines = text.replace(/^---\n[\s\S]*?\n---\n/, "").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^```/.test(l)) {
      const buf = [];
      while (++i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i]);
      out.push(`<pre>${esc(buf.join("\n"))}</pre>`);
    } else if (/^#{1,6} /.test(l)) {
      const n = Math.min(l.match(/^#+/)[0].length + 2, 6);
      out.push(`<h${n}>${inline(l.replace(/^#+ /, ""))}</h${n}>`);
    } else if (/^\|/.test(l)) {
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(lines[i++]);
      i--;
      const cells = (r) => r.split("|").slice(1, -1).map((c) => c.trim());
      const body = rows.filter((r) => !/^\|[\s:|-]+\|$/.test(r));
      const num = (c) => /^[\d.,%\s—-]+$/.test(c) ? ' class="num"' : "";
      out.push(`<div class="frame"><table>${body.map((r, k) => `<tr>${cells(r).map((c) => k ? `<td${num(c)}>${inline(c)}</td>` : `<th>${inline(c)}</th>`).join("")}</tr>`).join("")}</table></div>`);
    } else if (/^\s*[-*] /.test(l)) {
      const items = [];
      while (i < lines.length && /^\s*([-*] |\s{2,}\S)/.test(lines[i])) {
        if (/^\s*[-*] /.test(lines[i])) items.push(lines[i].replace(/^\s*[-*] /, ""));
        else items[items.length - 1] += " " + lines[i].trim();
        i++;
      }
      i--;
      out.push(`<ul>${items.map((x) => `<li>${inline(x)}</li>`).join("")}</ul>`);
    } else if (l.trim()) {
      const buf = [l];
      while (i + 1 < lines.length && lines[i + 1].trim() && !/^(#|\||```|\s*[-*] )/.test(lines[i + 1])) buf.push(lines[++i]);
      out.push(`<p>${inline(buf.join(" "))}</p>`);
    }
  }
  return out.join("\n");
}

function chart(hist) {
  if (hist.length < 2) return `<p class="empty">No history yet: it appears once the project records measurements.</p>`;
  const W = 720, H = 200, L = 40, R = 12, T = 12, B = 28;
  const t0 = Date.parse(hist[0].date), t1 = Date.parse(hist.at(-1).date);
  const lo = Math.max(0, Math.floor(Math.min(...hist.map((h) => Math.min(h.tickets, h.parity))) / 10) * 10);
  const x = (h) => L + (W - L - R) * ((Date.parse(h.date) - t0) / (t1 - t0 || 1));
  const y = (v) => T + (H - T - B) * (1 - (v - lo) / (100 - lo || 1));
  const ticks = [lo, Math.round((lo + 100) / 2), 100];
  const path = (k) => hist.map((h, i) => `${i ? "L" : "M"}${x(h).toFixed(1)},${y(h[k]).toFixed(1)}`).join("");
  const day = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const last = hist.at(-1), first = hist[0];
  return `<figure class="chart">
    <div class="legend"><span data-s="a">Tasks done (report) <b>${pct(last.tickets)}</b></span><span data-s="b">Parity <b>${pct(last.parity)}</b></span></div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Trend since ${day(first.date)}: tasks from ${pct(first.tickets)} to ${pct(last.tickets)}, parity from ${pct(first.parity)} to ${pct(last.parity)}">
      ${ticks.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join("")}
      <path class="s-b" d="${path("parity")}"/><path class="s-a" d="${path("tickets")}"/>
      <circle class="s-a" cx="${x(last)}" cy="${y(last.tickets)}" r="3.5"/><circle class="s-b" cx="${x(last)}" cy="${y(last.parity)}" r="3.5"/>
      <text x="${L}" y="${H - 6}">${day(first.date)}</text><text x="${W - R}" y="${H - 6}" text-anchor="end">${day(last.date)}</text>
    </svg>
    <figcaption>${hist.length} measurements, one per merge.</figcaption>
  </figure>`;
}

const meter = (b) => `<div class="meter"><span>${esc(b.label)}</span><div class="track"><i style="width:${b.pct}%"></i></div><b class="num">${pct(b.pct)}</b></div>`;
const copyBtn = (cmd, label = "Copy command") => `<button type="button" class="btn" data-cmd="${esc(cmd)}" data-label="${esc(label)}">${esc(label)}</button>`;

const sessionRow = (s) => `<li class="session">
  <div class="session-head">${sessionBadge(s.state)}<span class="meta">${esc(s.tool)} · ${ago(s.updated)}</span></div>
  <div class="session-title">${esc(s.title)}</div>
  ${copyBtn(s.resume, "Copy resume command")}
</li>`;

const commitRows = (list) => list.length
  ? `<ul class="rows">${list.map((c) => `<li>${c.repo ? `<span class="badge" data-tone="muted"><i></i>${esc(c.repo)}</span>` : ""}<code>${esc(c.hash)}</code><span class="grow">${esc(c.subject)}</span><span class="meta num">${ago(c.time)}</span></li>`).join("")}</ul>`
  : `<p class="empty">No commits.</p>`;

const CSS = `
@font-face{font-family:Geist;src:url(/assets/fonts/Geist-Variable.woff2) format("woff2");font-weight:100 900;font-display:swap}
:root{--bg:#f6f6f6;--surface:#fff;--surface-muted:#eee;--border:#e2e2e2;--border-strong:#858585;--fg:#000;--fg-muted:#5e5e5e;
--accent:#000;--accent-fg:#fff;--ring:#000;--success:#0e7a3e;--warning:#9a5b00;--danger:#c4271d;--info:#1e62e0;--neutral:#6b6b6b;
--r-sm:8px;--r-md:12px;--r-lg:16px;--pill:999px;--fast:120ms;--ease:cubic-bezier(.2,0,0,1)}
@media (prefers-color-scheme:dark){:root{--bg:#0a0a0a;--surface:#161616;--surface-muted:#232323;--border:#2e2e2e;--border-strong:#737373;--fg:#fff;--fg-muted:#a6a6a6;
--accent:#fff;--accent-fg:#000;--ring:#fff;--success:#3cc77a;--warning:#f2a93b;--danger:#ff6b5e;--info:#6aa1ff;--neutral:#9e9e9e}}
@media (prefers-reduced-motion:reduce){:root{--fast:0ms}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:400 14px/20px Geist,system-ui,sans-serif;font-feature-settings:"ss01"}
a{color:inherit;text-underline-offset:3px}a:hover{text-decoration-thickness:2px}
:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
.skip{position:absolute;left:-999px}.skip:focus{left:16px;top:8px;background:var(--surface);padding:8px 12px;border-radius:var(--pill);z-index:9}
.topbar{position:sticky;top:0;z-index:5;background:var(--surface);border-bottom:1px solid var(--border)}
.topbar-in,.page{max-width:1280px;margin:0 auto;padding:0 32px}
.topbar-in{display:flex;align-items:center;gap:16px;height:56px}
.brand{font-weight:700;font-size:16px;text-decoration:none;white-space:nowrap}



.stamp{margin-left:auto;color:var(--fg-muted);font-size:13px;white-space:nowrap}.refresh{display:inline-flex;align-items:center;gap:6px;text-decoration:none}.refresh svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}.refresh[aria-busy=true] svg{animation:spin .8s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}
.crumbs{min-width:0;overflow:hidden;padding-left:16px;border-left:1px solid var(--border)}
.crumbs ol{display:flex;align-items:center;gap:4px;list-style:none;margin:0;padding:0;min-width:0}
.crumbs li{display:flex;align-items:center;gap:4px;min-width:0}
.crumbs a,.crumbs span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:500}
.crumbs a{color:var(--fg-muted);text-decoration:none;padding:4px 2px}.crumbs a:hover{color:var(--fg);text-decoration:underline}
.crumbs span[aria-current]{color:var(--fg);font-weight:600}
.sep{width:16px;height:16px;flex:none;fill:none;stroke:var(--fg-muted);stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.page{padding-top:24px;padding-bottom:48px}
.page>*+*{margin-top:24px}.page-head{display:flex;flex-wrap:wrap;align-items:flex-end;gap:12px 24px}
.page-head h1{margin:0;font-size:24px;line-height:32px;font-weight:700}
.page-head>div:first-child{flex:1 1 480px;min-width:0}.page-head p{margin:4px 0 0;color:var(--fg-muted);overflow-wrap:anywhere}.page-head .actions{margin-left:auto;display:flex;gap:8px}
h2{margin:0;font-size:16px;line-height:24px;font-weight:600}h3{margin:16px 0 8px;font-size:14px;font-weight:600}
.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--r-lg);padding:20px;min-width:0}
.card-head{display:flex;align-items:center;gap:12px;margin-bottom:12px}.card-head .meta{margin-left:auto}
.stack>*+*{margin-top:24px}.stack>*,.layout>*{min-width:0}.layout{display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:24px;align-items:start}
.projects{display:grid;grid-template-columns:repeat(auto-fill,minmax(460px,1fr));gap:24px;align-items:stretch}
.meta{color:var(--fg-muted);font-size:13px;line-height:18px;font-weight:500}.muted{color:var(--fg-muted)}
.num{font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
code{font:13px/18px ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--surface-muted);padding:2px 6px;border-radius:6px}
pre{font:13px/20px ui-monospace,Menlo,monospace;background:var(--surface-muted);padding:12px;border-radius:var(--r-sm);overflow:auto}
.badge{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:var(--pill);background:var(--surface-muted);font-size:13px;font-weight:500;white-space:nowrap}
.badge i{width:8px;height:8px;border-radius:50%;background:var(--tone)}
[data-tone=success]{--tone:var(--success)}[data-tone=warning]{--tone:var(--warning)}[data-tone=danger]{--tone:var(--danger)}
[data-tone=info]{--tone:var(--info)}[data-tone=neutral]{--tone:var(--neutral)}[data-tone=muted]{--tone:var(--border-strong)}
.btn,.chip,.field{font:500 14px/20px inherit;font-family:inherit;color:var(--fg);height:40px;border-radius:var(--pill);border:0;padding:0 16px;cursor:pointer;transition:background var(--fast) var(--ease)}
.btn{background:var(--surface-muted)}.btn:hover{background:var(--border)}.btn.primary{background:var(--accent);color:var(--accent-fg)}
.btn.sm{height:32px;padding:0 12px;font-size:13px}
.field{background:var(--surface);border:1px solid var(--border-strong);border-radius:var(--r-md);cursor:text}select.field{cursor:pointer}
.chips{display:flex;flex-wrap:wrap;gap:8px}.chip{display:inline-flex;align-items:center;gap:8px;background:var(--surface);border:1px solid var(--border);height:36px}
.chip i{width:8px;height:8px;border-radius:50%;background:var(--tone)}.chip b{font-variant-numeric:tabular-nums}
.chip[aria-pressed=true]{background:var(--surface-muted);border-color:var(--fg)}.chip[aria-pressed=false]{color:var(--fg-muted)}.chip[aria-pressed=false] i{background:var(--border-strong)}.chip[aria-pressed=false]:hover{background:var(--surface-muted)}
.kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border:1px solid var(--border);border-radius:var(--r-lg);background:var(--surface)}
.kpi{padding:16px 20px}.kpi+.kpi{border-left:1px solid var(--border)}.kpi .meta{display:block}
.kpi b{display:block;font-size:32px;line-height:40px;font-weight:700;font-variant-numeric:tabular-nums;margin-top:4px}.kpi small{color:var(--fg-muted)}
.meter{display:grid;grid-template-columns:150px 1fr 64px;gap:12px;align-items:center;margin:8px 0}
.track{height:8px;border-radius:var(--pill);background:var(--surface-muted);overflow:hidden}.track i{display:block;height:100%;background:var(--fg);border-radius:var(--pill)}
.counts{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}
.rows{list-style:none;margin:0;padding:0}.rows li{display:flex;gap:12px;align-items:baseline;padding:10px 0;border-top:1px solid var(--border)}
.rows li:first-child{border-top:0}.grow{flex:1;min-width:0;overflow-wrap:anywhere}
.session{list-style:none;padding:12px 0;border-top:1px solid var(--border)}.session:first-child{border-top:0;padding-top:0}
.sessions{margin:0;padding:0}.session-head{display:flex;align-items:center;gap:8px}.session-title{font-weight:600;margin:8px 0}
.quote{margin:0 0 12px;padding:8px 12px;border-radius:var(--r-sm);background:var(--surface-muted);color:var(--fg-muted);font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere}
.pending{margin:4px 0 0;padding-left:18px}.pending li{margin:4px 0}
.foot{display:flex;flex-wrap:wrap;gap:4px 16px;margin-top:16px;padding-top:12px;border-top:1px solid var(--border)}
.more{display:inline-flex;align-items:center;gap:6px;font-weight:500;text-decoration:none;height:40px}.more:hover{text-decoration:underline}
.toolbar{display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin:16px 0}.toolbar .field{min-width:0}
.frame{overflow:auto;border:1px solid var(--border);border-radius:var(--r-md);max-width:100%}
table{border-collapse:collapse;width:100%}
th{position:sticky;top:0;background:var(--surface-muted);text-align:left;font-size:13px;line-height:16px;font-weight:500;color:var(--fg-muted);padding:10px 16px;white-space:nowrap}
td{padding:12px 16px;border-top:1px solid var(--border);vertical-align:top}
tbody tr:hover{background:var(--surface-muted)}td a.row-link{text-decoration:none;font-weight:500}td a.row-link:hover{text-decoration:underline}
.tasks .frame{max-height:640px}.id{white-space:nowrap}
.empty{color:var(--fg-muted);margin:0}
.chart{margin:0}.chart svg{width:100%;height:auto;display:block}.chart text{font:13px Geist,sans-serif;fill:var(--fg-muted)}
.chart .grid{stroke:var(--border)}.chart path{fill:none;stroke-width:2;stroke-linejoin:round}
.chart .s-a{stroke:var(--fg)}.chart circle.s-a{fill:var(--fg)}.chart .s-b{stroke:var(--fg-muted);stroke-dasharray:5 4}.chart circle.s-b{fill:var(--fg-muted);stroke:none}
.legend{display:flex;flex-wrap:wrap;gap:4px 20px;margin-bottom:8px;font-size:13px}.legend span{white-space:nowrap}.legend span::before{content:"";display:inline-block;width:16px;height:0;border-top:2px solid var(--fg);margin-right:8px;vertical-align:middle}
.legend [data-s=b]::before{border-top:2px dashed var(--fg-muted)}.chart figcaption{margin-top:4px}
.prose{overflow-wrap:anywhere}.prose h3,.prose h4,.prose h5{margin:20px 0 8px;font-size:14px;font-weight:600}.prose ul{padding-left:18px}.prose li{margin:4px 0}.prose p{margin:8px 0}
.prose .frame{margin:12px 0}details>summary{cursor:pointer;font-weight:600;list-style:none;display:flex;align-items:center;gap:8px;min-height:40px}
details>summary::before{content:"›";display:inline-block;transition:transform var(--fast) var(--ease)}details[open]>summary::before{transform:rotate(90deg)}
dl.facts{display:grid;grid-template-columns:140px minmax(0,1fr);gap:12px 16px;margin:0}dl.facts dt{color:var(--fg-muted);font-size:13px;font-weight:500;padding-top:2px}dl.facts dd{margin:0;overflow-wrap:anywhere}
.tags{display:flex;flex-wrap:wrap;gap:6px}
.alert{border-left:4px solid var(--warning)}.alert-danger{border-left:4px solid var(--danger)}.why-big{margin:0}
.why{margin-top:6px;font-size:13px;color:var(--fg-muted);border-left:2px solid var(--danger);padding-left:8px}.why b{color:var(--danger);font-weight:600}
.collapse{margin-left:8px;width:32px;height:32px;flex:none;border:0;border-radius:var(--pill);background:transparent;color:var(--fg-muted);cursor:pointer;display:inline-grid;place-items:center}
.collapse:hover{background:var(--surface-muted);color:var(--fg)}.collapse svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round;transition:transform var(--fast) var(--ease)}
.card-head .meta+.collapse{margin-left:8px}.card-head h2+.collapse{margin-left:auto}.card-head h2+.meta{margin-left:auto}
.collapsed .collapse svg{transform:rotate(-90deg)}.collapsed>:not(.card-head){display:none}.collapsed>.card-head{margin-bottom:0}
.more-btn{margin-top:12px}
.work-item{border-top:1px solid var(--border)}.work-item:first-child{border-top:0}
.work-item>summary,.work-item.plain{display:grid;grid-template-columns:minmax(0,1fr) auto 160px;align-items:center;gap:12px;padding:12px 0;min-height:48px;list-style:none;cursor:pointer}
.work-item.plain{cursor:default}.work-item>summary::before{display:none}
.work-name{display:flex;align-items:center;gap:8px;min-width:0;font-weight:600}.work-item.closed .work-name{color:var(--fg-muted);font-weight:500}
.work-item>summary .work-name::before{content:"›";color:var(--fg-muted);display:inline-block;width:10px;transition:transform var(--fast) var(--ease)}.work-item[open]>summary .work-name::before{transform:rotate(90deg)}
.work-item.plain .work-name::before{content:"";width:10px}
.tag{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:var(--pill);font-size:12px;font-weight:600;flex:none}
.epic-tag{background:var(--fg);color:var(--bg)}
.subtasks li{display:flex;align-items:center;gap:10px}.subtasks li i{width:8px;height:8px;border-radius:50%;flex:none}.subtasks .st{min-width:76px;text-align:right}.subtasks li.closed>.grow{color:var(--fg-muted)}
.work-item .epic-goal{margin:-4px 0 8px 18px}.work-item .epic-tasks{margin:0 0 12px 18px}.work-item>.subtasks{margin:0 0 12px 22px}
@media (max-width:640px){.work-item>summary,.work-item.plain{grid-template-columns:minmax(0,1fr) auto}.work-item .epic-prog{grid-column:1/-1}}
.epic{border-top:1px solid var(--border)}.epic:first-of-type{border-top:0}
.epic>summary{display:grid;grid-template-columns:auto minmax(0,1fr) auto 180px;align-items:center;gap:12px;padding:12px 0;min-height:48px}
.epic>summary::before{grid-column:1}.epic-name{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.epic-prog{display:grid;grid-template-columns:1fr 48px;gap:8px;align-items:center}.epic-prog .track{display:block}
.epic-goal{margin:-4px 0 8px 24px}.epic-tasks{list-style:none;margin:0 0 12px 24px;padding:0}
.epic-tasks li{display:flex;align-items:center;gap:10px;padding:6px 0;font-size:14px}.epic-tasks li i{width:8px;height:8px;border-radius:50%;background:var(--tone);flex:none}
.epic-tasks li.closed>.grow,.epic-tasks li.closed>details>summary>.grow{color:var(--fg-muted)}
.epic-tasks li.has-sub{display:block;padding:0}.epic-tasks li.has-sub>details>summary{display:flex;align-items:center;gap:10px;padding:6px 0;list-style:none;cursor:pointer;min-height:32px}
.epic-tasks li.has-sub>details>summary::before{display:none}.epic-tasks li.has-sub>details>summary>.grow{font-weight:500}
.epic-tasks li.has-sub>details>summary::after{content:"›";color:var(--fg-muted);transition:transform var(--fast) var(--ease)}.epic-tasks li.has-sub>details[open]>summary::after{transform:rotate(90deg)}
.epic-tasks .st{min-width:76px;text-align:right}
.subtasks{list-style:none;margin:0 0 6px 18px;padding:0 0 0 12px;border-left:1px solid var(--border)}.subtasks li{font-size:13px;padding:4px 0}
.epic-tasks li i,.subtasks li i{background:var(--tone)}
@media (max-width:640px){.epic>summary{grid-template-columns:auto minmax(0,1fr) auto}.epic-prog{grid-column:2/-1}}main [hidden]{display:none!important}
.plist{padding:8px 0 0}.plist .card-head{padding:12px 20px 4px;margin:0}
.prows{list-style:none;margin:0;padding:0}
.prow{position:relative;display:grid;grid-template-columns:minmax(180px,1.4fr) minmax(170px,1fr) minmax(160px,1fr) minmax(150px,1fr) minmax(110px,.8fr) auto;gap:16px;align-items:center;padding:14px 20px;border-top:1px solid var(--border)}
.prow:hover{background:var(--surface-muted)}.prow>div{min-width:0}
.stretch{font-weight:600;font-size:15px;text-decoration:none}.stretch::after{content:"";position:absolute;inset:0}
.pr-name{display:flex;flex-direction:column;gap:2px}.pr-session{display:flex;align-items:center;gap:8px}
.pr-progress{display:grid;grid-template-columns:1fr 44px;gap:4px 8px;align-items:center}.pr-progress .meta{grid-column:1/-1}
.pr-counts{display:flex;flex-wrap:wrap;gap:4px 12px}.mini{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--fg-muted);white-space:nowrap}
.mini i{width:8px;height:8px;border-radius:50%;background:var(--tone)}.mini b{color:var(--fg)}
.warn{color:var(--warning)}.pr-actions{position:relative;z-index:1;justify-self:end}
@media (max-width:1100px){.prow{grid-template-columns:1fr 1fr auto;grid-template-areas:"n s a" "p c r"}.pr-name{grid-area:n}.pr-session{grid-area:s}.pr-actions{grid-area:a}.pr-progress{grid-area:p}.pr-counts{grid-area:c}.pr-repo{grid-area:r}}
@media (max-width:640px){.crumbs li{display:none}.crumbs li:nth-last-child(2){display:flex}.crumbs li:nth-last-child(2) .sep{display:none}.crumbs li:nth-last-child(2) a{color:var(--fg)}.crumbs li:nth-last-child(2) a::before{content:"‹ Back to "}.prow{grid-template-columns:1fr auto;grid-template-areas:"n a" "s s" "p p" "c c" "r r";gap:8px}}
.rows li.dep{display:block}.dep a{font-weight:500;text-decoration:none}.dep a:hover{text-decoration:underline}.dep-meta{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:6px}.dep-meta .meta{min-width:0}
.ellipsis{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.strong{font-weight:600}
.pcard{display:grid;grid-row:span 5;grid-template-rows:subgrid;row-gap:0;background:var(--surface);border:1px solid var(--border);border-radius:var(--r-lg);min-width:0}
.pcard>*{padding:20px}.pcard>*+*{border-top:1px solid var(--border)}
.pc-head{display:flex;align-items:flex-start;gap:12px}.pc-title{flex:1;min-width:0}.pc-title h2{font-size:18px}.pc-title a{text-decoration:none}.pc-title a:hover{text-decoration:underline}.pc-title p{margin:2px 0 0}
.pc-hero{display:grid;grid-template-columns:112px minmax(0,1fr);gap:24px;align-items:center;min-height:152px}
.pc-stats .meter{grid-template-columns:80px 1fr 64px;margin:16px 0 0}
.pc-block h3{margin:0 0 10px;font-size:13px;font-weight:500;color:var(--fg-muted)}

.pc-session{display:flex;align-items:center;gap:12px}.pc-session .grow{min-width:0}
.clamp{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin:10px 0 0}
.pc-foot{display:flex;align-items:center;justify-content:space-between;gap:12px}.pc-foot .meta{min-width:0}.branch{font-family:ui-monospace,Menlo,monospace}
.btn.primary{text-decoration:none;display:inline-flex;align-items:center}.btn.primary:hover{opacity:.85;background:var(--accent)}
.donut{position:relative;width:var(--s);height:var(--s)}.donut svg{width:100%;height:100%;display:block}
.d-track{fill:none;stroke:var(--surface-muted);stroke-width:12}.d-seg{fill:none;stroke:var(--tone);stroke-width:12}
.donut span{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1}
.donut b{font-size:28px;font-weight:700}.donut b small{font-size:14px;margin-left:1px}.donut span>small{margin-top:4px;font-size:13px;color:var(--fg-muted)}
.empty-donut b{color:var(--fg-muted)}
.sbar{display:flex;gap:2px;height:12px;border-radius:var(--pill);overflow:hidden;background:var(--surface-muted)}.sbar i{background:var(--tone);min-width:4px}
.sbar-legend{list-style:none;margin:10px 0 0;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 16px}
.sbar-legend li{display:flex;align-items:center;gap:8px;font-size:13px}.sbar-legend i{width:8px;height:8px;border-radius:50%;background:var(--tone)}.sbar-legend b{margin-left:auto}
.timeline{list-style:none;margin:0;padding:0}.timeline li{position:relative;display:grid;grid-template-columns:12px 96px 160px minmax(0,1fr);gap:12px;align-items:center;padding:10px 0}
.timeline li+li{border-top:1px solid var(--border)}.timeline i{width:10px;height:10px;border-radius:50%;background:var(--tone)}.timeline .t{text-align:left}
@media (max-width:1100px){.layout{grid-template-columns:1fr}}
@media (max-width:768px){.pc-hero{grid-template-columns:88px 1fr;gap:16px}.donut{--s:88px!important}.timeline li{grid-template-columns:12px 80px minmax(0,1fr)}.timeline li .grow{grid-column:2/-1}.pcard>*{padding:16px}.page-head>div:first-child{flex-basis:100%}.card-head{flex-wrap:wrap}.card-head .meta{margin-left:0}.topbar-in,.page{padding:0 16px}.page{padding-top:16px}.stamp{display:none}
.projects{grid-template-columns:1fr;gap:16px}.kpis{grid-template-columns:repeat(2,1fr)}.kpi:nth-child(3){border-left:0}.kpi:nth-child(n+3){border-top:1px solid var(--border)}
.meter{grid-template-columns:1fr 64px}.meter span{grid-column:1/-1}.card{padding:16px}.page>*+*,.stack>*+*{margin-top:16px}
.toolbar .field{flex:1 1 100%}dl.facts{grid-template-columns:1fr;gap:4px}dl.facts dd{margin-bottom:8px}
.page-head .actions{margin-left:0}.hide-sm{display:none}}`;

const SCRIPT = `
document.addEventListener("click",e=>{const b=e.target.closest("[data-cmd]");if(!b)return;navigator.clipboard.writeText(b.dataset.cmd);b.textContent="Copied ✓";setTimeout(()=>b.textContent=b.dataset.label,1500)});

// Long lists show the first items and a "Show all" toggle; list cards can be collapsed (state kept per card title).
const LIMIT=5,closed=new Set(JSON.parse(localStorage.getItem("collapsed-cards")||"[]"));
document.querySelectorAll("main section.card").forEach(card=>{
  const head=card.querySelector(":scope>.card-head"),list=card.querySelector(":scope>ul.rows,:scope>ul.sessions");
  if(!head||!list)return;
  const items=[...list.children];
  if(items.length>LIMIT+1){
    items.slice(LIMIT).forEach(li=>li.hidden=true);
    const more=document.createElement("button");more.type="button";more.className="btn sm more-btn";
    const label=()=>more.textContent=more.dataset.open?"Show fewer":"Show all "+items.length;
    more.onclick=()=>{more.dataset.open=more.dataset.open?"":"1";items.slice(LIMIT).forEach(li=>li.hidden=!more.dataset.open);label()};
    label();list.after(more);
  }
  if(!head.querySelector(".meta")){const n=document.createElement("span");n.className="meta num";n.textContent=items.length;head.append(n)}
  const key=head.querySelector("h2")?.textContent.trim();if(!key)return;
  const btn=document.createElement("button");btn.type="button";btn.className="collapse";
  const set=(c)=>{card.classList.toggle("collapsed",c);btn.setAttribute("aria-expanded",String(!c));btn.setAttribute("aria-label",(c?"Expand ":"Collapse ")+key)};
  btn.innerHTML='<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>';
  btn.onclick=()=>{const c=!card.classList.contains("collapsed");set(c);c?closed.add(key):closed.delete(key);localStorage.setItem("collapsed-cards",JSON.stringify([...closed]))};
  head.append(btn);set(closed.has(key));
});
if(location.search.includes("fresh"))history.replaceState(null,"",location.pathname);
document.querySelector(".refresh")?.addEventListener("click",e=>e.currentTarget.setAttribute("aria-busy","true"));
const tbl=document.querySelector("#tasks");if(tbl){
  const q=document.querySelector("#q"),area=document.querySelector("#area"),shown=document.querySelector("#shown");
  const off=new Set(JSON.parse(localStorage.getItem("hidden-status")||'["done","out"]'));
  const chips=document.querySelectorAll("[data-status]");
  const apply=()=>{const s=q.value.trim().toLowerCase(),a=area.value;let n=0;
    tbl.querySelectorAll("tbody tr").forEach(r=>{const ok=!off.has(r.dataset.s)&&(!a||r.dataset.a===a)&&(!s||r.textContent.toLowerCase().includes(s));r.hidden=!ok;n+=ok});
    chips.forEach(c=>c.setAttribute("aria-pressed",!off.has(c.dataset.status)));
    shown.textContent=n;document.querySelector("#none").hidden=n>0;localStorage.setItem("hidden-status",JSON.stringify([...off]))};
  chips.forEach(c=>c.onclick=()=>{off.has(c.dataset.status)?off.delete(c.dataset.status):off.add(c.dataset.status);apply()});
  q.oninput=apply;area.onchange=apply;apply();}`;

function page(title, body, { crumbs = [], refresh = 60 } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ""}
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<title>${esc(title)} · AI Projects</title><link rel="preload" href="/assets/fonts/Geist-Variable.woff2" as="font" type="font/woff2" crossorigin><style>${CSS}</style></head>
<body><a class="skip" href="#main">Skip to content</a>
<header class="topbar"><div class="topbar-in"><a class="brand" href="/">AI Projects</a>
${crumbs.length > 1 ? `<nav class="crumbs" aria-label="Breadcrumb"><ol>${crumbs.map(([h, t], i) => i === crumbs.length - 1
  ? `<li><span aria-current="page">${esc(t)}</span></li>`
  : `<li><a href="${h}">${esc(t)}</a><svg class="sep" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg></li>`).join("")}</ol></nav>` : ""}
<span class="stamp">Updated ${new Date(DATA_AT).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
<a class="btn sm refresh" href="?fresh=1" title="Reload the data now" aria-label="Refresh data"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3"/></svg>Refresh</a></div></header>
<main id="main" class="page">${body}</main><script>${SCRIPT}</script></body></html>`;
}

// Donut with the done share of live tasks; a dash when the project declares no tasks.
function donut(counts, size = 112) {
  const live = ORDER.filter((s) => s !== "out").reduce((n, s) => n + (counts[s] || 0), 0);
  const r = 44, c = 2 * Math.PI * r;
  if (!live) return `<div class="donut empty-donut" style="--s:${size}px"><svg viewBox="0 0 112 112" aria-hidden="true"><circle cx="56" cy="56" r="${r}" class="d-track"/></svg><span><b>—</b><small>no tasks</small></span></div>`;
  let off = 0;
  const segs = ["done", "doing", "blocked", "todo"].map((s) => {
    const len = c * (counts[s] || 0) / live;
    const seg = len ? `<circle cx="56" cy="56" r="${r}" class="d-seg" data-tone="${TASK[s][1]}" stroke-dasharray="${len.toFixed(2)} ${(c - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}"/>` : "";
    off += len;
    return seg;
  }).join("");
  const done = 100 * (counts.done || 0) / live;
  return `<div class="donut" style="--s:${size}px"><svg viewBox="0 0 112 112" role="img" aria-label="${pct(done)} of tasks done">
    <circle cx="56" cy="56" r="${r}" class="d-track"/><g transform="rotate(-90 56 56)">${segs}</g></svg>
    <span><b class="num">${Math.floor(done)}<small>%</small></b><small>done</small></span></div>`;
}

function statusBar(counts) {
  const keys = ["done", "doing", "blocked", "todo"].filter((s) => counts[s]);
  const total = keys.reduce((n, s) => n + counts[s], 0);
  if (!total) return "";
  return `<div class="sbar" role="img" aria-label="${keys.map((s) => `${TASK[s][0]} ${counts[s]}`).join(", ")}">${keys.map((s) => `<i data-tone="${TASK[s][1]}" style="flex:${counts[s]}"></i>`).join("")}</div>
  <ul class="sbar-legend">${["doing", "blocked", "todo", "done"].filter((s) => counts[s]).map((s) => `<li data-tone="${TASK[s][1]}"><i></i>${TASK[s][0]}<b class="num">${counts[s]}</b></li>`).join("")}</ul>`;
}

function renderHome(projects) {
  const all = projects.flatMap((p) => p.sessions.map((s) => ({ p, s }))).sort((a, b) => b.s.updated - a.s.updated);
  const alerts = all.filter(({ s }) => s.state === "waiting");
  const sum = (k) => projects.reduce((n, p) => n + (p.taskCounts[k] || 0), 0);
  const working = all.filter(({ s }) => s.state === "working").length;

  const live = (c) => ["done", "doing", "blocked", "todo"].reduce((n, k) => n + (c[k] || 0), 0);
  const rank = { waiting: 0, working: 1, closed: 2 };
  const sorted = [...projects].sort((x, y) => {
    const a = x.sessions[0], b = y.sessions[0];
    return (rank[a?.state] ?? 3) - (rank[b?.state] ?? 3) || (b?.updated || 0) - (a?.updated || 0);
  });
  const row = (p) => {
    const s = p.sessions[0];
    const c = p.taskCounts, n = live(c);
    const done = n ? 100 * (c.done || 0) / n : null;
    const parity = p.progress.find((x) => x.label === "Parity");
    const where = p.repos.length ? `${p.repos.length} repos` : p.git ? p.git.branch : p.exists ? "no git" : "folder not found";
    const dirty = p.repos.length ? p.repos.filter((r) => r.dirty).length : p.git?.dirty || 0;
    return `<li class="prow">
      <div class="pr-name"><a class="stretch" href="/p/${enc(p.name)}">${esc(p.name)}</a>
        <span class="meta ellipsis" title="${esc(p.status)}">${esc(p.status)}</span>${p.lint ? `<span class="meta warn">${p.lint} note format ${p.lint === 1 ? "issue" : "issues"}</span>` : ""}</div>
      <div class="pr-session">${s ? `${sessionBadge(s.state)}<span class="meta ellipsis">${esc(s.tool)} · ${ago(s.updated)}</span>` : badge(["No session", "muted"])}</div>
      <div class="pr-progress">${done === null ? `<span class="meta">No tasks tracked</span>` : `<div class="track"><i style="width:${done}%"></i></div><b class="num">${Math.floor(done)}%</b>`}
        ${parity ? `<span class="meta num">parity ${pct(parity.pct)}</span>` : ""}</div>
      <div class="pr-counts">${p.epics.length ? `<span class="mini" data-tone="info"><b class="num">${p.epics.filter((e) => e.status !== "done" && e.status !== "out").length}</b> active epics</span>` : ""}${n ? ["doing", "blocked", "todo"].filter((k) => c[k]).map((k) => `<span class="mini" data-tone="${TASK[k][1]}" title="${TASK[k][0]}"><i></i><b class="num">${c[k]}</b> ${TASK[k][0].toLowerCase()}</span>`).join("") : ""}</div>
      <div class="pr-repo meta">${esc(where)}${dirty ? ` · <span class="warn">${dirty} uncommitted</span>` : ""}</div>
      <div class="pr-actions">${s ? copyBtn(s.resume, "Resume").replace('class="btn"', 'class="btn sm"') : ""}</div>
    </li>`;
  };

  return page("Projects", `
    <div class="page-head"><div><h1>Projects</h1><p>What you have in progress and how to resume it.</p></div></div>
    <section class="kpis" aria-label="Summary">
      <div class="kpi"><span class="meta">Projects</span><b>${projects.length}</b><span class="meta">registered in memory</span></div>
      <div class="kpi"><span class="meta">Sessions working</span><b>${working}</b><span class="meta">${alerts.length ? `${alerts.length} waiting for you` : "none waiting for you"}</span></div>
      <div class="kpi"><span class="meta">Tasks in progress</span><b>${sum("doing")}</b><span class="meta">${sum("todo")} to do</span></div>
      <div class="kpi"><span class="meta">Blocked</span><b>${sum("blocked")}</b><span class="meta">need a decision</span></div>
    </section>
    ${alerts.length ? `<section class="card alert"><div class="card-head"><h2>Waiting for you</h2></div><ul class="rows">${alerts.map(({ p, s }) => `<li><a href="/p/${enc(p.name)}">${esc(p.name)}</a><span class="grow">«${esc(s.title)}»</span><span class="meta">stopped ${ago(s.updated)}</span></li>`).join("")}</ul></section>` : ""}
    <section class="card plist"><div class="card-head"><h2>Projects</h2><span class="meta">${projects.length} · active first</span></div>
      ${sorted.length ? `<ul class="prows">${sorted.map(row).join("")}</ul>` : `<p class="empty">No projects in memory/index.md.</p>`}</section>
    <section class="card"><div class="card-head"><h2>Recent activity</h2></div>
      ${all.length ? `<ol class="timeline">${all.slice(0, 8).map(({ p, s }) => `<li data-tone="${SESSION[s.state][1]}"><i></i><span class="meta num t">${ago(s.updated)}</span><a href="/p/${enc(p.name)}">${esc(p.name)}</a><span class="grow muted ellipsis">${esc(s.tool)} · ${esc(s.title)}</span></li>`).join("")}</ol>` : `<p class="empty">No activity.</p>`}
    </section>`, { crumbs: [["/", "Projects"]] });
}

const taskLine = (t) => `<i></i><span class="grow">${esc(t.title)}</span>${t.subtasks?.length ? `<span class="meta num">${t.subtasks.filter((x) => x.status === "done").length}/${t.subtasks.filter((x) => x.status !== "out").length}</span>` : ""}<span class="meta st">${TASK[t.status][0]}</span>`;
const closedCls = (t) => (t.status === "done" || t.status === "out" ? " closed" : "");
const taskItem = (t) => t.subtasks?.length
  ? `<li class="has-sub${closedCls(t)}" data-tone="${TASK[t.status][1]}"><details${t.status === "doing" || t.status === "blocked" ? " open" : ""}><summary>${taskLine(t)}</summary>
      <ul class="subtasks">${t.subtasks.map((x) => `<li class="${closedCls(x)}" data-tone="${TASK[x.status][1]}">${taskLine(x)}</li>`).join("")}</ul></details></li>`
  : `<li class="${closedCls(t)}" data-tone="${TASK[t.status][1]}">${taskLine(t)}</li>`;

// One list of work items: plain tasks and epics side by side; epics carry an "Epic" tag and expand to their tasks.
function epicsCard(list, loose = []) {
  if (!list.length && !loose.length) return "";
  const order = ["doing", "blocked", "todo", "done", "out"];
  const isOpen = (st) => st !== "done" && st !== "out";
  const prog = (items) => {
    const live = items.filter((t) => t.status !== "out").length, done = items.filter((t) => t.status === "done").length;
    return live ? `<span class="track"><i style="width:${100 * done / live}%"></i></span><span class="meta num">${done}/${live}</span>` : "";
  };
  const row = (w) => `<details class="work-item${isOpen(w.status) ? "" : " closed"}"${w.kind === "epic" && isOpen(w.status) || w.status === "doing" || w.status === "blocked" ? " open" : ""}>
      <summary><span class="work-name">${w.kind === "epic" ? `<span class="tag epic-tag">Epic</span>` : ""}<span class="ellipsis">${esc(w.title)}</span></span>
        ${taskBadge(w.status)}<span class="epic-prog">${prog(w.children)}</span></summary>
      ${w.goal ? `<p class="meta epic-goal">${esc(w.goal)}</p>` : ""}
      ${w.children.length ? `<ul class="${w.kind === "epic" ? "epic-tasks" : "subtasks"}">${w.kind === "epic" ? w.children.map(taskItem).join("") : w.children.map((x) => `<li class="${closedCls(x)}" data-tone="${TASK[x.status][1]}">${taskLine(x)}</li>`).join("")}</ul>` : ""}
    </details>`;
  const plain = (t) => `<div class="work-item plain${isOpen(t.status) ? "" : " closed"}"><span class="work-name"><span class="ellipsis">${esc(t.title)}</span></span>${taskBadge(t.status)}<span class="epic-prog"></span></div>`;
  const items = [
    ...list.map((e) => ({ kind: "epic", title: e.name, status: e.status, goal: e.goal, children: e.tasks })),
    ...loose.map((t) => ({ kind: "task", title: t.title, status: t.status, children: t.subtasks || [] })),
  ].sort((x, y) => order.indexOf(x.status) - order.indexOf(y.status) || (x.kind === "epic" ? -1 : 1));
  const open = items.filter((w) => isOpen(w.status)).length;
  return `<section class="card"><div class="card-head"><h2>Work</h2><span class="meta">${open} open${list.length ? ` · ${list.length} ${list.length === 1 ? "epic" : "epics"}` : ""}</span></div>
    <div class="work">${items.map((w) => w.children.length || w.goal ? row(w) : plain(w)).join("")}</div></section>`;
}

function renderProject(d) {
  const counts = countBy(d.tasks, "status");
  const areas = [...new Set(d.tasks.map((t) => t.area))].sort();
  const sorted = [...d.tasks].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.id.localeCompare(b.id));
  const live = d.tasks.filter((t) => t.status !== "out").length;
  const kpis = d.tasks.length ? `<section class="kpis" aria-label="Summary">
    <div class="kpi"><span class="meta">Tasks done</span><b>${counts.done || 0}<small> / ${live}</small></b><span class="meta">${pct(100 * (counts.done || 0) / (live || 1))}</span></div>
    <div class="kpi"><span class="meta">Parity</span><b>${d.progress[1] ? pct(d.progress[1].pct) : "—"}</b><span class="meta">matching routes</span></div>
    <div class="kpi"><span class="meta">In progress</span><b>${counts.doing || 0}</b><span class="meta">${counts.todo || 0} to do</span></div>
    <div class="kpi"><span class="meta">Blocked</span><b>${counts.blocked || 0}</b><span class="meta">need a decision</span></div>
  </section>` : "";

  const table = d.tasks.length ? `<section class="card tasks">
    <div class="card-head"><h2>Tasks</h2><span class="meta"><span id="shown" class="num">${d.tasks.length}</span> of ${d.tasks.length}</span></div>
    <div class="chips" role="group" aria-label="Visible statuses">${ORDER.filter((s) => counts[s]).map((s) => `<button type="button" class="chip" data-status="${s}" data-tone="${TASK[s][1]}" aria-pressed="true"><i></i>${TASK[s][0]} <b>${counts[s]}</b></button>`).join("")}</div>
    <div class="toolbar"><input id="q" class="field" type="search" placeholder="Search by id or title" aria-label="Search tasks" style="flex:1 1 280px">
      <select id="area" class="field" aria-label="Area"><option value="">All areas</option>${areas.map((a) => `<option>${esc(a)}</option>`).join("")}</select></div>
    <div class="frame"><table id="tasks"><thead><tr><th>Task</th><th>Status</th><th class="hide-sm">Depends on</th></tr></thead><tbody>
    ${sorted.map((t) => `<tr data-s="${esc(t.status)}" data-a="${esc(t.area)}">
      <td><a class="row-link" href="/p/${enc(d.name)}/t/${enc(t.id)}">${esc(t.title)}</a><div class="meta id">${esc(t.id)}</div>${t.why ? `<div class="why"><b>Why blocked:</b> ${esc(t.why)}</div>` : ""}</td>
      <td>${taskBadge(t.status)}</td><td class="hide-sm meta">${t.depends.length ? t.depends.map(esc).join(", ") : "—"}</td></tr>`).join("")}
    </tbody></table><p id="none" class="empty" style="padding:16px" hidden>No tasks match the filters.</p></div>
  </section>` : `<section class="card"><h2>Tasks</h2><p class="empty">This project declares no tasks. Add <code>- **Tasks:** path/*.yaml</code> to its note.</p></section>`;

  return page(d.name, `
    <div class="page-head"><div><h1>${esc(d.name)}</h1>
      <p>${esc(d.status)} · ${esc(d.dir.replace(os.homedir(), "~"))}${d.git ? ` · branch ${esc(d.git.branch)} · ${d.git.dirty ? `${d.git.dirty} uncommitted changes` : "no pending changes"}` : ""}</p></div>
      ${d.sessions[0] ? `<div class="actions">${copyBtn(d.sessions[0].resume, "Resume last session")}</div>` : ""}</div>
    <div class="stack">${d.lint.length ? `<section class="card alert"><div class="card-head"><h2>Note format issues</h2><span class="meta">memory/projects/${esc(d.name)}.md</span></div>
      <p class="meta">The dashboard may miss tasks until these are fixed. Ask the agent to fix the note, or run <code>node scripts/lint-notes.mjs</code>.</p>
      <ul class="rows">${d.lint.map((w) => `<li>${w.line ? `<span class="meta num">line ${w.line}</span>` : ""}<span class="grow">${esc(w.msg)}</span></li>`).join("")}</ul></section>` : ""}${kpis}
    <div class="layout"><div class="stack">
      ${d.history.length || d.progress.length ? `<section class="card"><div class="card-head"><h2>Progress</h2>${d.report ? `<span class="meta">${esc(d.report.file)}</span>` : ""}</div>${d.history.length ? chart(d.history) : d.progress.map(meter).join("")}</section>` : ""}
      ${epicsCard(d.epics, d.loose)}
      ${d.tasks.length || (!d.epics.length && !d.loose.length) ? table : ""}
      ${d.report ? `<section class="card"><details><summary>Full report</summary><div class="prose">${md(d.report.text)}</div></details></section>` : ""}
    </div><aside class="stack">
      <section class="card"><div class="card-head"><h2>Sessions</h2></div>${d.sessions.length ? `<ul class="sessions">${d.sessions.map(sessionRow).join("")}</ul>` : `<p class="empty">No sessions recorded.</p>`}</section>
      ${d.repos.length ? `<section class="card"><div class="card-head"><h2>Repositories</h2><span class="meta num">${d.repos.length}</span></div><ul class="rows">${d.repos.map((r) => `<li class="dep"><div class="dep-meta"><span class="strong">${esc(r.name)}</span>${r.branch === undefined ? badge([r.exists ? "No git" : "Missing", "muted"]) : r.dirty ? badge([`${r.dirty} ${r.dirty === 1 ? "change" : "changes"}`, "warning"]) : badge(["Clean", "success"])}</div>${r.branch !== undefined ? `<div class="dep-meta"><span class="meta ellipsis branch">${esc(r.branch)}</span><span class="meta num">${r.last ? ago(r.last.time) : "—"}</span></div>` : ""}</li>`).join("")}</ul></section>` : ""}
      <section class="card"><div class="card-head"><h2>Latest commits</h2></div>${commitRows(d.commits)}</section>
      <section class="card"><details><summary>Project note</summary><div class="prose">${md(d.note)}</div></details></section>
    </aside></div></div>`, { crumbs: [["/", "Projects"], [`/p/${enc(d.name)}`, d.name]] });
}

function renderTask(p, t) {
  const SKIP = new Set(["id", "title", "status", "area", "file", "depends", "dependents", "branches", "commits", "inReport", "project", "notes", "ports", "outputs", "paths", "fixtures", "acceptance"]);
  const link = (x) => `<li class="dep"><a href="/p/${enc(p.name)}/t/${enc(x.id)}">${esc(x.title || x.id)}</a><div class="dep-meta"><span class="meta ellipsis">${esc(x.id)}</span>${taskBadge(x.status)}</div></li>`;
  const extra = Object.entries(t).filter(([k, v]) => !SKIP.has(k) && v != null && !(Array.isArray(v) && !v.length));
  const tags = (xs) => `<div class="tags">${xs.map((x) => `<code>${esc(x)}</code>`).join("")}</div>`;
  return page(t.id, `
    <div class="page-head"><div><h1>${esc(t.title)}</h1><p>${esc(t.id)} · area ${esc(t.area)} · ${esc(t.file)}</p></div>
      <div class="actions">${taskBadge(t.status)}</div></div>
    <div class="layout"><div class="stack">
      ${t.why ? `<section class="card alert-danger"><div class="card-head"><h2>Why it is blocked</h2></div><p class="why-big">${esc(t.why)}</p></section>` : ""}
      <section class="card"><div class="card-head"><h2>Definition</h2></div><dl class="facts">
        ${t.acceptance ? `<dt>Acceptance</dt><dd><code>${esc(t.acceptance)}</code><div style="margin-top:8px">${copyBtn(`cd ${p.dir} && ${t.acceptance}`)}</div></dd>` : ""}
        ${t.fixtures?.length ? `<dt>Fixtures</dt><dd>${tags(t.fixtures)}</dd>` : ""}
        ${t.paths?.length ? `<dt>May touch</dt><dd>${tags(t.paths)}</dd>` : ""}
        ${extra.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${typeof v === "object" ? `<pre>${esc(YAML.stringify(v))}</pre>` : esc(v)}</dd>`).join("")}
        ${t.notes ? `<dt>Notes</dt><dd class="prose"><p>${esc(t.notes)}</p></dd>` : ""}
      </dl></section>
      ${t.ports?.length ? `<section class="card"><div class="card-head"><h2>What it ports from bash</h2></div><div class="frame"><table><thead><tr><th>File</th><th class="num">Lines</th><th>What</th></tr></thead><tbody>${t.ports.map((x) => `<tr><td><code>${esc(x.file)}</code></td><td class="num">${esc(x.lines)}</td><td>${esc(x.what)}</td></tr>`).join("")}</tbody></table></div></section>` : ""}
      ${t.outputs?.length ? `<section class="card"><details><summary>Outputs produced (${t.outputs.length})</summary><ul class="rows">${t.outputs.map((x) => `<li><code>${esc(x)}</code></li>`).join("")}</ul></details></section>` : ""}
      <section class="card"><div class="card-head"><h2>Commits mentioning it</h2><span class="meta num">${t.commits.length}</span></div>${commitRows(t.commits)}</section>
      ${t.inReport.length ? `<section class="card"><div class="card-head"><h2>In the progress report</h2></div><div class="prose">${md(t.inReport.join("\n"))}</div></section>` : ""}
    </div><aside class="stack">
      <section class="card"><div class="card-head"><h2>Depends on</h2></div>${t.depends.length ? `<ul class="rows">${t.depends.map(link).join("")}</ul>` : `<p class="empty">Does not depend on any task.</p>`}</section>
      <section class="card"><div class="card-head"><h2>Needed by</h2></div>${t.dependents.length ? `<ul class="rows">${t.dependents.map(link).join("")}</ul>` : `<p class="empty">No task depends on this one.</p>`}</section>
      <section class="card"><div class="card-head"><h2>Branches</h2></div>${t.branches.length ? `<ul class="rows">${t.branches.map((b) => `<li><code>${esc(b)}</code></li>`).join("")}</ul>` : `<p class="empty">No branches with this id.</p>`}</section>
    </aside></div>`, { crumbs: [["/", "Projects"], [`/p/${enc(p.name)}`, p.name], [`/p/${enc(p.name)}/t/${enc(t.id)}`, t.id]], refresh: 0 });
}

// ---------- server ----------

const ASSETS = path.join(ROOT, "assets");
const TYPES = { ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };

http.createServer((req, res) => {
  const send = (code, type, body, extra = {}) => { res.writeHead(code, { "content-type": type, ...extra }); res.end(body); };
  const html = (body) => send(200, "text/html; charset=utf-8", body);
  const json = (data) => send(200, "application/json", JSON.stringify(data));
  const notFound = () => send(404, "text/html; charset=utf-8", page("Not found", `<div class="page-head"><div><h1>Not found</h1><p>That page does not exist. <a href="/">Back to projects</a>.</p></div></div>`, { refresh: 0 }));
  try {
    const url = new URL(req.url, "http://x");
    if (url.pathname.startsWith("/assets/")) {
      const f = path.join(ASSETS, path.normalize(url.pathname.slice(8)).replace(/^(\.\.[/\\])+/, ""));
      if (!f.startsWith(ASSETS) || !fs.existsSync(f)) return notFound();
      return send(200, TYPES[path.extname(f)] || "application/octet-stream", fs.readFileSync(f), { "cache-control": "max-age=86400" });
    }
    const fresh = url.searchParams.has("fresh");
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const api = parts[0] === "api";
    if (api) parts.shift();
    if (!parts.length) {
      const data = cached("home", () => readIndex().map(summary), fresh);
      return api ? json(data) : html(renderHome(data));
    }
    if (parts[0] !== "p" || !parts[1]) return notFound();
    const p = findProject(parts[1]);
    if (!p) return notFound();
    if (parts.length === 2) { const d = cached(`p:${p.name}`, () => withCommits(detail(p)), fresh); return api ? json(d) : html(renderProject(d)); }
    if (parts[2] === "t" && parts[3]) {
      const t = cached(`t:${p.name}:${parts[3]}`, () => taskDetail(p, parts[3]), fresh);
      if (!t) return notFound();
      return api ? json(t) : html(renderTask(p, t));
    }
    return notFound();
  } catch (e) {
    send(500, "text/plain; charset=utf-8", String(e.stack || e));
  }
}).listen(PORT, "127.0.0.1", () => {
  setImmediate(() => cached("home", () => readIndex().map(summary)));
  setInterval(() => cached("home", () => readIndex().map(summary)), 60_000);
  console.log(`Dashboard at http://localhost:${PORT}`);
});
