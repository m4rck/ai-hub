#!/usr/bin/env node
// Panel web de solo lectura con los proyectos de memory/index.md.
// Uso: node scripts/dashboard.mjs [puerto]   (por defecto 4747, solo localhost)
//
// Rutas:  /                     resumen de proyectos
//         /p/<proyecto>         detalle: progreso, tendencia, tareas, nota, informe, sesiones, commits
//         /p/<proyecto>/t/<id>  detalle de una tarea
//         /api, /api/p/<proyecto>, /api/p/<proyecto>/t/<id>   lo mismo en JSON
//
// Fuentes por proyecto (líneas de su nota en memory/projects/<nombre>.md):
//   - **Progreso:** <ruta relativa a STATUS.md>   (tablas "| Total" y status-history.csv al lado)
//   - **Tareas:** <glob relativo, p. ej. docs/backlog/*.yaml>   (listas YAML con id, title, status)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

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

// ---------- memoria ----------

function readIndex() {
  const text = fs.readFileSync(path.join(MEMORY, "index.md"), "utf8");
  return text.split("\n")
    .filter((l) => /^\|/.test(l) && !/^\|\s*(Proyecto|-)/.test(l))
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

// ---------- sesiones ----------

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

function opencodeSessions(dir, n = 2) {
  const out = run("opencode", ["session", "list", "--format", "json", "-n", String(n)], dir);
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
    try { list = JSON.parse(run("opencode", ["session", "list", "--format", "json", "-n", "50"], home(dir)) || "[]"); } catch {}
    const s = list.find((x) => x.id === id);
    if (s) out.push({ tool: "OpenCode", id, title: s.title, updated: s.updated,
      state: Date.now() - s.updated < WORKING_MS ? "working" : "closed", last: "", resume: `cd ${dir} && opencode -s ${id}` });
  }
  return out;
}

function sessionsFor(p, note, local = 2) {
  const copilot = [...note.matchAll(/copilot --resume ([0-9a-f-]{20,})/g)].map((m) => copilotSession(m[1])).filter(Boolean);
  const noted = opencodeNoted(note);
  const own = fs.existsSync(p.dir) ? opencodeSessions(p.dir, local).filter((s) => !noted.some((n) => n.id === s.id)) : [];
  return [...copilot, ...noted, ...own].sort((a, b) => b.updated - a.updated);
}

// ---------- progreso y tareas ----------

function statusFile(p, note) {
  const rel = noteField(note, "Progreso") || "docs/progress/STATUS.md";
  const f = path.join(p.dir, rel);
  return fs.existsSync(f) ? f : "";
}

function progress(file) {
  if (!file) return [];
  const rows = fs.readFileSync(file, "utf8").split("\n").filter((l) => /^\| Total /.test(l));
  const pct = (l) => Number((l.match(/([\d.]+)%\s*\|\s*$/) || [])[1]);
  const out = [];
  if (rows[0]) { const c = rows[0].split("|").map((x) => x.trim()); out.push({ label: `Tareas (${c[5]}/${Number(c[7]) - Number(c[6])})`, pct: pct(rows[0]) }); }
  if (rows[1]) out.push({ label: "Paridad", pct: pct(rows[1]) });
  return out;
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
  const pattern = noteField(note, "Tareas");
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

function gitInfo(dir) {
  if (!fs.existsSync(path.join(dir, ".git"))) return null;
  const branch = run("git", ["branch", "--show-current"], dir);
  const dirty = run("git", ["status", "--porcelain"], dir).split("\n").filter(Boolean).length;
  const worktrees = run("git", ["worktree", "list", "--porcelain"], dir).split("\n").filter((l) => l.startsWith("worktree ")).length - 1;
  return { branch, dirty, worktrees: Math.max(0, worktrees) };
}

function commits(dir, args = [], n = 15) {
  const out = run("git", ["log", `-${n}`, "--format=%h%x1f%ct%x1f%an%x1f%s", ...args], dir);
  return out ? out.split("\n").map((l) => { const [hash, t, author, subject] = l.split("\x1f"); return { hash, time: t * 1000, author, subject }; }) : [];
}

// ---------- modelo ----------

function findProject(name) { return readIndex().find((p) => p.name === name); }

function summary(p) {
  const note = readNote(p.name);
  const exists = fs.existsSync(p.dir);
  const status = exists ? statusFile(p, note) : "";
  const ts = exists ? tasks(p, note) : [];
  return {
    ...p, exists,
    pending: section(note, "Pendiente").slice(0, 3),
    progress: progress(status),
    taskCounts: countBy(ts, "status"),
    git: exists ? gitInfo(p.dir) : null,
    sessions: sessionsFor(p, note),
  };
}

function detail(p) {
  const note = readNote(p.name);
  const exists = fs.existsSync(p.dir);
  const status = exists ? statusFile(p, note) : "";
  const ts = exists ? tasks(p, note) : [];
  return {
    ...p, exists, note,
    progress: progress(status),
    history: history(status),
    report: status ? { file: path.relative(p.dir, status), text: fs.readFileSync(status, "utf8") } : null,
    tasks: ts.map(({ id, title, status, area, depends, file }) => ({ id, title, status, area, depends: depends || [], file })),
    git: exists ? gitInfo(p.dir) : null,
    commits: exists ? commits(p.dir) : [],
    sessions: sessionsFor(p, note, 10),
  };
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

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "ahora" : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} d`; };
const SESSION = { working: ["Trabajando", "#16a34a"], waiting: ["Parada, abierta", "#d97706"], closed: ["Inactiva", "#6b7280"] };
const TASK = { todo: ["Por empezar", "#6b7280"], doing: ["En curso", "#2563eb"], blocked: ["Bloqueada", "#dc2626"], done: ["Hecha", "#16a34a"], out: ["Descartada", "#9ca3af"] };
const ORDER = ["doing", "blocked", "todo", "done", "out"];
const taskLabel = (s) => (TASK[s] || [s, "#6b7280"]);
const pill = (s) => { const [l, c] = taskLabel(s); return `<span class="pill" style="--c:${c}">${esc(l)}</span>`; };
const enc = encodeURIComponent;

// Markdown mínimo: títulos, listas, tablas, bloques de código, enlaces, negrita y código en línea.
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
      const n = Math.min(l.match(/^#+/)[0].length + 1, 6);
      out.push(`<h${n}>${inline(l.replace(/^#+ /, ""))}</h${n}>`);
    } else if (/^\|/.test(l)) {
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(lines[i++]);
      i--;
      const cells = (r) => r.split("|").slice(1, -1).map((c) => c.trim());
      const body = rows.filter((r) => !/^\|[\s:|-]+\|$/.test(r));
      out.push(`<div class="scroll"><table>${body.map((r, k) => `<tr>${cells(r).map((c) => k ? `<td>${inline(c)}</td>` : `<th>${inline(c)}</th>`).join("")}</tr>`).join("")}</table></div>`);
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

function sparkline(hist) {
  if (hist.length < 2) return "";
  const W = 640, H = 140, P = 24;
  const t0 = Date.parse(hist[0].date), t1 = Date.parse(hist.at(-1).date) || t0 + 1;
  const min = Math.max(0, Math.floor(Math.min(...hist.map((h) => Math.min(h.tickets, h.parity))) / 10) * 10);
  const x = (h) => P + (W - 2 * P) * ((Date.parse(h.date) - t0) / (t1 - t0 || 1));
  const y = (v) => H - P - (H - 2 * P) * ((v - min) / (100 - min || 1));
  const line = (k, c) => `<polyline fill="none" stroke="${c}" stroke-width="2" points="${hist.map((h) => `${x(h).toFixed(1)},${y(h[k]).toFixed(1)}`).join(" ")}"/>`;
  const last = hist.at(-1);
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img">
    <line x1="${P}" x2="${W - P}" y1="${y(100)}" y2="${y(100)}" stroke="#e5e7eb"/><text x="2" y="${y(100) + 4}">100</text>
    <line x1="${P}" x2="${W - P}" y1="${y(min)}" y2="${y(min)}" stroke="#e5e7eb"/><text x="2" y="${y(min) + 4}">${min}</text>
    ${line("tickets", "#2563eb")}${line("parity", "#16a34a")}
    <text x="${P}" y="${H - 4}">${esc(hist[0].date.slice(0, 10))}</text>
    <text x="${W - P}" y="${H - 4}" text-anchor="end">${esc(last.date.slice(0, 16).replace("T", " "))}</text>
  </svg>
  <div class="legend"><span style="--c:#2563eb">Tareas ${last.tickets.toFixed(1)}%</span><span style="--c:#16a34a">Paridad ${last.parity.toFixed(1)}%</span><span class="muted">${hist.length} mediciones</span></div>`;
}

const bars = (list) => list.map((b) => `<div class="bar"><span>${esc(b.label)}</span><div><i style="width:${b.pct}%"></i></div><b>${b.pct}%</b></div>`).join("");

const sessionRow = (s) => `<div class="sess"><span class="dot" style="background:${SESSION[s.state][1]}"></span>
  <b>${SESSION[s.state][0]}</b> · ${esc(s.tool)} «${esc(s.title)}» · ${ago(s.updated)}
  ${s.last ? `<p class="last">${esc(s.last.slice(0, 400))}</p>` : ""}
  <button data-cmd="${esc(s.resume)}">Copiar comando para retomar</button></div>`;

const CSS = `
:root{--bg:#f4f5f7;--card:#fff;--fg:#111827;--muted:#6b7280;--line:#e5e7eb;--accent:#2563eb}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#181b21;--fg:#e5e7eb;--muted:#9ca3af;--line:#2a2e36;--accent:#60a5fa}}
*{box-sizing:border-box}body{font:15px/1.45 system-ui,sans-serif;margin:0;background:var(--bg);color:var(--fg)}
header{display:flex;gap:12px;align-items:baseline;padding:16px 24px;border-bottom:1px solid var(--line);background:var(--card);position:sticky;top:0;z-index:2}
header h1{margin:0;font-size:20px}header nav a{margin-right:10px}main{padding:20px 24px;max-width:1400px}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
.grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fill,minmax(420px,1fr))}
.cols{display:grid;gap:16px;grid-template-columns:2fr 1fr}@media (max-width:1000px){.cols{grid-template-columns:1fr}}
.card{background:var(--card);border-radius:10px;padding:16px;box-shadow:0 1px 3px #0002;margin-bottom:16px;min-width:0}
h2{margin:0 0 6px;font-size:18px}h3{font-size:15px;margin:14px 0 6px}.tag{font-size:12px;font-weight:normal;background:var(--line);border-radius:6px;padding:2px 6px}
.muted{color:var(--muted);font-size:13px}.bar{display:grid;grid-template-columns:150px 1fr 56px;align-items:center;gap:8px;margin:6px 0}
.bar div{background:var(--line);border-radius:4px;height:10px}.bar i{display:block;height:100%;background:var(--accent);border-radius:4px}
.sess{margin-top:10px}.dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:4px}
.last{background:var(--bg);border-left:3px solid var(--line);padding:6px 8px;margin:6px 0;font-size:13px;white-space:pre-wrap}
button,select,input{font:inherit;color:inherit;border:1px solid var(--line);background:var(--card);border-radius:6px;padding:4px 10px}button{cursor:pointer}
.pill{display:inline-block;font-size:12px;border-radius:999px;padding:1px 8px;color:#fff;background:var(--c);white-space:nowrap}
.counts{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}.counts .pill{cursor:pointer;opacity:.95}.counts .pill.off{opacity:.3}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:5px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-weight:600}tr.task:hover{background:var(--bg)}.scroll{overflow-x:auto}
pre{background:var(--bg);padding:10px;border-radius:6px;overflow-x:auto;font-size:12px}code{font-size:12px;background:var(--bg);padding:1px 4px;border-radius:4px}
details>summary{cursor:pointer;font-weight:600;margin:4px 0}.chart{width:100%;height:auto}.chart text{font-size:11px;fill:var(--muted)}
.legend{display:flex;gap:14px;font-size:13px}.legend span:not(.muted)::before{content:"";display:inline-block;width:10px;height:3px;background:var(--c);margin-right:5px;vertical-align:middle}
.filters{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:8px}.note h2{font-size:16px}.note h3{font-size:14px}
dl{display:grid;grid-template-columns:140px 1fr;gap:6px 12px;margin:0}dt{color:var(--muted)}dd{margin:0}
.alert{border-left:4px solid #d97706}`;

const SCRIPT = `
document.addEventListener("click",e=>{const c=e.target.dataset?.cmd;if(!c)return;navigator.clipboard.writeText(c);const t=e.target.textContent;e.target.textContent="Copiado ✓";setTimeout(()=>e.target.textContent=t,1500)});
const tbl=document.querySelector("#tasks");if(tbl){
  const q=document.querySelector("#q"),area=document.querySelector("#area"),off=new Set(JSON.parse(localStorage.getItem("off")||'["done","out"]'));
  const pills=document.querySelectorAll(".counts .pill[data-s]");
  const apply=()=>{const s=q.value.toLowerCase(),a=area.value;let n=0;
    tbl.querySelectorAll("tr.task").forEach(r=>{const ok=!off.has(r.dataset.s)&&(!a||r.dataset.a===a)&&(!s||r.textContent.toLowerCase().includes(s));r.hidden=!ok;n+=ok});
    pills.forEach(p=>p.classList.toggle("off",off.has(p.dataset.s)));document.querySelector("#shown").textContent=n;localStorage.setItem("off",JSON.stringify([...off]))};
  pills.forEach(p=>p.onclick=()=>{off.has(p.dataset.s)?off.delete(p.dataset.s):off.add(p.dataset.s);apply()});
  q.oninput=apply;area.onchange=apply;apply();}`;

function page(title, body, { crumbs = [], refresh = 60 } = {}) {
  return `<!doctype html><html lang="es"><meta charset="utf-8">${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ""}
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style>
<header><h1>${esc(title)}</h1><nav><a href="/">Proyectos</a>${crumbs.map(([h, t]) => `› <a href="${h}">${esc(t)}</a>`).join(" ")}</nav>
<span class="muted" style="margin-left:auto">actualizado ${new Date().toLocaleTimeString("es-ES")}</span></header>
<main>${body}</main><script>${SCRIPT}</script></html>`;
}

function renderHome(projects) {
  const alerts = projects.flatMap((p) => p.sessions.filter((s) => s.state === "waiting").map((s) => ({ p, s })));
  const activity = projects.flatMap((p) => p.sessions.map((s) => ({ p, s }))).sort((a, b) => b.s.updated - a.s.updated).slice(0, 8);
  const card = (p) => {
    const counts = ORDER.filter((s) => p.taskCounts[s]).map((s) => `${pill(s)} ${p.taskCounts[s]}`).join(" ");
    return `<section class="card">
      <h2><a href="/p/${enc(p.name)}">${esc(p.name)}</a> <span class="tag">${esc(p.status)}</span></h2>
      <div class="muted">${esc(p.dir)}${p.exists ? "" : " — <b>no existe</b>"}</div>
      ${bars(p.progress)}
      ${counts ? `<div class="counts">${counts}</div>` : ""}
      ${p.sessions[0] ? sessionRow(p.sessions[0]) : `<div class="muted">Sin sesiones</div>`}
      ${p.pending.length ? `<h3>Pendiente</h3><ul>${p.pending.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
      ${p.git ? `<div class="muted">Rama <b>${esc(p.git.branch)}</b> · ${p.git.dirty} cambios sin guardar · ${p.git.worktrees} copias de trabajo</div>` : ""}
      <p><a href="/p/${enc(p.name)}">Ver detalle →</a></p>
    </section>`;
  };
  return page("Proyectos IA", `
    ${alerts.length ? `<div class="card alert"><b>Esperando tu respuesta</b><ul>${alerts.map(({ p, s }) => `<li>${esc(p.name)}: «${esc(s.title)}» parada ${ago(s.updated)}</li>`).join("")}</ul></div>` : ""}
    <div class="grid">${projects.map(card).join("")}</div>
    <div class="card"><b>Actividad reciente</b><ul>${activity.map(({ p, s }) => `<li>${ago(s.updated)} · <a href="/p/${enc(p.name)}">${esc(p.name)}</a> · ${esc(s.tool)} «${esc(s.title)}»</li>`).join("")}</ul></div>`);
}

function renderProject(d) {
  const counts = countBy(d.tasks, "status");
  const areas = [...new Set(d.tasks.map((t) => t.area))].sort();
  const sorted = [...d.tasks].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.id.localeCompare(b.id));
  const taskTable = d.tasks.length ? `<section class="card">
    <h2>Tareas <span class="muted">(<span id="shown"></span> de ${d.tasks.length} visibles)</span></h2>
    <div class="counts">${ORDER.filter((s) => counts[s]).map((s) => { const [l, c] = taskLabel(s); return `<span class="pill" data-s="${s}" style="--c:${c}">${esc(l)} ${counts[s]}</span>`; }).join("")}</div>
    <div class="filters"><input id="q" placeholder="Buscar id o título…" size="30">
      <select id="area"><option value="">Todas las áreas</option>${areas.map((a) => `<option>${esc(a)}</option>`).join("")}</select>
      <span class="muted">Pulsa un estado para mostrarlo u ocultarlo</span></div>
    <div class="scroll"><table id="tasks"><tr><th>Estado</th><th>Id</th><th>Título</th><th>Depende de</th></tr>
    ${sorted.map((t) => `<tr class="task" data-s="${esc(t.status)}" data-a="${esc(t.area)}"><td>${pill(t.status)}</td>
      <td><a href="/p/${enc(d.name)}/t/${enc(t.id)}"><code>${esc(t.id)}</code></a></td><td>${esc(t.title)}</td>
      <td class="muted">${t.depends.map((x) => esc(x)).join(", ")}</td></tr>`).join("")}
    </table></div></section>` : `<section class="card muted">Sin tareas: añade <code>- **Tareas:** ruta/*.yaml</code> a la nota del proyecto.</section>`;

  return page(d.name, `
    <div class="muted" style="margin-bottom:12px">${esc(d.dir)} · <span class="tag">${esc(d.status)}</span>
      ${d.git ? ` · rama <b>${esc(d.git.branch)}</b> · ${d.git.dirty} cambios sin guardar · ${d.git.worktrees} copias de trabajo` : ""}</div>
    <div class="cols"><div>
      ${d.progress.length || d.history.length ? `<section class="card"><h2>Progreso</h2>${bars(d.progress)}${sparkline(d.history)}</section>` : ""}
      ${taskTable}
      ${d.report ? `<section class="card"><details><summary>Informe completo (${esc(d.report.file)})</summary><div class="note">${md(d.report.text)}</div></details></section>` : ""}
    </div><div>
      <section class="card"><h2>Sesiones</h2>${d.sessions.length ? d.sessions.map(sessionRow).join("") : `<div class="muted">Sin sesiones</div>`}</section>
      <section class="card"><h2>Últimos commits</h2>${d.commits.length ? `<table>${d.commits.map((c) => `<tr><td class="muted">${ago(c.time)}</td><td><code>${esc(c.hash)}</code> ${esc(c.subject)}</td></tr>`).join("")}</table>` : `<div class="muted">Sin commits</div>`}</section>
      <section class="card note"><h2>Nota del proyecto</h2>${md(d.note)}</section>
    </div></div>`, { crumbs: [[`/p/${enc(d.name)}`, d.name]] });
}

function renderTask(p, t) {
  const SKIP = new Set(["id", "title", "status", "area", "file", "depends", "dependents", "branches", "commits", "inReport", "project", "notes", "ports", "outputs", "paths", "fixtures", "acceptance"]);
  const link = (x) => `<a href="/p/${enc(p.name)}/t/${enc(x.id)}"><code>${esc(x.id)}</code></a> ${pill(x.status)} <span class="muted">${esc(x.title)}</span>`;
  const list = (xs, f) => xs?.length ? `<ul>${xs.map((x) => `<li>${f(x)}</li>`).join("")}</ul>` : `<span class="muted">—</span>`;
  const extra = Object.entries(t).filter(([k]) => !SKIP.has(k));
  return page(t.id, `
    <section class="card"><h2>${esc(t.title)} ${pill(t.status)}</h2>
      <dl>
        <dt>Área</dt><dd>${esc(t.area)} · <code>${esc(t.file)}</code></dd>
        ${t.acceptance ? `<dt>Aceptación</dt><dd><code>${esc(t.acceptance)}</code> <button data-cmd="${esc(`cd ${p.dir} && ${t.acceptance}`)}">Copiar</button></dd>` : ""}
        ${t.fixtures?.length ? `<dt>Fixtures</dt><dd>${t.fixtures.map((f) => `<code>${esc(f)}</code>`).join(" ")}</dd>` : ""}
        ${t.paths?.length ? `<dt>Rutas</dt><dd>${t.paths.map((f) => `<code>${esc(f)}</code>`).join(" ")}</dd>` : ""}
        ${extra.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${typeof v === "object" ? `<pre>${esc(YAML.stringify(v))}</pre>` : esc(v)}</dd>`).join("")}
      </dl>
      ${t.notes ? `<h3>Notas</h3><p>${esc(t.notes)}</p>` : ""}
    </section>
    <div class="cols"><div>
      ${t.ports?.length ? `<section class="card"><h2>Qué porta</h2><table><tr><th>Fichero</th><th>Líneas</th><th>Qué</th></tr>${t.ports.map((x) => `<tr><td><code>${esc(x.file)}</code></td><td>${esc(x.lines)}</td><td>${esc(x.what)}</td></tr>`).join("")}</table></section>` : ""}
      ${t.outputs?.length ? `<section class="card"><h2>Salidas (${t.outputs.length})</h2>${list(t.outputs, (x) => `<code>${esc(x)}</code>`)}</section>` : ""}
      <section class="card"><h2>Commits que la mencionan (${t.commits.length})</h2>${t.commits.length ? `<table>${t.commits.map((c) => `<tr><td class="muted">${ago(c.time)}</td><td><code>${esc(c.hash)}</code> ${esc(c.subject)}</td></tr>`).join("")}</table>` : `<div class="muted">Ninguno</div>`}</section>
      ${t.inReport.length ? `<section class="card"><h2>En el informe de progreso</h2><div class="note">${md(t.inReport.join("\n"))}</div></section>` : ""}
    </div><div>
      <section class="card"><h2>Depende de</h2>${list(t.depends, link)}</section>
      <section class="card"><h2>La necesitan</h2>${list(t.dependents, link)}</section>
      <section class="card"><h2>Ramas</h2>${list(t.branches, (b) => `<code>${esc(b)}</code>`)}</section>
    </div></div>`, { crumbs: [[`/p/${enc(p.name)}`, p.name], [`/p/${enc(p.name)}/t/${enc(t.id)}`, t.id]], refresh: 0 });
}

// ---------- servidor ----------

http.createServer((req, res) => {
  const send = (code, type, body) => { res.writeHead(code, { "content-type": type }); res.end(body); };
  const html = (body) => send(200, "text/html; charset=utf-8", body);
  const json = (data) => send(200, "application/json", JSON.stringify(data));
  const notFound = () => send(404, "text/plain; charset=utf-8", "No encontrado");
  try {
    const url = new URL(req.url, "http://x");
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const api = parts[0] === "api";
    if (api) parts.shift();
    if (!parts.length) {
      const data = readIndex().map(summary);
      return api ? json(data) : html(renderHome(data));
    }
    if (parts[0] !== "p" || !parts[1]) return notFound();
    const p = findProject(parts[1]);
    if (!p) return notFound();
    if (parts.length === 2) { const d = detail(p); return api ? json(d) : html(renderProject(d)); }
    if (parts[2] === "t" && parts[3]) {
      const t = taskDetail(p, parts[3]);
      if (!t) return notFound();
      return api ? json(t) : html(renderTask(p, t));
    }
    return notFound();
  } catch (e) {
    send(500, "text/plain; charset=utf-8", String(e.stack || e));
  }
}).listen(PORT, "127.0.0.1", () => console.log(`Panel en http://localhost:${PORT}`));
